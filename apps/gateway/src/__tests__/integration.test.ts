import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { FakeModelServer, type Intent } from './helpers/fake-model-server.js';

// ---------------------------------------------------------------------------
// 环境：必须在动态导入 gateway 模块之前设置（config 在模块加载时读取）
// ---------------------------------------------------------------------------

const dataDir = mkdtempSync(join(tmpdir(), 'harness-it-'));
process.env.ASTER_DATA_DIR = dataDir;
process.env.GATEWAY_PORT = '0';
process.env.MEMORY_EXTRACTION = 'auto';
process.env.LOG_LEVEL = 'error';

let baseUrl = '';
let server: Server | null = null;
let fake: FakeModelServer;

const COMPACT_SUMMARY_TEXT = '摘要：用户在多轮测试中确认了计算器工具可用，并讨论了上下文压缩。';

function planner(body: any): Intent {
  const messages: any[] = body.messages ?? [];
  const system = messages
    .filter((message) => message.role === 'system')
    .map((message) => String(message.content))
    .join('\n');
  const last = messages[messages.length - 1];
  const lastUser = [...messages].reverse().find((message) => message.role === 'user');

  // 摘要请求
  if (system.includes('对话压缩器')) {
    return { kind: 'json', content: COMPACT_SUMMARY_TEXT };
  }
  // 记忆提炼请求
  if (system.includes('记忆整理器')) {
    const block = String(messages[messages.length - 1]?.content ?? '');
    const latest = block.split('Latest message:').pop() ?? block;
    if (block.includes('记住我偏好')) {
      return {
        kind: 'json',
        content: JSON.stringify([
          {
            action: 'upsert',
            key: 'preference_chinese',
            content: '用户偏好用中文回答',
            kind: 'preference',
            confidence: 0.95,
            reason: '用户明确表达偏好',
          },
        ]),
      };
    }
    if (latest.includes('平时喜欢先给结论')) {
      // 故意返回中文 key / 中文 kind，回归真实本地模型常见的非规范 JSON 输出
      return {
        kind: 'json',
        content: JSON.stringify([
          {
            action: 'upsert',
            key: 'Aster 项目',
            content: '用户正在开发 Aster，后端使用 Node 和 SQLite',
            kind: '工作上下文',
            confidence: 0.9,
            reason: '用户主动介绍长期项目',
          },
          {
            action: 'upsert',
            key: '沟通偏好',
            content: '用户平时喜欢先给结论再解释',
            kind: '偏好',
            confidence: 0.88,
            reason: '用户自然表达偏好',
          },
        ]),
      };
    }
    return { kind: 'json', content: '[]' };
  }

  // 主对话
  if (String(last?.role) === 'tool') {
    return {
      kind: 'reply',
      text: '计算完成，答案是 5376。',
      usage: { prompt_tokens: 120, completion_tokens: 20 },
    };
  }
  if (String(lastUser?.content ?? '').includes('计算')) {
    return {
      kind: 'tool',
      text: '我来计算一下。',
      calls: [{ id: 'call_calc_1', name: 'calculator', arguments: '{"expression":"128 * 42"}' }],
      usage: { prompt_tokens: 100, completion_tokens: 15 },
    };
  }
  if (String(lastUser?.content ?? '').includes('慢慢回答')) {
    return {
      kind: 'reply',
      text: '很长的回答内容。'.repeat(40),
      chunkSize: 2,
      delayMs: 30,
      usage: { prompt_tokens: 50, completion_tokens: 200 },
    };
  }
  if (String(lastUser?.content ?? '').includes('长消息')) {
    return {
      kind: 'reply',
      text: '收到长消息，已记录。'.repeat(5),
      usage: { prompt_tokens: 400, completion_tokens: 40 },
    };
  }
  if (String(lastUser?.content ?? '').includes('本地推理')) {
    return {
      kind: 'reply',
      reasoning: '先检查本地模型的能力和参数，再组织最终回答。',
      reasoningField: 'reasoning',
      text: '本地推理回复。',
      usage: { prompt_tokens: 50, completion_tokens: 20 },
    };
  }
  return {
    kind: 'reply',
    text: `收到：${String(lastUser?.content ?? '').slice(0, 30)}（测试回复）`,
    usage: { prompt_tokens: 80, completion_tokens: 12 },
  };
}

// ---------------------------------------------------------------------------
// HTTP 辅助
// ---------------------------------------------------------------------------

async function api<T = any>(path: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const text = await response.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body };
}

function parseSseBuffer(buffer: string): { events: any[]; rest: string } {
  const events: any[] = [];
  let rest = buffer;
  for (;;) {
    const index = rest.indexOf('\n\n');
    if (index === -1) break;
    const raw = rest.slice(0, index);
    rest = rest.slice(index + 2);
    let data = '';
    for (const line of raw.split('\n')) {
      if (line.startsWith('data:')) data += line.slice(5).trim();
    }
    if (data) {
      try {
        events.push(JSON.parse(data));
      } catch {
        // 忽略无法解析的行
      }
    }
  }
  return { events, rest };
}

async function collectSse(
  conversationId: string,
  input: string,
  onEvent?: (event: any) => void,
): Promise<any[]> {
  const response = await fetch(`${baseUrl}/api/conversations/${conversationId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ input }),
  });
  assert.equal(response.status, 200, 'SSE 响应状态应为 200');
  assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);

  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const events: any[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parsed = parseSseBuffer(buffer);
    buffer = parsed.rest;
    for (const event of parsed.events) {
      events.push(event);
      onEvent?.(event);
    }
  }
  return events;
}

async function collectRerun(conversationId: string, messageId: string, input?: string): Promise<any[]> {
  const response = await fetch(
    `${baseUrl}/api/conversations/${conversationId}/messages/${messageId}/rerun`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input !== undefined ? { input } : {}),
    },
  );
  assert.equal(response.status, 200, 'rerun 应为 SSE 200');
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const events: any[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parsed = parseSseBuffer(buffer);
    buffer = parsed.rest;
    events.push(...parsed.events);
  }
  return events;
}

async function createFakeStack(name: string): Promise<{ modelId: string; agentId: string; conversationId: string }> {
  const model = await api('/api/models', {
    method: 'POST',
    body: JSON.stringify({
      name: `Fake ${name}`,
      providerType: 'openai_compatible',
      modelName: 'fake-chat',
      baseUrl: fake.baseUrl,
      contextWindow: 8192,
      maxOutputTokens: 1024,
    }),
  });
  assert.equal(model.status, 201);
  const agent = await api('/api/agents', {
    method: 'POST',
    body: JSON.stringify({ name: `助手 ${name}`, systemPrompt: '你是一个测试助手。', modelId: model.body.id }),
  });
  assert.equal(agent.status, 201);
  const conversation = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ agentId: agent.body.id }),
  });
  assert.equal(conversation.status, 201);
  return { modelId: model.body.id, agentId: agent.body.id, conversationId: conversation.body.id };
}

// ---------------------------------------------------------------------------
// 生命周期
// ---------------------------------------------------------------------------

before(async () => {
  fake = new FakeModelServer(planner);
  await fake.start();
  const { createServer } = await import('../server/index.js');
  const app = createServer();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server!.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server?.close(() => resolve()) ?? resolve());
  await fake.stop();
  rmSync(dataDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// 场景
// ---------------------------------------------------------------------------

test('多轮对话 + 工具调用 + 记忆提炼与召回（端到端）', async () => {
  // 1. 建模型（指向假服务器）、建 Agent、建会话
  const model = await api('/api/models', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Fake Model',
      providerType: 'openai_compatible',
      modelName: 'fake-chat',
      baseUrl: fake.baseUrl,
      contextWindow: 8192,
      maxOutputTokens: 1024,
    }),
  });
  assert.equal(model.status, 201);
  const modelId = model.body.id;

  const agent = await api('/api/agents', {
    method: 'POST',
    body: JSON.stringify({
      name: '测试助手',
      systemPrompt: '你是一个测试助手。',
      modelId,
      toolNames: ['calculator'],
      maxSteps: 4,
    }),
  });
  assert.equal(agent.status, 201);
  const agentId = agent.body.id;

  const conversation = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ agentId }),
  });
  assert.equal(conversation.status, 201);
  const conversationId = conversation.body.id;

  // 2. 第一轮：触发工具调用
  const firstEvents = await collectSse(conversationId, '请帮我计算 128 * 42');
  const types = firstEvents.map((event) => event.type);
  assert.ok(types.includes('run_started'));
  assert.ok(types.includes('context'));
  assert.ok(types.includes('tool_call'));
  assert.ok(types.includes('tool_result'));
  assert.ok(types.includes('message_delta'));
  assert.ok(types.includes('usage'));
  assert.equal(types[types.length - 1], 'done');

  const toolCall = firstEvents.find((event) => event.type === 'tool_call');
  assert.equal(toolCall.name, 'calculator');
  assert.deepEqual(toolCall.arguments, { expression: '128 * 42' });

  const toolResult = firstEvents.find((event) => event.type === 'tool_result');
  assert.equal(toolResult.ok, true);
  assert.equal(toolResult.result, 5376);

  const done = firstEvents.find((event) => event.type === 'done');
  assert.equal(done.status, 'succeeded');
  assert.equal(done.output, '计算完成，答案是 5376。');

  // 流式增量拼接 == 最终输出（文本部分）
  const deltas = firstEvents
    .filter((event) => event.type === 'message_delta')
    .map((event) => event.text)
    .join('');
  assert.ok(deltas.includes('计算完成'));

  // 3. 消息已持久化：user → assistant(tool_calls) → tool → assistant(final)
  const detail = await api(`/api/conversations/${conversationId}`);
  const roles = detail.body.messages.map((message: any) => message.role);
  assert.deepEqual(roles, ['user', 'assistant', 'tool', 'assistant']);
  assert.ok(detail.body.messages[1].toolCalls?.[0]?.function?.name === 'calculator');
  assert.equal(detail.body.messages[2].toolCallId, 'call_calc_1');
  assert.equal(detail.body.messages[3].content, '计算完成，答案是 5376。');
  assert.equal(detail.body.conversation.title, '请帮我计算 128 * 42');
  // 运行轨迹
  const run = detail.body.runs[detail.body.runs.length - 1];
  assert.equal(run.status, 'succeeded');
  assert.ok(Array.isArray(run.steps) && run.steps.some((step: any) => step.type === 'tool'));

  // 4. 第二轮：模型必须看到完整历史（含工具调用）
  const requestsBefore = fake.requests.length;
  const secondEvents = await collectSse(conversationId, '刚才的结果是多少？');
  assert.equal(secondEvents[secondEvents.length - 1].type, 'done');
  const mainRequest = fake.requests
    .slice(requestsBefore)
    .map((request) => request.body)
    .find((body) => !JSON.stringify(body.messages).includes('记忆整理器'));
  assert.ok(mainRequest, '应记录到主对话请求');
  const sentRoles = mainRequest.messages.map((message: any) => message.role);
  assert.ok(sentRoles.includes('system'));
  assert.ok(sentRoles.includes('tool'), '第二轮应携带上一轮的工具消息');
  const assistantToolMsg = mainRequest.messages.find(
    (message: any) => message.role === 'assistant' && message.tool_calls,
  );
  assert.ok(assistantToolMsg, '应回放上一轮 assistant 的 tool_calls');
  assert.equal(assistantToolMsg.tool_calls[0].function.name, 'calculator');
  const toolMsg = mainRequest.messages.find((message: any) => message.role === 'tool');
  assert.equal(toolMsg.tool_call_id, 'call_calc_1');
  assert.match(String(toolMsg.content), /5376/);

  // 5. 第三轮：明确偏好 → 记忆提炼 → SSE memory 事件 + 持久化
  const thirdEvents = await collectSse(conversationId, '记住我偏好：回答问题时用中文');
  const memoryEvent = thirdEvents.find((event) => event.type === 'memory');
  assert.ok(memoryEvent, '应收到 memory 事件');
  assert.equal(memoryEvent.items[0].action, 'created');
  assert.match(memoryEvent.items[0].key, /^preference_/);

  const memories = await api('/api/memory');
  assert.equal(memories.body.items.length, 1);
  assert.equal(memories.body.items[0].content, '用户偏好用中文回答');
  assert.equal(memories.body.items[0].kind, 'preference');
  assert.equal(memories.body.items[0].source, 'conversation');

  // 6. 第四轮：中文查询触发记忆召回（旧版中文检索是失效的）
  const requestsBeforeRecall = fake.requests.length;
  await collectSse(conversationId, '按照我的偏好，回答时用什么语言？');
  const recallRequest = fake.requests
    .slice(requestsBeforeRecall)
    .map((request) => request.body)
    .find((body) => !JSON.stringify(body.messages).includes('记忆整理器'));
  const systemContent = recallRequest.messages[0].content;
  assert.match(systemContent, /memory_context/);
  assert.match(systemContent, /用户偏好用中文回答/);

  // 记忆使用计数已更新
  const afterRecall = await api('/api/memory');
  assert.ok(afterRecall.body.items[0].useCount >= 1);

  // 7. 记忆 CRUD
  const manual = await api('/api/memory', {
    method: 'POST',
    body: JSON.stringify({ key: 'project_note', content: '这是一个本地优先的 Agent 工作台项目', kind: 'fact' }),
  });
  assert.equal(manual.status, 201);
  const updated = await api(`/api/memory/${manual.body.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ content: '这是一个本地优先的桌面 Agent 工作台项目' }),
  });
  assert.equal(updated.status, 200);
  assert.match(updated.body.content, /桌面/);
  const removed = await api(`/api/memory/${manual.body.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 204);

  // 8. 会话列表与重命名
  const list = await api(`/api/conversations?agentId=${agentId}`);
  assert.ok(list.body.items.some((item: any) => item.id === conversationId && item.agentName === '测试助手'));
  const renamed = await api(`/api/conversations/${conversationId}`, {
    method: 'PATCH',
    body: JSON.stringify({ title: '计算与偏好测试' }),
  });
  assert.equal(renamed.body.title, '计算与偏好测试');
});

test('上下文压缩：超出窗口时自动摘要并注入', async () => {
  const model = await api('/api/models', {
    method: 'POST',
    body: JSON.stringify({
      name: '小窗口模型',
      providerType: 'openai_compatible',
      modelName: 'tiny-ctx',
      baseUrl: fake.baseUrl,
      contextWindow: 2048,
      maxOutputTokens: 512,
    }),
  });
  const agent = await api('/api/agents', {
    method: 'POST',
    body: JSON.stringify({
      name: '压缩测试',
      systemPrompt: '你是测试助手。',
      modelId: model.body.id,
      toolNames: [],
    }),
  });
  const conversation = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ agentId: agent.body.id }),
  });
  const conversationId = conversation.body.id;

  const longMessage = (n: number): string => `长消息${n}：${'这是用于撑爆上下文窗口的长文本。'.repeat(12)}`;

  let compactionSeen = false;
  for (let round = 1; round <= 8; round += 1) {
    const events = await collectSse(conversationId, longMessage(round));
    const contextEvent = events.find((event) => event.type === 'context');
    assert.ok(contextEvent, '每轮都应有 context 事件');
    assert.ok(contextEvent.plan.totalTokens <= contextEvent.plan.inputBudget + 64);
    if (contextEvent.compaction) {
      assert.ok(
        events.some((event) => event.type === 'context_compacting'),
        '自动压缩前应先发出压缩中事件，供对话页即时反馈',
      );
    }
    if (contextEvent.compaction?.summarized) compactionSeen = true;
    assert.equal(events[events.length - 1].type, 'done');
    if (compactionSeen) break;
  }

  assert.ok(compactionSeen, '8 轮长消息内应触发过上下文压缩');

  const detail = await api(`/api/conversations/${conversationId}`);
  assert.ok(detail.body.conversation.summary, '会话应存有滚动摘要');
  assert.ok(detail.body.conversation.summaryUntilSeq > 0);
  assert.match(detail.body.conversation.summary, /摘要/);

  // 压缩后再次发消息：主请求里应带摘要系统消息
  const requestsBefore = fake.requests.length;
  await collectSse(conversationId, '继续');
  const mainRequest = fake.requests
    .slice(requestsBefore)
    .map((request) => request.body)
    .find((body) => !JSON.stringify(body.messages).includes('记忆整理器') && !JSON.stringify(body.messages).includes('对话压缩器'));
  const summaryMessage = mainRequest.messages.find(
    (message: any) => message.role === 'system' && String(message.content).includes('历史对话摘要'),
  );
  assert.ok(summaryMessage, '压缩后的请求应注入滚动摘要');
  assert.match(summaryMessage.content, /摘要：用户在多轮测试中确认了计算器工具可用/);
});

test('用户取消：停止生成并保存部分输出', async () => {
  const model = await api('/api/models', {
    method: 'POST',
    body: JSON.stringify({
      name: '慢速模型',
      providerType: 'openai_compatible',
      modelName: 'slow',
      baseUrl: fake.baseUrl,
      contextWindow: 8192,
    }),
  });
  const agent = await api('/api/agents', {
    method: 'POST',
    body: JSON.stringify({ name: '取消测试', modelId: model.body.id }),
  });
  const conversation = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ agentId: agent.body.id }),
  });
  const conversationId = conversation.body.id;

  let runId = '';
  let deltaCount = 0;
  let cancelRequested = false;
  const events = await collectSse(conversationId, '请慢慢回答这个问题', (event) => {
    if (event.type === 'run_started') runId = event.runId;
    if (event.type === 'message_delta') deltaCount += 1;
    if (event.type === 'message_delta' && deltaCount === 3 && runId && !cancelRequested) {
      cancelRequested = true;
      void fetch(`${baseUrl}/api/runs/${runId}/cancel`, { method: 'POST' });
    }
  });

  const done = events[events.length - 1];
  assert.equal(done.type, 'done');
  assert.equal(done.status, 'cancelled');

  const run = await api(`/api/runs/${runId}`);
  assert.equal(run.body.status, 'cancelled');

  const detail = await api(`/api/conversations/${conversationId}`);
  const lastMessage = detail.body.messages[detail.body.messages.length - 1];
  assert.equal(lastMessage.role, 'assistant');
  assert.match(lastMessage.content, /已停止生成/);
});

test('模型不可用：错误被捕获并落库，不拖垮服务', async () => {
  const model = await api('/api/models', {
    method: 'POST',
    body: JSON.stringify({
      name: '坏模型',
      providerType: 'openai_compatible',
      modelName: 'broken',
      baseUrl: 'http://127.0.0.1:1/v1',
    }),
  });
  const agent = await api('/api/agents', {
    method: 'POST',
    body: JSON.stringify({ name: '错误测试', modelId: model.body.id }),
  });
  const conversation = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ agentId: agent.body.id }),
  });

  const events = await collectSse(conversation.body.id, '你好');
  const errorEvent = events.find((event) => event.type === 'error');
  assert.ok(errorEvent, '应收到 error 事件');
  assert.match(errorEvent.message, /无法连接模型服务/);
  assert.equal(errorEvent.category, 'network');
  assert.equal(errorEvent.retryable, true);
  const done = events[events.length - 1];
  assert.equal(done.type, 'done');
  assert.equal(done.status, 'failed');

  const detail = await api(`/api/conversations/${conversation.body.id}`);
  const lastRun = detail.body.runs[detail.body.runs.length - 1];
  assert.equal(lastRun.status, 'failed');
  assert.match(lastRun.error, /无法连接模型服务/);
  const errorStep = lastRun.steps.find((step: any) => step.type === 'error');
  assert.equal(errorStep?.category, 'network');

  // 服务仍然健康
  const health = await api('/api/health');
  assert.equal(health.body.status, 'ok');
});

test('知识库：文档管理 + 中文检索', async () => {
  const base = await api('/api/knowledge-bases', {
    method: 'POST',
    body: JSON.stringify({ name: '测试知识库' }),
  });
  assert.equal(base.status, 201);

  const doc = await api(`/api/knowledge-bases/${base.body.id}/documents`, {
    method: 'POST',
    body: JSON.stringify({
      title: '部署说明',
      content:
        '生产环境部署使用 Docker Compose。\n\n数据库使用 PostgreSQL 16，并在每晚 2 点进行备份。\n\n如果备份失败，告警会发送到运维群。',
    }),
  });
  assert.equal(doc.status, 201);
  assert.ok(doc.body.chunkCount >= 1);

  const docs = await api(`/api/knowledge-bases/${base.body.id}/documents`);
  assert.equal(docs.body.items.length, 1);

  const search = await api(`/api/knowledge/search?q=${encodeURIComponent('备份失败怎么办')}`);
  assert.ok(search.body.items.length >= 1);
  assert.match(search.body.items[0].content, /告警|备份/);

  const removed = await api(`/api/knowledge-documents/${doc.body.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 204);
  const afterRemove = await api(`/api/knowledge/search?q=${encodeURIComponent('备份失败')}&baseId=${base.body.id}`);
  assert.equal(afterRemove.body.items.length, 0);

  await api(`/api/knowledge-bases/${base.body.id}`, { method: 'DELETE' });
});

test('会话搜索：标题 + 消息内容', async () => {
  const { conversationId } = await createFakeStack('Search');
  await collectSse(conversationId, '请记住暗号青鸟');

  // 标题命中（标题来自首条用户消息）
  const byTitle = await api(`/api/conversations?q=${encodeURIComponent('青鸟')}`);
  assert.ok(byTitle.body.items.some((item: any) => item.id === conversationId), '应能按标题找到会话');

  // 内容命中（“测试回复”只出现在助手回复里）
  const byContent = await api(`/api/conversations?q=${encodeURIComponent('测试回复')}`);
  assert.ok(byContent.body.items.some((item: any) => item.id === conversationId), '应能按消息内容找到会话');

  const none = await api(`/api/conversations?q=${encodeURIComponent('绝对不存在的关键词xyz')}`);
  assert.ok(!none.body.items.some((item: any) => item.id === conversationId));
});

test('重新生成与编辑重发：复用用户消息、替换旧回复', async () => {
  const { conversationId } = await createFakeStack('Rerun');
  await collectSse(conversationId, '苹果');

  let detail = await api(`/api/conversations/${conversationId}`);
  assert.equal(detail.body.messages.length, 2);
  const userMessage = detail.body.messages.find((message: any) => message.role === 'user');
  const firstRunId = userMessage.runId;
  assert.ok(firstRunId);

  const events = await collectRerun(conversationId, userMessage.id);
  assert.ok(events.some((event: any) => event.type === 'done' && event.status === 'succeeded'));

  detail = await api(`/api/conversations/${conversationId}`);
  assert.equal(detail.body.messages.length, 2, '重新生成不应新增用户消息');
  assert.equal(detail.body.messages.filter((message: any) => message.role === 'user').length, 1);
  assert.notEqual(detail.body.messages[0].runId, firstRunId, '用户消息应指向新的 run');
  assert.match(detail.body.messages[1].content, /苹果/);

  await collectRerun(conversationId, userMessage.id, '香蕉');
  detail = await api(`/api/conversations/${conversationId}`);
  assert.equal(detail.body.messages.length, 2);
  assert.equal(detail.body.messages[0].content, '香蕉');
  assert.match(detail.body.messages[1].content, /香蕉/);
});

test('模型能力 / 连接测试 / 远端发现 / 密钥 / 备份 / 导出', async () => {
  const { modelId, agentId, conversationId } = await createFakeStack('Probe');
  await collectSse(conversationId, '导出测试');

  const modelList = await api('/api/models');
  const savedModel = modelList.body.items.find((item: any) => item.id === modelId);
  assert.deepEqual(savedModel.capabilities, ['tools']);

  const updated = await api(`/api/models/${modelId}`, {
    method: 'PATCH',
    body: JSON.stringify({ capabilities: ['tools', 'vision'] }),
  });
  assert.equal(updated.status, 200);
  assert.deepEqual(updated.body.capabilities, ['tools', 'vision']);

  const probe = await api('/api/models/test', {
    method: 'POST',
    body: JSON.stringify({
      providerType: 'openai_compatible',
      modelName: 'fake-chat',
      baseUrl: fake.baseUrl,
    }),
  });
  assert.equal(probe.status, 200);
  assert.equal(probe.body.ok, true);

  const discovered = await api('/api/models/discover-remote', {
    method: 'POST',
    body: JSON.stringify({ baseUrl: fake.baseUrl }),
  });
  assert.equal(discovered.body.reachable, true);
  assert.ok(discovered.body.items.some((item: any) => item.id === 'fake-chat'));

  const secret = await api(`/api/models/${modelId}/secret`, {
    method: 'PUT',
    body: JSON.stringify({ apiKey: 'sk-test-secret' }),
  });
  assert.equal(secret.status, 200);
  const ids = await api('/api/models/secrets');
  assert.ok(ids.body.items.includes(modelId), '密钥列表应包含模型 id');
  assert.ok(!JSON.stringify(ids.body).includes('sk-test-secret'), '密钥列表绝不能返回明文');

  const backup = await api('/api/backup', { method: 'POST' });
  assert.equal(backup.status, 200);
  assert.ok(String(backup.body.name).endsWith('.db'));
  const backups = await api('/api/backups');
  assert.ok(backups.body.items.some((item: any) => item.name === backup.body.name));

  const exportedMd = await fetch(`${baseUrl}/api/conversations/${conversationId}/export?format=markdown`);
  assert.equal(exportedMd.status, 200);
  const md = await exportedMd.text();
  assert.match(md, /## 用户/);
  assert.match(md, /导出测试/);
  const exportedJson = await api(`/api/conversations/${conversationId}/export?format=json`);
  assert.equal(exportedJson.status, 200);
  assert.ok(Array.isArray(exportedJson.body.messages));

  const dataDir = await api('/api/settings/data-dir');
  assert.equal(dataDir.status, 200);
  assert.ok(dataDir.body.dataDir.includes('harness-it-'));

  await api(`/api/agents/${agentId}`, { method: 'DELETE' });
  const removed = await api(`/api/models/${modelId}`, { method: 'DELETE' });
  assert.equal(removed.status, 204);
  const idsAfter = await api('/api/models/secrets');
  assert.ok(!idsAfter.body.items.includes(modelId), '删除模型应同时清除它的密钥');
});


test('记忆 v3：来源对话 / 单对话关闭 / 导出导入', async () => {
  const model = await api('/api/models', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Fake Memory Model',
      providerType: 'openai_compatible',
      modelName: 'fake-chat',
      baseUrl: fake.baseUrl,
      contextWindow: 8192,
      maxOutputTokens: 512,
    }),
  });
  const agent = await api('/api/agents', {
    method: 'POST',
    body: JSON.stringify({ name: '记忆测试助手', modelId: model.body.id }),
  });
  const conversation = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ agentId: agent.body.id }),
  });
  const conversationId = conversation.body.id;

  // 清理之前测试用例写入的同 key 记忆，避免 upsert 跳过导致来源对话是旧值
  const existingMemories = await api('/api/memory?includeArchived=true');
  for (const memory of existingMemories.body.items) {
    await api(`/api/memory/${memory.id}`, { method: 'DELETE' });
  }

  const events = await collectSse(conversationId, '记住我偏好用中文回答');
  assert.ok(events.some((event: any) => event.type === 'memory' && event.items.length > 0));

  const memoryList = await api('/api/memory?includeArchived=true');
  const item = memoryList.body.items.find(
    (memory: any) => memory.kind === 'preference' && memory.content === '用户偏好用中文回答',
  );
  assert.ok(item, '应写入记忆');
  assert.equal(item.metadata.conversationId, conversationId, '记忆应记录来源对话');

  await api(`/api/conversations/${conversationId}`, {
    method: 'PATCH',
    body: JSON.stringify({ memoryMode: 'off' }),
  });
  const events2 = await collectSse(conversationId, '记住我偏好用中文回答');
  assert.ok(!events2.some((event: any) => event.type === 'memory'), '关闭自动记忆后不再提炼');

  const exported = await api('/api/memory/export');
  assert.ok(
    exported.body.items.some(
      (memory: any) => memory.kind === 'preference' && memory.content === '用户偏好用中文回答',
    ),
  );
  await api(`/api/memory/${item.id}`, { method: 'DELETE' });
  const imported = await api('/api/memory/import', {
    method: 'POST',
    body: JSON.stringify({ items: exported.body.items }),
  });
  assert.equal(imported.body.ok, true);
  assert.ok(imported.body.created >= 1);
  const after = await api('/api/memory');
  assert.ok(
    after.body.items.some(
      (memory: any) => memory.kind === 'preference' && memory.content === '用户偏好用中文回答',
    ),
  );
});

test('知识引用：context 事件与步骤带 knowledgeSources', async () => {
  const base = await api('/api/knowledge-bases', {
    method: 'POST',
    body: JSON.stringify({ name: '引用测试库' }),
  });
  await api(`/api/knowledge-bases/${base.body.id}/documents`, {
    method: 'POST',
    body: JSON.stringify({
      title: '备份手册',
      content: '备份失败时请检查磁盘空间，并查看 /var/log/backup.log 里的错误信息。',
    }),
  });
  await api(`/api/knowledge-bases/${base.body.id}/documents`, {
    method: 'POST',
    body: JSON.stringify({
      title: '闲聊记录.txt',
      content: '你可以随便聊聊，今天只聊生活，什么都可以。',
    }),
  });
  const model = await api('/api/models', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Fake Citation Model',
      providerType: 'openai_compatible',
      modelName: 'fake-chat',
      baseUrl: fake.baseUrl,
      contextWindow: 8192,
      maxOutputTokens: 512,
    }),
  });
  const agent = await api('/api/agents', {
    method: 'POST',
    body: JSON.stringify({ name: '引用测试助手', modelId: model.body.id }),
  });
  const conversation = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ agentId: agent.body.id }),
  });

  const events = await collectSse(conversation.body.id, '备份失败怎么办');
  const contextEvent = events.find((event: any) => event.type === 'context');
  assert.ok(contextEvent.knowledgeSources && contextEvent.knowledgeSources.length >= 1);
  assert.match(contextEvent.knowledgeSources[0].title, /备份手册/);
  assert.equal(contextEvent.knowledgeSources[0].index, 1);
  assert.ok(
    contextEvent.knowledgeSources.every((source: any) => !source.title.includes('闲聊记录')),
    '与问题无关的知识片段不应被引用',
  );

  const detail = await api(`/api/conversations/${conversation.body.id}`);
  const run = detail.body.runs[detail.body.runs.length - 1];
  const contextStep = run.steps.find((step: any) => step.type === 'context');
  assert.ok(contextStep.knowledgeSources.length >= 1);
  assert.ok(contextStep.knowledgeSources[0].snippet.includes('磁盘空间'));

  const unrelatedEvents = await collectSse(conversation.body.id, '你可以写代码嘛');
  const unrelatedContext = unrelatedEvents.find((event: any) => event.type === 'context');
  assert.equal(
    unrelatedContext.knowledgeSources?.length ?? 0,
    0,
    '闲聊类提问不应因为“可以 / 你可”等停用词召回无关知识',
  );

  await api(`/api/knowledge-bases/${base.body.id}`, { method: 'DELETE' });
});


test('自动记忆：自然输入无需“记住”，非规范 key 可落库，并在无关键词时召回', async () => {
  const model = await api('/api/models', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Fake Natural Memory Model',
      providerType: 'openai_compatible',
      modelName: 'fake-chat',
      baseUrl: fake.baseUrl,
      contextWindow: 8192,
      maxOutputTokens: 512,
    }),
  });
  const scope = `natural-memory-${Date.now()}`;
  const agent = await api('/api/agents', {
    method: 'POST',
    body: JSON.stringify({
      name: '自然记忆助手',
      modelId: model.body.id,
      memoryScope: scope,
      toolNames: [],
    }),
  });
  const conversation = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ agentId: agent.body.id }),
  });
  const conversationId = conversation.body.id;

  const first = await collectSse(
    conversationId,
    '我在做一个叫 Aster 的本地桌面工作台，平时喜欢先给结论再解释。',
  );
  const memoryEvent = first.find((event: any) => event.type === 'memory');
  assert.ok(memoryEvent, '自然表达应自动触发记忆写入');
  assert.ok(memoryEvent.items.some((item: any) => item.action === 'created'));

  const listed = await api(`/api/memory?scope=${encodeURIComponent(scope)}&includeArchived=true`);
  assert.equal(listed.body.items.length, 2);
  assert.ok(listed.body.items.every((item: any) => /^[a-z0-9][a-z0-9_.-]+$/.test(item.key)));
  assert.ok(listed.body.items.some((item: any) => item.kind === 'work_context' && /Aster/.test(item.content)));
  assert.ok(listed.body.items.some((item: any) => item.kind === 'preference' && /先给结论/.test(item.content)));

  // 第二句完全没有“习惯 / 偏好 / 项目 / Aster”等关键词，仍应把核心记忆注入上下文。
  const requestsBefore = fake.requests.length;
  await collectSse(conversationId, '接下来按老样子来。');
  const mainRequest = fake.requests
    .slice(requestsBefore)
    .map((request) => request.body)
    .find((body) => !JSON.stringify(body.messages).includes('记忆整理器'));
  assert.ok(mainRequest, '应记录到主对话请求');
  const systemContent = mainRequest.messages[0].content;
  assert.match(systemContent, /memory_context/);
  assert.match(systemContent, /Aster/);
  assert.match(systemContent, /先给结论/);
});



test('记忆不属于某个模型：切换会话模型后仍共享同一份记忆', async () => {
  const modelA = await api('/api/models', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Fake Model A',
      providerType: 'openai_compatible',
      modelName: 'fake-model-a',
      baseUrl: fake.baseUrl,
      contextWindow: 8192,
      maxOutputTokens: 512,
    }),
  });
  const modelB = await api('/api/models', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Fake Model B',
      providerType: 'openai_compatible',
      modelName: 'fake-model-b',
      baseUrl: fake.baseUrl,
      contextWindow: 8192,
      maxOutputTokens: 512,
    }),
  });
  const scope = `shared-model-memory-${Date.now()}`;
  const agent = await api('/api/agents', {
    method: 'POST',
    body: JSON.stringify({
      name: '跨模型记忆助手',
      modelId: modelA.body.id,
      memoryScope: scope,
      toolNames: [],
    }),
  });
  await api('/api/memory', {
    method: 'POST',
    body: JSON.stringify({
      scope,
      content: '用户偏好用中文回答',
      kind: 'preference',
      confidence: 0.95,
    }),
  });
  const conversation = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ agentId: agent.body.id }),
  });
  const conversationId = conversation.body.id;

  const firstBefore = fake.requests.length;
  const firstEvents = await collectSse(conversationId, '请按老习惯来');
  const firstContext = firstEvents.find((event: any) => event.type === 'context');
  assert.ok(firstContext.plan.memoryHits >= 1);
  const firstMain = fake.requests
    .slice(firstBefore)
    .map((request) => request.body)
    .find((body) => !JSON.stringify(body.messages).includes('记忆整理器'));
  assert.match(firstMain.messages[0].content, /用户偏好用中文回答/);

  const switched = await api(`/api/conversations/${conversationId}`, {
    method: 'PATCH',
    body: JSON.stringify({ modelId: modelB.body.id }),
  });
  assert.equal(switched.status, 200);
  assert.equal(switched.body.modelId, modelB.body.id);

  const secondBefore = fake.requests.length;
  const secondEvents = await collectSse(conversationId, '继续');
  const secondContext = secondEvents.find((event: any) => event.type === 'context');
  assert.ok(secondContext.plan.memoryHits >= 1, '切换模型后仍应召回同一份记忆');
  const secondMain = fake.requests
    .slice(secondBefore)
    .map((request) => request.body)
    .find((body) => !JSON.stringify(body.messages).includes('记忆整理器'));
  assert.equal(secondMain.model, 'fake-model-b');
  assert.match(secondMain.messages[0].content, /用户偏好用中文回答/);
});

test('记忆跨语言检索：embedding 可用时无需字面关键词即可召回', async () => {
  const embedModel = await api('/api/models', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Fake Multilingual Embed',
      providerType: 'openai_compatible',
      modelName: 'fake-embed',
      baseUrl: fake.baseUrl,
      contextWindow: 8192,
      capabilities: ['embedding'],
    }),
  });
  await api('/api/knowledge/settings', {
    method: 'PUT',
    body: JSON.stringify({ modelId: embedModel.body.id, weight: 0.9 }),
  });

  try {
    const model = await api('/api/models', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Fake Hybrid Memory Model',
        providerType: 'openai_compatible',
        modelName: 'fake-chat',
        baseUrl: fake.baseUrl,
        contextWindow: 8192,
        maxOutputTokens: 512,
      }),
    });
    const scope = `multilingual-memory-${Date.now()}`;
    const agent = await api('/api/agents', {
      method: 'POST',
      body: JSON.stringify({
        name: '多语言记忆助手',
        modelId: model.body.id,
        memoryScope: scope,
        toolNames: [],
      }),
    });
    const conversation = await api('/api/conversations', {
      method: 'POST',
      body: JSON.stringify({ agentId: agent.body.id }),
    });

    // 非核心事实放在最旧位置，后面追加 10 条更新的工作上下文，确保没有向量时会被挤出 top 8。
    await api('/api/memory', {
      method: 'POST',
      body: JSON.stringify({
        scope,
        content: '用户希望所有解释都很简洁',
        kind: 'fact',
        confidence: 0.9,
      }),
    });
    for (let i = 0; i < 10; i += 1) {
      await api('/api/memory', {
        method: 'POST',
        body: JSON.stringify({
          scope,
          content: `项目背景条目 ${i}`,
          kind: 'work_context',
          confidence: 0.9,
        }),
      });
    }

    const before = fake.requests.length;
    const events = await collectSse(conversation.body.id, 'Give me concise answers');
    const context = events.find((event: any) => event.type === 'context');
    assert.ok(context.plan.memoryHits >= 1);
    const mainRequest = fake.requests
      .slice(before)
      .map((request) => request.body)
      .find((body) => !JSON.stringify(body.messages).includes('记忆整理器'));
    assert.match(mainRequest.messages[0].content, /用户希望所有解释都很简洁/);
  } finally {
    await api('/api/knowledge/settings', {
      method: 'PUT',
      body: JSON.stringify({ modelId: null }),
    });
  }
});

test('知识库 v2：embedding + 混合检索 + 上传 / URL 导入 / 重新索引 / 挂载过滤', async () => {
  const embedModel = await api('/api/models', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Fake Embed',
      providerType: 'openai_compatible',
      modelName: 'fake-embed',
      baseUrl: fake.baseUrl,
      contextWindow: 8192,
      capabilities: ['embedding'],
    }),
  });
  assert.equal(embedModel.status, 201);
  const settings = await api('/api/knowledge/settings', {
    method: 'PUT',
    body: JSON.stringify({ modelId: embedModel.body.id, weight: 0.4 }),
  });
  assert.equal(settings.status, 200);
  assert.equal(settings.body.configured, true);
  assert.equal(settings.body.weight, 0.4);

  const base1 = await api('/api/knowledge-bases', { method: 'POST', body: JSON.stringify({ name: 'v2 库 A' }) });
  const base2 = await api('/api/knowledge-bases', { method: 'POST', body: JSON.stringify({ name: 'v2 库 B' }) });
  const doc1 = await api(`/api/knowledge-bases/${base1.body.id}/documents`, {
    method: 'POST',
    body: JSON.stringify({ title: '备份手册', content: '备份失败时请检查磁盘空间并查看日志。' }),
  });
  assert.equal(doc1.status, 201);
  assert.equal(doc1.body.indexStatus, 'embedded');
  assert.ok(doc1.body.embeddedChunks >= 1);
  await api(`/api/knowledge-bases/${base2.body.id}/documents`, {
    method: 'POST',
    body: JSON.stringify({ title: '无关文档', content: '今天天气不错，适合散步。' }),
  });

  const hybrid = await api(`/api/knowledge/search?q=${encodeURIComponent('备份失败')}`);
  assert.ok(hybrid.body.items.length >= 1);
  assert.equal(hybrid.body.items[0].mode, 'hybrid');
  assert.equal(hybrid.body.items[0].title, '备份手册');

  const reindexed = await api(`/api/knowledge-documents/${doc1.body.id}/reindex`, { method: 'POST' });
  assert.equal(reindexed.status, 200);
  assert.equal(reindexed.body.indexStatus, 'embedded');

  const upload = await api(`/api/knowledge-bases/${base1.body.id}/documents/upload`, {
    method: 'POST',
    body: JSON.stringify({
      filename: 'guide.md',
      base64: Buffer.from('# 指南\n\n部署失败时先看配置。').toString('base64'),
    }),
  });
  assert.equal(upload.status, 201);
  assert.match(upload.body.title, /guide\.md/);
  assert.ok(upload.body.chunkCount >= 1);

  process.env.ASTER_ALLOW_LOCAL_FETCH = '1';
  const fromUrl = await api(`/api/knowledge-bases/${base1.body.id}/documents/from-url`, {
    method: 'POST',
    body: JSON.stringify({ url: `http://127.0.0.1:${fake.port}/page` }),
  });
  delete process.env.ASTER_ALLOW_LOCAL_FETCH;
  assert.equal(fromUrl.status, 201);
  assert.equal(fromUrl.body.title, '测试页面');
  assert.match(fromUrl.body.content, /部署失败/);

  const model = await api('/api/models', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Fake Mount Model',
      providerType: 'openai_compatible',
      modelName: 'fake-chat',
      baseUrl: fake.baseUrl,
      contextWindow: 8192,
      maxOutputTokens: 512,
    }),
  });
  const agent = await api('/api/agents', {
    method: 'POST',
    body: JSON.stringify({ name: '挂载测试助手', modelId: model.body.id, knowledgeBaseIds: [base1.body.id] }),
  });
  const conversation = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ agentId: agent.body.id }),
  });
  const events = await collectSse(conversation.body.id, '备份失败怎么办');
  const contextEvent = events.find((event: any) => event.type === 'context');
  assert.ok(contextEvent.knowledgeSources.length >= 1);
  assert.ok(contextEvent.knowledgeSources.every((source: any) => source.title !== '无关文档'));

  await api('/api/knowledge/settings', { method: 'PUT', body: JSON.stringify({ modelId: null }) });
  await api(`/api/knowledge-bases/${base1.body.id}`, { method: 'DELETE' });
  await api(`/api/knowledge-bases/${base2.body.id}`, { method: 'DELETE' });
});

test('记忆 v3 + 上下文：重复清理 / 作用域召回 / 上下文窗口覆盖', async () => {
  const model = await api('/api/models', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Fake Scope Model',
      providerType: 'openai_compatible',
      modelName: 'fake-chat',
      baseUrl: fake.baseUrl,
      contextWindow: 16384,
      maxOutputTokens: 1024,
    }),
  });
  const agent = await api('/api/agents', {
    method: 'POST',
    body: JSON.stringify({ name: '记忆作用域助手', modelId: model.body.id }),
  });
  const conversation = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ agentId: agent.body.id }),
  });

  await api('/api/memory', {
    method: 'POST',
    body: JSON.stringify({ scope: `agent:${agent.body.id}`, content: '用户喜欢用中文回复', kind: 'preference' }),
  });
  await api('/api/memory', {
    method: 'POST',
    body: JSON.stringify({ content: '用户偏好用中文回答，代码修改后要给出验证结果', kind: 'preference' }),
  });
  await api('/api/memory', {
    method: 'POST',
    body: JSON.stringify({ content: '用户偏好用中文回答，代码修改后要给出验证结果。', kind: 'preference' }),
  });

  const duplicates = await api('/api/memory/duplicates');
  assert.ok(duplicates.body.items.length >= 1, '应能发现近重复记忆');
  const cleanup = await api('/api/memory/cleanup-duplicates', { method: 'POST', body: JSON.stringify({}) });
  assert.ok(cleanup.body.archived >= 1, '一键清理应归档重复项');

  await api(`/api/conversations/${conversation.body.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ contextWindowOverride: 4096 }),
  });
  const events = await collectSse(conversation.body.id, '请用中文回复');
  const contextEvent = events.find((event: any) => event.type === 'context');
  assert.equal(contextEvent.plan.windowTokens, 4096, '应使用会话覆盖的上下文窗口');
  assert.ok(contextEvent.plan.memoryHits >= 1, '应召回 agent 作用域的记忆');
});

test('对话参数：1M 上下文窗口与推理强度创建、持久化并传入模型请求', async () => {
  const model = await api('/api/models', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Fake Reasoning Model',
      providerType: 'openai_compatible',
      modelName: 'fake-chat',
      baseUrl: fake.baseUrl,
      contextWindow: 32768,
      maxOutputTokens: 1024,
      capabilities: ['tools', 'reasoning'],
    }),
  });
  assert.deepEqual(model.body.reasoningEfforts, ['none', 'low', 'medium', 'high']);
  const agent = await api('/api/agents', {
    method: 'POST',
    body: JSON.stringify({ name: '推理参数助手', modelId: model.body.id, toolNames: [] }),
  });
  const conversation = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({
      agentId: agent.body.id,
      contextWindowOverride: 1_000_000,
      reasoningEffort: 'high',
    }),
  });
  assert.equal(conversation.status, 201);
  assert.equal(conversation.body.contextWindowOverride, 1_000_000);
  assert.equal(conversation.body.reasoningEffort, 'high');

  const beforeHigh = fake.requests.length;
  const events = await collectSse(conversation.body.id, '本地推理：验证长上下文和推理强度');
  assert.equal(
    events
      .filter((event: any) => event.type === 'reasoning_delta')
      .map((event: any) => event.text)
      .join(''),
    '先检查本地模型的能力和参数，再组织最终回答。',
    'SSE 应转发模型返回的 reasoning 增量',
  );
  const contextEvent = events.find((event: any) => event.type === 'context');
  assert.equal(contextEvent.plan.windowTokens, 1_000_000, 'context plan 应使用 1M 覆盖');
  const mainHigh = fake.requests
    .slice(beforeHigh)
    .map((request) => request.body)
    .find(
      (body) =>
        !JSON.stringify(body.messages).includes('记忆整理器') &&
        !JSON.stringify(body.messages).includes('对话压缩器'),
    );
  assert.ok(mainHigh, '应发出主对话请求');
  assert.equal(mainHigh.reasoning_effort, 'high', '主请求应携带对话推理强度');
  const detailAfterHigh = await api(`/api/conversations/${conversation.body.id}`);
  const reasonedRun = detailAfterHigh.body.runs.find((run: any) => String(run.input).includes('本地推理'));
  const reasoningStep = reasonedRun?.steps?.find((step: any) => step.type === 'reasoning');
  assert.equal(
    reasoningStep?.text,
    '先检查本地模型的能力和参数，再组织最终回答。',
    '推理过程应落入运行轨迹',
  );

  await api(`/api/conversations/${conversation.body.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ reasoningEffort: 'low', contextWindowOverride: 262144 }),
  });
  const persisted = await api(`/api/conversations/${conversation.body.id}`);
  assert.equal(persisted.body.conversation.reasoningEffort, 'low');
  assert.equal(persisted.body.conversation.contextWindowOverride, 262144);

  const beforeAuto = fake.requests.length;
  await api(`/api/conversations/${conversation.body.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ reasoningEffort: 'auto' }),
  });
  const autoEvents = await collectSse(conversation.body.id, '恢复自动推理');
  assert.equal(
    autoEvents.find((event: any) => event.type === 'context').plan.windowTokens,
    262144,
  );
  const mainAuto = fake.requests
    .slice(beforeAuto)
    .map((request) => request.body)
    .find(
      (body) =>
        !JSON.stringify(body.messages).includes('记忆整理器') &&
        !JSON.stringify(body.messages).includes('对话压缩器'),
    );
  assert.ok(mainAuto);
  assert.equal('reasoning_effort' in mainAuto, false, 'auto 时不应发送 reasoning_effort');

  await api(`/api/models/${model.body.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ capabilities: ['tools'] }),
  });
  await api(`/api/conversations/${conversation.body.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ reasoningEffort: 'high' }),
  });
  const beforeUnsupported = fake.requests.length;
  await collectSse(conversation.body.id, '非推理模型应忽略强度');
  const mainUnsupported = fake.requests
    .slice(beforeUnsupported)
    .map((request) => request.body)
    .find(
      (body) =>
        !JSON.stringify(body.messages).includes('记忆整理器') &&
        !JSON.stringify(body.messages).includes('对话压缩器'),
    );
  assert.ok(mainUnsupported);
  assert.equal(
    'reasoning_effort' in mainUnsupported,
    false,
    '模型未声明 reasoning 能力时不应发送 reasoning_effort',
  );

  const binaryModel = await api('/api/models', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Fake Toggle Reasoning Model',
      providerType: 'openai_compatible',
      modelName: 'fake-chat',
      baseUrl: fake.baseUrl,
      capabilities: ['tools', 'reasoning'],
      reasoningEfforts: ['none', 'on'],
    }),
  });
  assert.deepEqual(binaryModel.body.reasoningEfforts, ['none', 'on']);
  const binaryAgent = await api('/api/agents', {
    method: 'POST',
    body: JSON.stringify({ name: '开关推理助手', modelId: binaryModel.body.id, toolNames: [] }),
  });
  const binaryConversation = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ agentId: binaryAgent.body.id, reasoningEffort: 'on' }),
  });
  const beforeOn = fake.requests.length;
  await collectSse(binaryConversation.body.id, '验证布尔推理模型');
  const mainOn = fake.requests
    .slice(beforeOn)
    .map((request) => request.body)
    .find(
      (body) =>
        !JSON.stringify(body.messages).includes('记忆整理器') &&
        !JSON.stringify(body.messages).includes('对话压缩器'),
    );
  assert.ok(mainOn);
  assert.equal(mainOn.reasoning_effort, 'high', '布尔 on 档位应对应开启 thinking');

  await api(`/api/conversations/${binaryConversation.body.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ reasoningEffort: 'low' }),
  });
  const beforeUndeclared = fake.requests.length;
  await collectSse(binaryConversation.body.id, '验证未声明档位被忽略');
  const mainUndeclared = fake.requests
    .slice(beforeUndeclared)
    .map((request) => request.body)
    .find(
      (body) =>
        !JSON.stringify(body.messages).includes('记忆整理器') &&
        !JSON.stringify(body.messages).includes('对话压缩器'),
    );
  assert.ok(mainUndeclared);
  assert.equal(
    'reasoning_effort' in mainUndeclared,
    false,
    '模型未声明的 reasoning effort 档位不应发送',
  );
});
