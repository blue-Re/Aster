import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { FakeModelServer, type Intent } from './helpers/fake-model-server.js';
import { expandCommandTemplate, splitCommandArgs } from '../services/commands/service.js';

// ---------------------------------------------------------------------------
// 环境（必须在动态导入 gateway 模块之前设置）
// ---------------------------------------------------------------------------

const dataDir = mkdtempSync(join(tmpdir(), 'harness-p4-'));
const wsRoot = mkdtempSync(join(tmpdir(), 'harness-p4-ws-'));
process.env.ASTER_DATA_DIR = dataDir;
process.env.GATEWAY_PORT = '0';
process.env.MEMORY_EXTRACTION = 'off';
process.env.LOG_LEVEL = 'error';

const STDIO_SCRIPT = join(dataDir, 'fake-mcp-stdio.mjs');
const STDIO_SERVER_SOURCE = `
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let i;
  while ((i = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, i).trim();
    buffer = buffer.slice(i + 1);
    if (line) handle(JSON.parse(line));
  }
});
function send(msg) { process.stdout.write(JSON.stringify(msg) + '\\n'); }
function handle(msg) {
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'fake-stdio', version: '1.0.0' } } });
    return;
  }
  if (msg.method === 'notifications/initialized') return;
  if (msg.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: msg.id, result: { tools: [
      { name: 'echo', description: '回显文本', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
      { name: 'add', description: '两数相加', inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] } }
    ] } });
    return;
  }
  if (msg.method === 'tools/call') {
    const args = msg.params.arguments || {};
    if (msg.params.name === 'echo') send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'echo:' + args.text }] } });
    else send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: String(args.a + args.b) }] } });
    return;
  }
  if (msg.method === 'resources/list') { send({ jsonrpc: '2.0', id: msg.id, result: { resources: [{ uri: 'mem://readme', name: 'readme', description: '说明文档', mimeType: 'text/plain' }] } }); return; }
  if (msg.method === 'resources/read') { send({ jsonrpc: '2.0', id: msg.id, result: { contents: [{ uri: msg.params.uri, mimeType: 'text/plain', text: 'hello from resource' }] } }); return; }
  if (msg.method === 'ping') { send({ jsonrpc: '2.0', id: msg.id, result: {} }); return; }
  if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } });
}
`;

// 假的 Streamable HTTP MCP 服务：initialize 用 JSON 响应，tools/call 用 SSE 响应
let httpMcpServer: Server | null = null;
let httpMcpUrl = '';
let httpMcpSession = '';

function startHttpMcpServer(): Promise<void> {
  httpMcpServer = http.createServer(async (req, res) => {
    if (req.method === 'DELETE') {
      res.writeHead(204);
      res.end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    let msg: any = {};
    try {
      msg = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      res.writeHead(400);
      res.end('bad json');
      return;
    }
    const reply = (result: unknown) => {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        ...(httpMcpSession ? { 'mcp-session-id': httpMcpSession } : {}),
      });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
    };
    if (msg.method === 'initialize') {
      httpMcpSession = 'sess-phase4';
      reply({
        protocolVersion: '2025-06-18',
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'fake-http', version: '0.1.0' },
      });
      return;
    }
    if (msg.method === 'notifications/initialized') {
      res.writeHead(202);
      res.end();
      return;
    }
    if (req.headers['mcp-session-id'] !== 'sess-phase4') {
      res.writeHead(400);
      res.end('missing session');
      return;
    }
    if (msg.method === 'tools/list') {
      reply({
        tools: [
          {
            name: 'search',
            description: '搜索知识条目',
            inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
          },
        ],
      });
      return;
    }
    if (msg.method === 'tools/call') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(
        `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progress: 50 } })}\n\n`,
      );
      res.write(
        `event: message\ndata: ${JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: { content: [{ type: 'text', text: `found:${msg.params.arguments.q}` }] },
        })}\n\n`,
      );
      res.end();
      return;
    }
    if (msg.method === 'resources/list') {
      reply({ resources: [] });
      return;
    }
    if (msg.id !== undefined) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } }));
    }
  });
  return new Promise<void>((resolve) => httpMcpServer!.listen(0, '127.0.0.1', () => resolve())).then(() => {
    const address = httpMcpServer!.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    httpMcpUrl = `http://127.0.0.1:${port}/mcp`;
  });
}

// ---------------------------------------------------------------------------
// 假模型 planner
// ---------------------------------------------------------------------------

function planner(body: any): Intent {
  const messages: any[] = body.messages ?? [];
  const system = messages
    .filter((message: any) => message.role === 'system')
    .map((message: any) => String(message.content))
    .join('\n');
  if (system.includes('对话压缩器')) return { kind: 'json', content: '摘要：测试压缩' };
  if (system.includes('记忆整理器')) return { kind: 'json', content: '[]' };

  const lastUser = [...messages].reverse().find((message: any) => message.role === 'user');
  const input = String(lastUser?.content ?? '');
  const toolMessages = messages.filter((message: any) => message.role === 'tool');
  const names = toolMessages.map((message: any) => String(message.name ?? ''));
  const lastToolContent = String(toolMessages[toolMessages.length - 1]?.content ?? '');

  // ---- 子 agent 循环 ----
  if (system.includes('你是子 agent')) {
    if (input.includes('子任务A')) {
      if (!names.includes('read_file')) {
        return {
          kind: 'tool',
          calls: [{ id: 'sub_a_read', name: 'read_file', arguments: JSON.stringify({ path: 'app.txt' }) }],
        };
      }
      if (!names.includes('write_file')) {
        return {
          kind: 'tool',
          calls: [
            {
              id: 'sub_a_write',
              name: 'write_file',
              arguments: JSON.stringify({ path: 'subagent-should-not-write.txt', content: 'nope' }),
            },
          ],
        };
      }
      return { kind: 'reply', text: 'A结论：文件内容是 hello-subagent；写入被拒绝。' };
    }
    if (input.includes('子任务B')) return { kind: 'reply', text: 'B结论：2+2=4' };
    return { kind: 'reply', text: '子任务完成' };
  }

  // ---- 主循环：子 agent 委派 ----
  if (input.includes('并行调研')) {
    if (names.includes('run_subagent')) return { kind: 'reply', text: '汇总完成：A+B' };
    return {
      kind: 'tool',
      calls: [
        {
          id: 'call_subagent',
          name: 'run_subagent',
          arguments: JSON.stringify({
            tasks: [
              { title: '调研A', prompt: '子任务A：读取 app.txt 并汇报' },
              { title: '调研B', prompt: '子任务B：计算 2+2' },
            ],
          }),
        },
      ],
    };
  }

  // ---- MCP 工具 ----
  if (input.includes('用 MCP 搜索')) {
    if (lastToolContent.includes('found:hello')) return { kind: 'reply', text: '搜索结果：found:hello' };
    if (names.some((name) => name.startsWith('mcp__'))) return { kind: 'reply', text: 'MCP 调用未成功' };
    return {
      kind: 'tool',
      calls: [{ id: 'call_mcp_search', name: 'mcp__fake_http__search', arguments: JSON.stringify({ q: 'hello' }) }],
    };
  }

  // ---- 技能 ----
  if (input.includes('用技能检查')) {
    if (names.includes('load_skill')) {
      return {
        kind: 'reply',
        text: lastToolContent.includes('技能指令内容') ? '技能已加载并生效' : '技能加载失败',
      };
    }
    return {
      kind: 'tool',
      calls: [{ id: 'call_skill', name: 'load_skill', arguments: JSON.stringify({ skill: 'code-review' }) }],
    };
  }

  // ---- 评测：计算题 ----
  if (input.includes('请计算 128 * 42')) {
    if (names.includes('calculator')) return { kind: 'reply', text: '计算结果是 5376。' };
    return {
      kind: 'tool',
      calls: [{ id: 'call_calc_eval', name: 'calculator', arguments: JSON.stringify({ expression: '128 * 42' }) }],
    };
  }

  return { kind: 'reply', text: `收到：${input.slice(0, 20)}` };
}

// ---------------------------------------------------------------------------
// HTTP 辅助
// ---------------------------------------------------------------------------

let baseUrl = '';
let server: Server | null = null;
let fake: FakeModelServer;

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

function parseSse(buffer: string): { events: any[]; rest: string } {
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
        // ignore
      }
    }
  }
  return { events, rest };
}

/** 发送消息并按需自动处理审批，返回全部 SSE 事件与 runId */
async function collectRun(
  conversationId: string,
  input: string,
  options: { decide?: (event: any) => string | null } = {},
): Promise<{ events: any[]; runId: string }> {
  const response = await fetch(`${baseUrl}/api/conversations/${conversationId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ input }),
  });
  assert.equal(response.status, 200, 'SSE 状态应为 200');
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let runId = '';
  const events: any[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parsed = parseSse(buffer);
    buffer = parsed.rest;
    for (const event of parsed.events) {
      events.push(event);
      if (event.type === 'run_started') runId = event.runId;
      if (event.type === 'approval_request') {
        const decision = options.decide ? options.decide(event) : 'allow';
        if (decision) {
          const res = await fetch(`${baseUrl}/api/runs/${runId}/approvals/${event.approvalId}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ decision }),
          });
          assert.equal(res.status, 200, '审批提交应成功');
        }
      }
    }
  }
  return { events, runId };
}

let modelId = '';
let agentId = '';
let workspaceId = '';
let stdioServerId = '';
let httpServerId = '';

before(async () => {
  writeFileSync(STDIO_SCRIPT, STDIO_SERVER_SOURCE, 'utf8');
  await startHttpMcpServer();
  writeFileSync(join(wsRoot, 'app.txt'), 'hello-subagent\nsecond line\n', 'utf8');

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

  const ws = await api('/api/workspaces', { method: 'POST', body: JSON.stringify({ path: wsRoot }) });
  assert.equal(ws.status, 201);
  workspaceId = ws.body.id;

  const model = await api('/api/models', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Phase4 Fake Model',
      providerType: 'openai_compatible',
      modelName: 'fake-chat',
      baseUrl: fake.baseUrl,
      contextWindow: 32768,
      maxOutputTokens: 2048,
    }),
  });
  assert.equal(model.status, 201);
  modelId = model.body.id;

  const agent = await api('/api/agents', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Phase4 助手',
      systemPrompt: '你是 Phase4 测试助手。',
      modelId,
      maxSteps: 8,
      toolNames: [
        'calculator',
        'current_time',
        'list_dir',
        'glob',
        'grep',
        'read_file',
        'write_file',
        'load_skill',
        'run_subagent',
      ],
    }),
  });
  assert.equal(agent.status, 201);
  agentId = agent.body.id;
});

after(async () => {
  const { McpManager } = await import('../services/mcp/manager.js');
  const { getDb } = await import('../db.js');
  new McpManager(getDb()).closeAll();
  await new Promise<void>((resolve) => server?.close(() => resolve()) ?? resolve());
  await new Promise<void>((resolve) => httpMcpServer?.close(() => resolve()) ?? resolve());
  await fake.stop();
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(wsRoot, { recursive: true, force: true });
});

async function newConversation(overrides: Record<string, unknown> = {}): Promise<string> {
  const created = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ agentId, ...overrides }),
  });
  assert.equal(created.status, 201);
  return created.body.id as string;
}

/* ------------------------------ MCP ------------------------------ */

test('MCP stdio：新增 / 自动发现工具 / 资源读取 / 启停 / 连接测试', async () => {
  const created = await api('/api/mcp-servers', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Fake Stdio',
      transport: 'stdio',
      command: process.execPath,
      args: [STDIO_SCRIPT],
    }),
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  stdioServerId = created.body.id;
  assert.equal(created.body.status, 'connected');
  assert.equal(created.body.tools.length, 2);
  assert.deepEqual(
    created.body.tools.map((tool: any) => tool.name).sort(),
    ['add', 'echo'],
  );
  assert.equal(created.body.serverInfo?.serverInfo?.name, 'fake-stdio');

  const list = await api('/api/mcp-servers');
  assert.equal(list.status, 200);
  assert.ok(list.body.items.some((item: any) => item.id === stdioServerId));

  const refresh = await api(`/api/mcp-servers/${stdioServerId}/refresh`, { method: 'POST' });
  assert.equal(refresh.status, 200);
  assert.equal(refresh.body.ok, true);

  const resources = await api(`/api/mcp-servers/${stdioServerId}/resources`);
  assert.equal(resources.status, 200);
  assert.equal(resources.body.items.length, 1);
  assert.equal(resources.body.items[0].uri, 'mem://readme');

  const read = await api(`/api/mcp-servers/${stdioServerId}/resources/read`, {
    method: 'POST',
    body: JSON.stringify({ uri: 'mem://readme' }),
  });
  assert.equal(read.status, 200);
  assert.equal(read.body.contents[0].text, 'hello from resource');

  // 停用 → 状态 disabled；重新启用 → 自动重连并恢复工具缓存
  const disabled = await api(`/api/mcp-servers/${stdioServerId}`, {
    method: 'PATCH',
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal(disabled.status, 200);
  assert.equal(disabled.body.enabled, false);
  assert.equal(disabled.body.status, 'disabled');

  const enabled = await api(`/api/mcp-servers/${stdioServerId}`, {
    method: 'PATCH',
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.body.enabled, true);
  assert.equal(enabled.body.status, 'connected');
  assert.equal(enabled.body.tools.length, 2);

  // 连接测试：不存在的命令 → ok=false + 错误信息；合法配置 → ok=true
  const bad = await api('/api/mcp-servers/test', {
    method: 'POST',
    body: JSON.stringify({ transport: 'stdio', command: '/definitely/not/a/command-xyz' }),
  });
  assert.equal(bad.status, 200);
  assert.equal(bad.body.ok, false);
  assert.ok(String(bad.body.error ?? '').length > 0);

  const good = await api('/api/mcp-servers/test', {
    method: 'POST',
    body: JSON.stringify({ transport: 'stdio', command: process.execPath, args: [STDIO_SCRIPT] }),
  });
  assert.equal(good.status, 200);
  assert.equal(good.body.ok, true);
  assert.equal(good.body.tools.length, 2);
});

test('MCP HTTP（Streamable HTTP）：服务端工具进入模型工具列表并经审批执行', async () => {
  const created = await api('/api/mcp-servers', {
    method: 'POST',
    body: JSON.stringify({ name: 'Fake HTTP', transport: 'http', url: httpMcpUrl }),
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  httpServerId = created.body.id;
  assert.equal(created.body.status, 'connected');
  assert.equal(created.body.tools[0].name, 'search');

  // 校验配置：http 类型缺 url → 400
  const invalid = await api('/api/mcp-servers', {
    method: 'POST',
    body: JSON.stringify({ name: '缺 URL', transport: 'http' }),
  });
  assert.equal(invalid.status, 400);

  // ask 模式：模型调用 mcp__fake_http__search → 弹出审批 → 允许 → 返回 found:hello
  const conversationId = await newConversation({ workspaceId });
  const { events } = await collectRun(conversationId, '用 MCP 搜索 hello', { decide: () => 'allow' });
  const approvals = events.filter((event) => event.type === 'approval_request');
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].tool, 'mcp__fake_http__search');
  assert.match(approvals[0].summary, /MCP 工具/);
  assert.match(approvals[0].summary, /Fake HTTP/);

  const toolResults = events.filter((event) => event.type === 'tool_result' && event.name === 'mcp__fake_http__search');
  assert.equal(toolResults.length, 1);
  assert.equal(toolResults[0].ok, true);
  assert.match(JSON.stringify(toolResults[0].result), /found:hello/);
  const done = events.find((event) => event.type === 'done');
  assert.equal(done.status, 'succeeded');
  assert.match(String(done.output), /搜索结果：found:hello/);

  // 模型收到的工具列表里包含 MCP 工具（带 [MCP · 服务名] 描述前缀）
  const firstMainRequest = fake.requests.find((request) => {
    const msgs = request.body.messages ?? [];
    return msgs.some((message: any) => String(message.content ?? '').includes('用 MCP 搜索 hello')) &&
      Array.isArray(request.body.tools) &&
      request.body.tools.some((tool: any) => tool.function?.name === 'mcp__fake_http__search');
  });
  assert.ok(firstMainRequest, '模型请求里应带 mcp__fake_http__search 工具定义');
  const toolDef = firstMainRequest!.body.tools.find((tool: any) => tool.function.name === 'mcp__fake_http__search');
  assert.match(toolDef.function.description, /\[MCP · Fake HTTP\]/);

  // readonly 模式：MCP 工具被直接拒绝（不弹审批）
  const readonlyConversation = await newConversation({ workspaceId });
  await api(`/api/conversations/${readonlyConversation}`, {
    method: 'PATCH',
    body: JSON.stringify({ permissionMode: 'readonly' }),
  });
  const readonlyRun = await collectRun(readonlyConversation, '只读模式用 MCP 搜索 hello');
  assert.equal(readonlyRun.events.filter((event) => event.type === 'approval_request').length, 0);
  const denied = readonlyRun.events.find((event) => event.type === 'tool_result' && event.name === 'mcp__fake_http__search');
  assert.equal(denied.ok, false);
  assert.match(String(denied.result), /只读/);
});

/* ------------------------------ 技能 / 命令 / 规则 ------------------------------ */

test('Skills：扫描 SKILL.md、启停开关、按需 load_skill 加载', async () => {
  mkdirSync(join(dataDir, 'skills', 'code-review'), { recursive: true });
  mkdirSync(join(wsRoot, '.aster', 'skills', 'project-review'), { recursive: true });
  writeFileSync(
    join(wsRoot, '.aster', 'skills', 'project-review', 'SKILL.md'),
    ['---', 'name: project-review', 'description: 项目级审查技能', '---', '', '# 项目级审查', ''].join('\n'),
    'utf8',
  );
  writeFileSync(
    join(dataDir, 'skills', 'code-review', 'SKILL.md'),
    [
      '---',
      'name: code-review',
      'description: 代码审查：先列风险再给结论',
      '---',
      '',
      '# 代码审查',
      '技能指令内容：逐文件列出风险等级，并给出修复建议。',
      '',
    ].join('\n'),
    'utf8',
  );

  const list = await api(`/api/skills?workspaceId=${workspaceId}`);
  assert.equal(list.status, 200);
  const skill = list.body.items.find((item: any) => item.id === 'user:code-review');
  assert.ok(skill, '应扫描到用户级技能');
  assert.equal(skill.name, 'code-review');
  assert.match(skill.description, /代码审查/);
  assert.equal(skill.enabled, true);
  assert.equal(skill.body, undefined, '列表接口不返回技能正文');
  const projectSkill = list.body.items.find((item: any) => item.id === 'project:project-review');
  assert.ok(projectSkill, '应扫描到 .aster 项目级技能');
  assert.equal(projectSkill.source, 'aster');

  // API 新建技能 → 停用 → 启用 → 删除
  const created = await api('/api/skills', {
    method: 'POST',
    body: JSON.stringify({ name: 'summarize', description: '总结文本', content: '把输入总结成三点。' }),
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.id, 'user:summarize');
  assert.ok(existsSync(join(dataDir, 'skills', 'summarize', 'SKILL.md')));

  const disabled = await api(`/api/skills/${encodeURIComponent('user:summarize')}/toggle`, {
    method: 'POST',
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal(disabled.status, 200);
  let afterToggle = await api(`/api/skills`);
  assert.equal(afterToggle.body.items.find((item: any) => item.id === 'user:summarize').enabled, false);

  await api(`/api/skills/${encodeURIComponent('user:summarize')}/toggle`, {
    method: 'POST',
    body: JSON.stringify({ enabled: true }),
  });
  const removed = await api(`/api/skills/${encodeURIComponent('user:summarize')}`, { method: 'DELETE' });
  assert.equal(removed.status, 204);
  afterToggle = await api('/api/skills');
  assert.ok(!afterToggle.body.items.some((item: any) => item.id === 'user:summarize'));

  // 运行时：系统提示包含 <skills> 目录；模型调用 load_skill 后拿到完整指令
  const conversationId = await newConversation({ workspaceId });
  const before = fake.requests.length;
  const { events } = await collectRun(conversationId, '用技能检查这段代码');
  const systemMessage = String(fake.requests[before].body.messages.find((m: any) => m.role === 'system')?.content ?? '');
  assert.match(systemMessage, /<skills>/);
  assert.match(systemMessage, /code-review/);
  assert.match(systemMessage, /load_skill/);

  const skillResult = events.find((event) => event.type === 'tool_result' && event.name === 'load_skill');
  assert.ok(skillResult, '应出现 load_skill 工具结果');
  assert.equal(skillResult.ok, true);
  assert.match(JSON.stringify(skillResult.result), /技能指令内容/);
  const done = events.find((event) => event.type === 'done');
  assert.match(String(done.output), /技能已加载并生效/);
});

test('自定义命令：扫描 / 保存 / 删除，模板参数展开', async () => {
  assert.deepEqual(splitCommandArgs('"hello world" foo'), ['hello world', 'foo']);
  assert.equal(
    expandCommandTemplate('修复 $1 与 $2：$ARGUMENTS', '"登录页" 按钮'),
    '修复 登录页 与 按钮：\"登录页\" 按钮',
  );

  const cmdDir = join(wsRoot, '.aster', 'commands');
  mkdirSync(cmdDir, { recursive: true });
  writeFileSync(
    join(cmdDir, 'fix.md'),
    ['---', 'description: 修复一个问题', 'argument-hint: <问题描述>', '---', '', '请修复：$ARGUMENTS', ''].join('\n'),
    'utf8',
  );

  const list = await api(`/api/commands?workspaceId=${workspaceId}`);
  assert.equal(list.status, 200);
  const fix = list.body.items.find((item: any) => item.name === 'fix');
  assert.ok(fix);
  assert.equal(fix.scope, 'project');
  assert.equal(fix.description, '修复一个问题');
  assert.equal(fix.argumentHint, '<问题描述>');
  assert.equal(fix.template, '请修复：$ARGUMENTS');

  const saved = await api('/api/commands', {
    method: 'POST',
    body: JSON.stringify({ name: 'greet', description: '问候', argumentHint: '<名字>', template: '你好，$1！$ARGUMENTS' }),
  });
  assert.equal(saved.status, 201);
  assert.equal(saved.body.scope, 'user');
  assert.ok(existsSync(join(dataDir, 'commands', 'greet.md')));

  const listAfter = await api('/api/commands');
  assert.ok(listAfter.body.items.some((item: any) => item.name === 'greet'));
  assert.equal(expandCommandTemplate(saved.body.template, '小明 今天好吗'), '你好，小明！小明 今天好吗');

  const bad = await api('/api/commands', {
    method: 'POST',
    body: JSON.stringify({ name: '../evil', template: 'x' }),
  });
  assert.equal(bad.status, 400);

  const removed = await api('/api/commands/greet', { method: 'DELETE' });
  assert.equal(removed.status, 204);
  const listFinal = await api('/api/commands');
  assert.ok(!listFinal.body.items.some((item: any) => item.name === 'greet'));
});

test('规则：用户级 + 项目级 AGENTS.md 自动注入，可整体开关', async () => {
  writeFileSync(join(dataDir, 'AGENTS.md'), '用户规则：所有回答必须用中文。\n', 'utf8');
  writeFileSync(join(wsRoot, 'AGENTS.md'), '项目规则：结论必须给出文件依据。\n', 'utf8');
  mkdirSync(join(wsRoot, '.aster', 'rules'), { recursive: true });
  writeFileSync(join(wsRoot, '.aster', 'rules', 'project-extra.md'), '项目补充规则：先列假设再给结论。\n', 'utf8');

  const rules = await api(`/api/rules?workspaceId=${workspaceId}`);
  assert.equal(rules.status, 200);
  assert.equal(rules.body.enabled, true);
  assert.equal(rules.body.items.length, 3);
  assert.ok(rules.body.items.some((item: any) => item.scope === 'user' && item.content.includes('用户规则')));
  assert.ok(rules.body.items.some((item: any) => item.scope === 'project' && item.content.includes('项目规则')));
  assert.ok(rules.body.items.some((item: any) => item.scope === 'project' && item.content.includes('项目补充规则')));

  // 运行时注入到系统提示
  const conversationId = await newConversation({ workspaceId });
  const before = fake.requests.length;
  await collectRun(conversationId, '检查代码规则是否生效');
  const systemWithRules = String(
    fake.requests[before].body.messages.find((m: any) => m.role === 'system')?.content ?? '',
  );
  assert.match(systemWithRules, /<rules>/);
  assert.match(systemWithRules, /用户规则：所有回答必须用中文/);
  assert.match(systemWithRules, /项目规则：结论必须给出文件依据/);
  assert.match(systemWithRules, /<engineering_baseline>/);
  assert.match(rules.body.template, /项目编码规范/);

  // 关闭规则开关 → 不再注入
  const off = await api('/api/rules/settings', { method: 'PUT', body: JSON.stringify({ enabled: false }) });
  assert.equal(off.status, 200);
  const rulesOff = await api(`/api/rules?workspaceId=${workspaceId}`);
  assert.equal(rulesOff.body.enabled, false);
  assert.equal(rulesOff.body.items.length, 0);

  const beforeOff = fake.requests.length;
  await collectRun(conversationId, '检查代码规则是否还生效');
  const systemWithoutRules = String(
    fake.requests[beforeOff].body.messages.find((m: any) => m.role === 'system')?.content ?? '',
  );
  assert.ok(!systemWithoutRules.includes('<rules>'));
  assert.ok(!systemWithoutRules.includes('<engineering_baseline>'));

  // 保存用户规则并重新开启
  const saved = await api('/api/rules/user', {
    method: 'PUT',
    body: JSON.stringify({ content: '用户规则 v2：回答保持简洁。\n' }),
  });
  assert.equal(saved.status, 200);
  assert.equal(readFileSync(join(dataDir, 'AGENTS.md'), 'utf8'), '用户规则 v2：回答保持简洁。\n');
  await api('/api/rules/settings', { method: 'PUT', body: JSON.stringify({ enabled: true }) });
  const rulesOn = await api(`/api/rules?workspaceId=${workspaceId}`);
  assert.equal(rulesOn.body.enabled, true);
  assert.ok(rulesOn.body.items.some((item: any) => item.content.includes('用户规则 v2')));
});

test('运行体检：返回能力状态与最近运行质量摘要', async () => {
  const result = await api('/api/diagnostics/overview?days=14');
  assert.equal(result.status, 200);
  assert.equal(result.body.runtime.version.length > 0, true);
  assert.equal(result.body.capabilities.tools.total >= 1, true);
  assert.equal(typeof result.body.capabilities.ssh.available, 'boolean');
  assert.equal(result.body.capabilities.computer.platform, process.platform);
  assert.equal(result.body.quality.windowDays, 14);
  assert.equal(result.body.quality.totalRuns >= 0, true);
  assert.ok(Array.isArray(result.body.quality.errorBreakdown));
});

/* ------------------------------ 子 agent ------------------------------ */

test('子 agent：独立上下文并行委派、只读工具限制、结果回传且不污染主会话', async () => {
  const conversationId = await newConversation({ workspaceId });
  const { events, runId } = await collectRun(conversationId, '并行调研两个问题');

  const subagentEvent = events.find((event) => event.type === 'subagent');
  assert.ok(subagentEvent, '应发出 subagent 事件');
  assert.equal(subagentEvent.tasks.length, 2);
  assert.ok(subagentEvent.tasks.every((task: any) => task.ok === true));
  const taskA = subagentEvent.tasks.find((task: any) => task.title === '调研A');
  const taskB = subagentEvent.tasks.find((task: any) => task.title === '调研B');
  assert.match(taskA.output, /A结论：文件内容是 hello-subagent/);
  assert.match(taskB.output, /B结论：2\+2=4/);
  assert.ok(taskA.subRunId && taskB.subRunId);

  const done = events.find((event) => event.type === 'done');
  assert.equal(done.status, 'succeeded');
  assert.equal(done.output, '汇总完成：A+B');

  // 主会话消息：只有 run_subagent 的工具结果，没有子 agent 内部的 read_file / write_file 工具消息
  const detail = await api(`/api/conversations/${conversationId}`);
  const messages = detail.body.messages as any[];
  const toolMessageNames = messages.filter((message) => message.role === 'tool').map((message) => message.name);
  assert.deepEqual(toolMessageNames, ['run_subagent']);
  assert.ok(!messages.some((message) => message.role === 'assistant' && message.content.includes('A结论')));
  const subagentToolMessage = messages.find((message) => message.name === 'run_subagent');
  assert.match(subagentToolMessage.content, /A结论：文件内容是 hello-subagent/);
  assert.match(subagentToolMessage.content, /B结论：2\+2=4/);

  // 子 agent 只读限制：write_file 被拒绝，没有写出文件
  assert.ok(!existsSync(join(wsRoot, 'subagent-should-not-write.txt')), '子 agent 不应写出文件');

  // 子 run 独立入库，parent_run_id 指向主 run，conversation_id 为 NULL
  const childRuns = await api(`/api/runs?parentRunId=${runId}`);
  assert.equal(childRuns.status, 200);
  assert.equal(childRuns.body.items.length, 2);
  for (const child of childRuns.body.items) {
    assert.equal(child.parentRunId, runId);
    assert.equal(child.conversationId, null);
    assert.equal(child.status, 'succeeded');
  }
  const runA = childRuns.body.items.find((child: any) => child.input.includes('子任务A'));
  const subSteps = runA.steps as any[];
  const writeStep = subSteps.find((step) => step.type === 'tool' && step.name === 'write_file');
  assert.ok(writeStep, '子 run 的步骤里应记录被拒绝的 write_file');
  assert.equal(writeStep.status, 'failed');
  assert.match(String(writeStep.result?.error ?? ''), /只读工具/);
  const readStep = subSteps.find((step) => step.type === 'tool' && step.name === 'read_file');
  assert.equal(readStep.status, 'completed');

  // 主 run 的步骤里有 subagent 记录
  const mainRun = await api(`/api/runs/${runId}`);
  assert.ok(mainRun.body.steps.some((step: any) => step.type === 'subagent'));
});

/* ------------------------------ 自动化 ------------------------------ */

test('自动化：手动执行创建会话与运行记录，到期任务由调度函数触发', async () => {
  const created = await api('/api/automations', {
    method: 'POST',
    body: JSON.stringify({
      name: '每日状态总结',
      prompt: '自动化测试：请汇报当前状态',
      agentId,
      scheduleKind: 'manual',
      permissionMode: 'readonly',
    }),
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const automationId = created.body.id;
  assert.equal(created.body.scheduleKind, 'manual');
  assert.equal(created.body.nextRunAt, null);
  assert.equal(created.body.permissionMode, 'readonly');

  // 参数校验：interval 缺少间隔 → 400
  const invalid = await api('/api/automations', {
    method: 'POST',
    body: JSON.stringify({ name: '坏任务', prompt: 'x', scheduleKind: 'interval' }),
  });
  assert.equal(invalid.status, 400);

  const run = await api(`/api/automations/${automationId}/run`, { method: 'POST' });
  assert.equal(run.status, 200, JSON.stringify(run.body));
  assert.equal(run.body.ok, true);
  assert.equal(run.body.status, 'succeeded');
  assert.ok(run.body.conversationId);
  assert.ok(run.body.runId);
  assert.match(String(run.body.output), /收到：自动化测试/);

  const conversation = await api(`/api/conversations/${run.body.conversationId}`);
  assert.equal(conversation.status, 200);
  assert.match(conversation.body.conversation.title, /^每日状态总结 · /);
  assert.equal(conversation.body.conversation.permissionMode, 'readonly');
  assert.equal(conversation.body.conversation.memoryMode, 'off');
  assert.ok(conversation.body.messages.some((m: any) => m.role === 'user' && m.content === '自动化测试：请汇报当前状态'));

  const afterRun = await api('/api/automations');
  const updated = afterRun.body.items.find((item: any) => item.id === automationId);
  assert.equal(updated.runCount, 1);
  assert.equal(updated.lastStatus, 'succeeded');
  assert.equal(updated.lastRunId, run.body.runId);

  const runs = await api(`/api/automations/${automationId}/runs`);
  assert.equal(runs.body.items.length, 1);
  assert.equal(runs.body.items[0].trigger, 'manual');
  assert.equal(runs.body.items[0].conversationId, run.body.conversationId);

  // 定时任务：创建 interval 任务 → 直接到期 → runDueAutomations 触发一次并推进 nextRunAt
  const scheduled = await api('/api/automations', {
    method: 'POST',
    body: JSON.stringify({
      name: '定时巡检',
      prompt: '定时任务测试：汇报状态',
      agentId,
      scheduleKind: 'interval',
      intervalMinutes: 30,
    }),
  });
  assert.equal(scheduled.status, 201);
  const scheduledId = scheduled.body.id;
  assert.ok(scheduled.body.nextRunAt, 'interval 任务应计算 nextRunAt');
  assert.ok(new Date(scheduled.body.nextRunAt).getTime() > Date.now());

  const { getDb } = await import('../db.js');
  const { runDueAutomations, computeNextRun } = await import('../services/automation/service.js');
  getDb().prepare('UPDATE automations SET next_run_at = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', scheduledId);
  const executed = await runDueAutomations(getDb());
  assert.ok(executed.includes(scheduledId), '到期任务应被执行');
  const afterScheduled = (await api('/api/automations')).body.items.find((item: any) => item.id === scheduledId);
  assert.equal(afterScheduled.runCount, 1);
  assert.equal(afterScheduled.lastStatus, 'succeeded');
  assert.ok(new Date(afterScheduled.nextRunAt).getTime() > Date.now(), '执行后应推进 nextRunAt');
  const scheduledRuns = await api(`/api/automations/${scheduledId}/runs`);
  assert.equal(scheduledRuns.body.items[0].trigger, 'schedule');

  // 每日调度时间计算：今天未到点 → 今天；已过点 → 明天
  const morning = computeNextRun('daily', null, '09:30', new Date(2026, 0, 5, 8, 0, 0));
  assert.equal(new Date(morning!).getDate(), 5);
  const evening = computeNextRun('daily', null, '09:30', new Date(2026, 0, 5, 10, 0, 0));
  assert.equal(new Date(evening!).getDate(), 6);

  await api(`/api/automations/${automationId}`, { method: 'DELETE' });
  await api(`/api/automations/${scheduledId}`, { method: 'DELETE' });
});

/* ------------------------------ 评测 / 回放 ------------------------------ */

test('评测：套件 / 用例 / 断言执行 / 报告导出 / 回放历史 run', async () => {
  const suite = await api('/api/eval-suites', {
    method: 'POST',
    body: JSON.stringify({ name: '冒烟评测', description: 'Phase4 端到端评测' }),
  });
  assert.equal(suite.status, 201);
  const suiteId = suite.body.id;

  const case1 = await api(`/api/eval-suites/${suiteId}/cases`, {
    method: 'POST',
    body: JSON.stringify({
      name: '计算题',
      input: '请计算 128 * 42',
      agentId,
      assertions: [
        { type: 'contains', value: '5376' },
        { type: 'tool_used', value: 'calculator' },
        { type: 'regex', value: '计算结果是\\s*\\d+' },
      ],
    }),
  });
  assert.equal(case1.status, 201);
  const case2 = await api(`/api/eval-suites/${suiteId}/cases`, {
    method: 'POST',
    body: JSON.stringify({
      name: '预期失败用例',
      input: '随便聊聊',
      agentId,
      assertions: [{ type: 'contains', value: '绝对不存在的文本' }],
    }),
  });
  assert.equal(case2.status, 201);
  const case3 = await api(`/api/eval-suites/${suiteId}/cases`, {
    method: 'POST',
    body: JSON.stringify({
      name: '不调用工具',
      input: '讲个笑话',
      agentId,
      assertions: [
        { type: 'tool_not_used', value: 'calculator' },
        { type: 'not_contains', value: '5376' },
        { type: 'regex', value: '^收到' },
      ],
    }),
  });
  assert.equal(case3.status, 201);

  const run = await api(`/api/eval-suites/${suiteId}/run`, { method: 'POST' });
  assert.equal(run.status, 200, JSON.stringify(run.body));
  assert.equal(run.body.status, 'completed');
  assert.equal(run.body.total, 3);
  assert.equal(run.body.passed, 2);
  assert.match(run.body.summary, /2\/3/);

  const results: any[] = run.body.results;
  const result1 = results.find((item) => item.name === '计算题');
  assert.equal(result1.passed, true);
  assert.equal(result1.status, 'succeeded');
  assert.ok(result1.checks.every((check: any) => check.passed));
  assert.deepEqual(result1.tools, ['calculator']);
  assert.ok(result1.runId && result1.conversationId);

  const result2 = results.find((item) => item.name === '预期失败用例');
  assert.equal(result2.passed, false);
  assert.equal(result2.checks[0].passed, false);

  const result3 = results.find((item) => item.name === '不调用工具');
  assert.equal(result3.passed, true);
  assert.equal(result3.tools.length, 0);

  // 运行历史 / 详情 / 报告
  const runs = await api(`/api/eval-runs?suiteId=${suiteId}`);
  assert.equal(runs.body.items[0].id, run.body.id);
  const detail = await api(`/api/eval-runs/${run.body.id}`);
  assert.equal(detail.body.results.length, 3);

  const reportRes = await fetch(`${baseUrl}/api/eval-runs/${run.body.id}/report?format=markdown`);
  assert.equal(reportRes.status, 200);
  const report = await reportRes.text();
  assert.match(report, /# 评测报告 · 冒烟评测/);
  assert.match(report, /2 \/ 3/);
  assert.match(report, /计算题/);
  assert.match(report, /预期失败用例/);

  const jsonReport = await api(`/api/eval-runs/${run.body.id}/report?format=json`);
  assert.equal(jsonReport.body.run.id, run.body.id);
  assert.equal(jsonReport.body.suite.name, '冒烟评测');

  // 回放：用相同输入重新运行，输出与工具调用一致
  const replay = await api(`/api/runs/${result1.runId}/replay`, { method: 'POST', body: JSON.stringify({}) });
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.equal(replay.body.replay.status, 'succeeded');
  assert.ok(replay.body.replay.conversationId);
  assert.notEqual(replay.body.replay.conversationId, result1.conversationId);
  assert.equal(replay.body.sameOutput, true);
  assert.equal(replay.body.sameTools, true);
  assert.deepEqual(replay.body.replay.tools, ['calculator']);
  assert.match(replay.body.replay.output, /5376/);
  assert.ok(replay.body.original.runId === result1.runId);

  const replayConversation = await api(`/api/conversations/${replay.body.replay.conversationId}`);
  assert.equal(replayConversation.body.messages.length, 4, '回放会话应包含 user / assistant / tool / assistant 四条消息');

  await api(`/api/eval-cases/${case2.body.id}`, { method: 'DELETE' });
  const casesAfter = await api(`/api/eval-suites/${suiteId}/cases`);
  assert.equal(casesAfter.body.items.length, 2);
});

/* ------------------------------ 会话命令支持 ------------------------------ */

test('会话命令支撑：/agent 切换助手、/clear 清空历史', async () => {
  const conversationId = await newConversation({ workspaceId });
  await collectRun(conversationId, '清空历史前的测试消息');

  // 新建另一个助手用于切换
  const secondAgent = await api('/api/agents', {
    method: 'POST',
    body: JSON.stringify({ name: 'Phase4 第二助手', systemPrompt: '你是第二个助手。', modelId, toolNames: ['calculator'] }),
  });
  assert.equal(secondAgent.status, 201);
  const switched = await api(`/api/conversations/${conversationId}`, {
    method: 'PATCH',
    body: JSON.stringify({ agentId: secondAgent.body.id }),
  });
  assert.equal(switched.status, 200);
  assert.equal(switched.body.agentId, secondAgent.body.id);

  const invalidSwitch = await api(`/api/conversations/${conversationId}`, {
    method: 'PATCH',
    body: JSON.stringify({ agentId: 'agent_not_exists' }),
  });
  assert.equal(invalidSwitch.status, 400);

  const cleared = await api(`/api/conversations/${conversationId}/clear`, { method: 'POST' });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.ok, true);
  const detail = await api(`/api/conversations/${conversationId}`);
  assert.equal(detail.body.messages.length, 0);
  assert.equal(detail.body.runs.length, 0);
  assert.equal(detail.body.conversation.summary, null);
  assert.equal(detail.body.conversation.summaryUntilSeq, 0);
});

/* ------------------------------ 插件（A10） ------------------------------ */

test('插件：内置精选目录安装、导出用户插件包、导入插件包', async () => {
  const catalog = await api('/api/plugins');
  assert.equal(catalog.status, 200);
  assert.ok(catalog.body.catalog.length >= 4, '应提供内置精选插件');
  const codeReview = catalog.body.catalog.find((item: any) => item.id === 'code-review-kit');
  assert.ok(codeReview);
  assert.deepEqual(codeReview.skills, ['code-review']);
  assert.deepEqual(codeReview.commands, ['review']);

  const installed = await api('/api/plugins/catalog/code-review-kit/install', { method: 'POST' });
  assert.equal(installed.status, 200, JSON.stringify(installed.body));
  assert.deepEqual(installed.body.installed.skills, ['code-review']);
  assert.deepEqual(installed.body.installed.commands, ['review']);

  const skills = await api('/api/skills');
  assert.ok(skills.body.items.some((item: any) => item.id === 'user:code-review' && item.enabled));
  const commands = await api('/api/commands');
  assert.ok(commands.body.items.some((item: any) => item.name === 'review' && item.scope === 'user'));

  const unknown = await api('/api/plugins/catalog/not-a-plugin/install', { method: 'POST' });
  assert.equal(unknown.status, 400);

  // 导出：包含刚安装的 code-review 技能与 review 命令
  const exported = await api('/api/plugins/export');
  assert.equal(exported.status, 200);
  const bundle = typeof exported.body === 'string' ? JSON.parse(exported.body) : exported.body;
  assert.equal(bundle.format, 'aster-plugin');
  assert.ok(bundle.skills.some((item: any) => item.name === 'code-review' && item.content.includes('代码审查技能')));
  assert.ok(bundle.commands.some((item: any) => item.name === 'review'));

  // 导入插件包：写入用户级技能与命令
  const importedBundle = {
    format: 'aster-plugin',
    formatVersion: 1,
    name: '社区插件示例',
    skills: [
      {
        name: 'release-check',
        description: '发布前检查',
        content: '# 发布前检查\n逐项确认版本号、CHANGELOG、测试与构建产物。',
      },
    ],
    commands: [
      {
        name: 'ship',
        description: '发布检查清单',
        argumentHint: '<版本号>',
        template: '请用 release-check 技能检查发布准备：$ARGUMENTS',
      },
    ],
  };
  const imported = await api('/api/plugins/import', {
    method: 'POST',
    body: JSON.stringify({ bundle: importedBundle }),
  });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  assert.deepEqual(imported.body.installed.skills, ['release-check']);
  assert.deepEqual(imported.body.installed.commands, ['ship']);
  const skillsAfter = await api('/api/skills');
  assert.ok(skillsAfter.body.items.some((item: any) => item.id === 'user:release-check'));
  const commandsAfter = await api('/api/commands');
  assert.ok(commandsAfter.body.items.some((item: any) => item.name === 'ship' && item.scope === 'user'));

  // 兼容旧版 glass-harness-plugin 格式导入
  const legacyImported = await api('/api/plugins/import', {
    method: 'POST',
    body: JSON.stringify({
      bundle: {
        format: 'glass-harness-plugin',
        formatVersion: 1,
        name: '旧版插件包',
        skills: [{ name: 'legacy-skill', description: '旧格式', content: '# 旧格式\n仍可导入。' }],
      },
    }),
  });
  assert.equal(legacyImported.status, 200, JSON.stringify(legacyImported.body));
  assert.deepEqual(legacyImported.body.installed.skills, ['legacy-skill']);

  // 非法插件包整体拒绝，不写入任何文件
  const badFormat = await api('/api/plugins/import', {
    method: 'POST',
    body: JSON.stringify({ bundle: { format: 'nope', skills: [] } }),
  });
  assert.equal(badFormat.status, 400);
  const badName = await api('/api/plugins/import', {
    method: 'POST',
    body: JSON.stringify({
      bundle: {
        format: 'aster-plugin',
        formatVersion: 1,
        skills: [{ name: '../evil', content: 'x' }],
      },
    }),
  });
  assert.equal(badName.status, 400);
  assert.ok(!existsSync(join(dataDir, 'skills', 'evil')));
});
