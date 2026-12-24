import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { FakeModelServer, type Intent } from './helpers/fake-model-server.js';
import { applyUnifiedPatch, computeLineDiff, resolveWorkspacePath } from '../runtime/workspace.js';
import { htmlToText, parseDuckDuckGoHtml, validateFetchUrl } from '../runtime/tools/web-tools.js';
import { mapComputerPoint, resolveKeySpec } from '../runtime/tools/computer-tools.js';

let evaluateToolPolicy!: (typeof import('../runtime/tools/index.js'))['evaluateToolPolicy'];
let executeTool!: (typeof import('../runtime/tools/index.js'))['executeTool'];

const dataDir = mkdtempSync(join(tmpdir(), 'harness-p2-'));
process.env.ASTER_DATA_DIR = dataDir;
process.env.GATEWAY_PORT = '0';
process.env.MEMORY_EXTRACTION = 'off';
process.env.LOG_LEVEL = 'error';

let baseUrl = '';
let server: Server | null = null;
let fake: FakeModelServer;
const wsRoot = mkdtempSync(join(tmpdir(), 'harness-ws-'));
const outsideRoot = mkdtempSync(join(tmpdir(), 'harness-outside-'));

function planner(body: any): Intent {
  const messages: any[] = body.messages ?? [];
  const system = messages
    .filter((message: any) => message.role === 'system')
    .map((message: any) => String(message.content))
    .join('\n');
  if (system.includes('对话压缩器')) return { kind: 'json', content: '摘要：测试压缩' };
  if (system.includes('记忆整理器')) return { kind: 'json', content: '[]' };

  const lastUser = [...messages]
    .reverse()
    .find((message: any) => message.role === 'user' && typeof message.content === 'string');
  const input = String(lastUser?.content ?? '');
  const toolMessages = messages.filter((message: any) => message.role === 'tool');
  const names = toolMessages.map((message: any) => message.name);

  if (input.includes('修复 app.txt')) {
    const denied = [...toolMessages].reverse().find((message: any) => String(message.content).includes('用户拒绝了'));
    if (denied) return { kind: 'reply', text: '好的，已取消修改。' };
    if (!names.includes('read_file')) {
      return {
        kind: 'tool',
        calls: [{ id: 'c_read', name: 'read_file', arguments: JSON.stringify({ path: 'app.txt' }) }],
      };
    }
    if (!names.includes('edit_file')) {
      return {
        kind: 'tool',
        calls: [
          {
            id: 'c_edit',
            name: 'edit_file',
            arguments: JSON.stringify({ path: 'app.txt', old_text: 'this is a bug', new_text: 'this is fixed' }),
          },
        ],
      };
    }
    if (!names.includes('run_command')) {
      return {
        kind: 'tool',
        calls: [{ id: 'c_run', name: 'run_command', arguments: JSON.stringify({ command: 'cat app.txt' }) }],
      };
    }
    return { kind: 'reply', text: '完成：已修复并验证。' };
  }

  if (input.includes('写一个新文件')) {
    if (names.includes('write_file')) return { kind: 'reply', text: '写入未执行。' };
    return {
      kind: 'tool',
      calls: [{ id: 'c_write', name: 'write_file', arguments: JSON.stringify({ path: 'new-file.txt', content: 'hello' }) }],
    };
  }

  if (input.includes('待办')) {
    if (names.includes('todo_write')) return { kind: 'reply', text: '待办已更新。' };
    return {
      kind: 'tool',
      calls: [
        {
          id: 'c_todo',
          name: 'todo_write',
          arguments: JSON.stringify({
            todos: [
              { content: '修 bug', status: 'in_progress' },
              { content: '跑测试', status: 'pending' },
            ],
          }),
        },
      ],
    };
  }

  if (input.includes('问我')) {
    if (names.includes('ask_user_question')) return { kind: 'reply', text: '收到回答。' };
    return {
      kind: 'tool',
      calls: [
        {
          id: 'c_question',
          name: 'ask_user_question',
          arguments: JSON.stringify({ question: '你选哪一个？', options: ['A', 'B'] }),
        },
      ],
    };
  }

  const lastInputIndex = messages
    .map((message: any) => message.role === 'user' && typeof message.content === 'string')
    .lastIndexOf(true);
  const turnMessages = lastInputIndex >= 0 ? messages.slice(lastInputIndex + 1) : messages;
  const turnToolMessages = turnMessages.filter((message: any) => message.role === 'tool');
  const turnToolNames = turnToolMessages.map((message: any) => message.name);

  if (input.includes('电脑操控审批')) {
    if (turnToolNames.includes('computer')) return { kind: 'reply', text: '电脑操作已处理。' };
    return {
      kind: 'tool',
      calls: [{ id: 'c_computer', name: 'computer', arguments: JSON.stringify({ action: 'state' }) }],
    };
  }

  if (input.includes('电脑截图闭环')) {
    if (turnToolNames.includes('computer')) {
      const hasImage = turnMessages.some(
        (message: any) =>
          Array.isArray(message.content) && message.content.some((part: any) => part?.type === 'image_url'),
      );
      return { kind: 'reply', text: hasImage ? '已看到截图' : '未收到截图' };
    }
    return {
      kind: 'tool',
      calls: [{ id: 'c_computer_shot', name: 'computer', arguments: JSON.stringify({ action: 'screenshot' }) }],
    };
  }

  if (input.includes('编码闭环任务')) {
    if (!turnToolNames.includes('inspect_project')) {
      return { kind: 'tool', calls: [{ id: 'c_inspect', name: 'inspect_project', arguments: '{}' }] };
    }
    if (!turnToolNames.includes('write_file')) {
      return {
        kind: 'tool',
        calls: [
          {
            id: 'c_code_write',
            name: 'write_file',
            arguments: JSON.stringify({
              path: 'calc.js',
              content: 'export function add(a, b) {\n  return a + b;\n}\n',
            }),
          },
        ],
      };
    }
    if (!turnToolNames.includes('run_command')) {
      return {
        kind: 'tool',
        calls: [
          {
            id: 'c_code_run',
            name: 'run_command',
            arguments: JSON.stringify({ command: 'node check.mjs' }),
          },
        ],
      };
    }
    if (!turnToolNames.includes('git_diff')) {
      return { kind: 'tool', calls: [{ id: 'c_code_diff', name: 'git_diff', arguments: '{}' }] };
    }
    return { kind: 'reply', text: '编码闭环完成：已实现、验证并检查 diff。' };
  }

  return { kind: 'reply', text: `收到：${input.slice(0, 20)}` };
}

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

/** 发送消息并按需自动处理审批 / 提问，返回全部 SSE 事件与 runId */
async function collectRun(
  conversationId: string,
  input: string,
  options: { decide?: (event: any) => string | null; answer?: (event: any) => string } = {},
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
      if (event.type === 'question') {
        const answer = options.answer ? options.answer(event) : 'A';
        const res = await fetch(`${baseUrl}/api/runs/${runId}/questions/${event.questionId}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ answer }),
        });
        assert.equal(res.status, 200, '回答问题应成功');
      }
    }
  }
  return { events, runId };
}

let modelId = '';
let agentId = '';
let workspaceId = '';

before(async () => {
  const tools = await import('../runtime/tools/index.js');
  evaluateToolPolicy = tools.evaluateToolPolicy;
  executeTool = tools.executeTool;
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

  writeFileSync(join(wsRoot, 'app.txt'), 'header\nthis is a bug\nfooter\n', 'utf8');
  writeFileSync(
    join(wsRoot, 'package.json'),
    JSON.stringify({ name: 'phase2-code-workspace', scripts: { check: 'node check.mjs' }, devDependencies: { typescript: '^5.0.0' } }, null, 2),
    'utf8',
  );
  writeFileSync(
    join(wsRoot, 'calc.js'),
    'export function subtract(a, b) {\n  return a - b;\n}\n',
    'utf8',
  );
  writeFileSync(
    join(wsRoot, 'check.mjs'),
    "import { add } from './calc.js';\nif (add(2, 3) !== 5) process.exit(1);\nconsole.log('add ok');\n",
    'utf8',
  );
  writeFileSync(join(outsideRoot, 'secret.txt'), 'outside secret', 'utf8');
  symlinkSync(outsideRoot, join(wsRoot, 'link-out'));
  execFileSync('git', ['init', '-q'], { cwd: wsRoot });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: wsRoot });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: wsRoot });
  execFileSync('git', ['add', 'app.txt', 'package.json', 'calc.js', 'check.mjs'], { cwd: wsRoot });
  execFileSync('git', ['commit', '-q', '-m', 'fixture'], { cwd: wsRoot });

  const ws = await api('/api/workspaces', { method: 'POST', body: JSON.stringify({ path: wsRoot }) });
  assert.equal(ws.status, 201);
  workspaceId = ws.body.id;

  const model = await api('/api/models', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Fake Workspace Model',
      providerType: 'openai_compatible',
      modelName: 'fake-chat',
      baseUrl: fake.baseUrl,
      contextWindow: 16384,
      maxOutputTokens: 1024,
    }),
  });
  assert.equal(model.status, 201);
  modelId = model.body.id;

  const agent = await api('/api/agents', {
    method: 'POST',
    body: JSON.stringify({
      name: '工作区助手',
      systemPrompt: '你是一个会在工作区里干活的助手。',
      modelId,
      maxSteps: 10,
      toolNames: [
        'read_file',
        'write_file',
        'edit_file',
        'apply_patch',
        'list_dir',
        'glob',
        'grep',
        'run_command',
        'inspect_project',
        'git_status',
        'git_diff',
        'computer',
        'todo_write',
        'ask_user_question',
      ],
    }),
  });
  assert.equal(agent.status, 201);
  agentId = agent.body.id;
});

after(async () => {
  await new Promise<void>((resolve) => server?.close(() => resolve()) ?? resolve());
  await fake.stop();
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(wsRoot, { recursive: true, force: true });
  rmSync(outsideRoot, { recursive: true, force: true });
});

/* ------------------------------ 单元测试 ------------------------------ */

test('工作区：路径越界、符号链接、策略评估、diff 与 patch', () => {
  assert.equal(resolveWorkspacePath(wsRoot, 'app.txt').inside, true);
  assert.equal(resolveWorkspacePath(wsRoot, '../x.txt').inside, false);
  assert.equal(resolveWorkspacePath(wsRoot, 'link-out/secret.txt').inside, false);
  assert.equal(resolveWorkspacePath(wsRoot, join(outsideRoot, 'secret.txt')).inside, false);

  const readOnly = evaluateToolPolicy('read_file', { path: 'app.txt' }, { mode: 'readonly', workspaceRoot: wsRoot });
  assert.equal(readOnly.action, 'allow');
  const readonlyWrite = evaluateToolPolicy('write_file', { path: 'x.txt', content: 'x' }, { mode: 'readonly', workspaceRoot: wsRoot });
  assert.equal(readonlyWrite.action, 'deny');
  const askWrite = evaluateToolPolicy('write_file', { path: 'x.txt', content: 'x' }, { mode: 'ask', workspaceRoot: wsRoot });
  assert.equal(askWrite.action, 'ask');
  const autoWrite = evaluateToolPolicy('write_file', { path: 'x.txt', content: 'x' }, { mode: 'auto', workspaceRoot: wsRoot });
  assert.equal(autoWrite.action, 'allow');
  const outsideWrite = evaluateToolPolicy('write_file', { path: '../x.txt', content: 'x' }, { mode: 'auto', workspaceRoot: wsRoot });
  assert.equal(outsideWrite.action, 'ask');
  assert.equal(outsideWrite.risk, 'high');
  const dangerous = evaluateToolPolicy('run_command', { command: 'rm -rf node_modules' }, { mode: 'auto', workspaceRoot: wsRoot });
  assert.equal(dangerous.action, 'ask');
  assert.equal(dangerous.risk, 'high');
  const safeCommand = evaluateToolPolicy('run_command', { command: 'echo hello' }, { mode: 'auto', workspaceRoot: wsRoot });
  assert.equal(safeCommand.action, 'allow');
  const noWorkspace = evaluateToolPolicy('read_file', { path: 'a.txt' }, { mode: 'auto', workspaceRoot: null });
  assert.equal(noWorkspace.action, 'deny');

  const diff = computeLineDiff('a\nb\nc\n', 'a\nB\nc\n');
  assert.equal(diff.added, 1);
  assert.equal(diff.removed, 1);
  assert.match(diff.diff, /-b/);
  assert.match(diff.diff, /\+B/);

  const patch = '--- a/f.txt\n+++ b/f.txt\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n';
  const applied = applyUnifiedPatch(patch, () => 'a\nb\nc\n');
  assert.equal(applied.length, 1);
  assert.equal(applied[0].after, 'a\nB\nc\n');
});

test('工具：run_command 超时、取消与超大输出落盘', async () => {
  const timeout = await executeTool('run_command', JSON.stringify({ command: 'sleep 5', timeout_ms: 1000 }), {
    workspaceRoot: wsRoot,
    dataDir,
  });
  assert.equal(timeout.ok, true);
  assert.equal((timeout.result as any).timedOut, true);

  const controller = new AbortController();
  const pending = executeTool('run_command', JSON.stringify({ command: 'sleep 5' }), {
    workspaceRoot: wsRoot,
    dataDir,
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(), 150);
  const cancelled = await pending;
  assert.equal(cancelled.ok, false);
  assert.match(String(cancelled.error), /取消/);

  const big = await executeTool(
    'run_command',
    JSON.stringify({
      command: `${JSON.stringify(process.execPath)} -e "process.stdout.write('x'.repeat(70000))"`,
      timeout_ms: 20000,
    }),
    { workspaceRoot: wsRoot, dataDir },
  );
  assert.equal(big.ok, true);
  const bigResult = big.result as any;
  assert.equal(bigResult.truncated, true);
  assert.ok(bigResult.spillFile && existsSync(bigResult.spillFile), '超大输出应落盘');
});

/* ------------------------------ 集成测试 ------------------------------ */

test('工作区 E2E：读→改→跑→审批→diff→回滚', async () => {
  const conversation = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ agentId, workspaceId }),
  });
  assert.equal(conversation.status, 201);
  const conversationId = conversation.body.id;
  const mode = await api(`/api/conversations/${conversationId}`, {
    method: 'PATCH',
    body: JSON.stringify({ permissionMode: 'ask' }),
  });
  assert.equal(mode.status, 200);
  assert.equal(mode.body.permissionMode, 'ask');

  const { events, runId } = await collectRun(conversationId, '请修复 app.txt 里的 bug');
  const approvals = events.filter((event) => event.type === 'approval_request');
  assert.ok(approvals.some((event) => event.tool === 'edit_file'), '修改文件前应请求审批');
  assert.ok(approvals.some((event) => event.tool === 'run_command'), '执行命令前应请求审批');
  const done = events.find((event) => event.type === 'done');
  assert.equal(done?.status, 'succeeded');
  assert.match(String(done?.output), /完成/);

  assert.equal(readFileSync(join(wsRoot, 'app.txt'), 'utf8'), 'header\nthis is fixed\nfooter\n');

  const detail = await api(`/api/conversations/${conversationId}`);
  const run = detail.body.runs.find((item: any) => item.id === runId);
  assert.ok(run, '应能查到本次 run');
  const stepTypes = run.steps.map((step: any) => step.type);
  assert.ok(stepTypes.includes('approval'));
  assert.ok(stepTypes.includes('tool'));
  const editStep = run.steps.find((step: any) => step.type === 'tool' && step.name === 'edit_file');
  assert.equal(editStep.fileChanges[0].path, 'app.txt');
  assert.match(editStep.fileChanges[0].diff, /this is fixed/);

  const tree = await api(`/api/workspaces/${workspaceId}/tree`);
  assert.ok(tree.body.entries.some((entry: any) => entry.path === 'app.txt'));
  const file = await api(`/api/workspaces/${workspaceId}/file?path=app.txt`);
  assert.match(file.body.content, /this is fixed/);

  const exported = await api(`/api/runs/${runId}/export?format=markdown`);
  assert.equal(exported.status, 200);
  assert.match(String(exported.body), /审批/);
  assert.match(String(exported.body), /app\.txt/);

  const rollback = await api(`/api/runs/${runId}/rollback`, { method: 'POST' });
  assert.equal(rollback.status, 200);
  assert.deepEqual(rollback.body.restored, ['app.txt']);
  assert.equal(readFileSync(join(wsRoot, 'app.txt'), 'utf8'), 'header\nthis is a bug\nfooter\n');
  const rolledBackRun = await api(`/api/runs/${runId}`);
  const rolledBackEdit = rolledBackRun.body.steps.find(
    (step: any) => step.type === 'tool' && step.name === 'edit_file',
  );
  assert.equal(
    rolledBackEdit.fileChanges[0].resolution,
    'rolled_back',
    '回滚后变更记录应被持久化标记为已回滚',
  );
});

test('审批拒绝：不产生改动，模型继续', async () => {
  const conversation = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ agentId, workspaceId }),
  });
  const conversationId = conversation.body.id;

  const { events } = await collectRun(conversationId, '请修复 app.txt 里的 bug', {
    decide: (event) => (event.tool === 'edit_file' ? 'deny' : 'allow'),
  });
  const denied = events.find((event) => event.type === 'approval_result' && event.decision === 'deny');
  assert.ok(denied, '应记录拒绝');
  const done = events.find((event) => event.type === 'done');
  assert.equal(done?.status, 'succeeded');
  assert.match(String(done?.output), /取消修改/);
  assert.equal(readFileSync(join(wsRoot, 'app.txt'), 'utf8'), 'header\nthis is a bug\nfooter\n');
});

test('只读模式：写工具被拒绝，且不产生审批', async () => {
  const conversation = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ agentId, workspaceId }),
  });
  const conversationId = conversation.body.id;
  await api(`/api/conversations/${conversationId}`, {
    method: 'PATCH',
    body: JSON.stringify({ permissionMode: 'readonly' }),
  });

  const { events } = await collectRun(conversationId, '请写一个新文件');
  assert.equal(events.filter((event) => event.type === 'approval_request').length, 0);
  assert.equal(existsSync(join(wsRoot, 'new-file.txt')), false);
  const detail = await api(`/api/conversations/${conversationId}`);
  const lastRun = detail.body.runs[detail.body.runs.length - 1];
  const writeStep = lastRun.steps.find((step: any) => step.type === 'tool' && step.name === 'write_file');
  assert.equal(writeStep.status, 'failed');
});

test('todo_write 与 ask_user_question 交互', async () => {
  const conversation = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ agentId, workspaceId }),
  });
  const conversationId = conversation.body.id;

  const todoRun = await collectRun(conversationId, '帮我记一下待办');
  assert.ok(todoRun.events.some((event) => event.type === 'todo'));
  const todoEvent = todoRun.events.find((event) => event.type === 'todo');
  assert.equal(todoEvent.items[0].content, '修 bug');

  const questionRun = await collectRun(conversationId, '问我一个问题', { answer: () => 'A' });
  assert.ok(questionRun.events.some((event) => event.type === 'question'));
  const question = questionRun.events.find((event) => event.type === 'question');
  assert.equal(question.question, '你选哪一个？');
  assert.equal(question.options[1], 'B');

  const detail = await api(`/api/conversations/${conversationId}`);
  const run = detail.body.runs.find((item: any) => item.id === questionRun.runId);
  const answerStep = run.steps.find((step: any) => step.type === 'question_answer');
  assert.equal(answerStep.answer, 'A');
});


test('web 工具：URL 校验 / HTML 转文本 / DuckDuckGo 解析 / read_image', async () => {
  assert.throws(() => validateFetchUrl('http://127.0.0.1:4000/api/health'));
  assert.throws(() => validateFetchUrl('http://192.168.1.10/secret'));
  assert.throws(() => validateFetchUrl('file:///etc/passwd'));
  assert.equal(validateFetchUrl('https://example.com/docs').hostname, 'example.com');

  const parsed = htmlToText(
    '<html><head><title>Hello &amp; Docs</title><script>evil()</script></head><body><h1>标题</h1><p>Hello <b>world</b></p></body></html>',
  );
  assert.equal(parsed.title, 'Hello & Docs');
  assert.match(parsed.text, /标题/);
  assert.match(parsed.text, /Hello/);
  assert.ok(!parsed.text.includes('evil()'));

  const ddg = parseDuckDuckGoHtml(
    '<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa">Result <b>A</b></a><a class="result__snippet">Snippet A</a>',
  );
  assert.equal(ddg.length, 1);
  assert.equal(ddg[0].url, 'https://example.com/a');
  assert.equal(ddg[0].title, 'Result A');

  // 1x1 PNG
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=',
    'base64',
  );
  writeFileSync(join(wsRoot, 'pixel.png'), png);
  const image = await executeTool('read_image', JSON.stringify({ path: 'pixel.png' }), { workspaceRoot: wsRoot });
  assert.equal(image.ok, true);
  const imageResult = image.result as any;
  assert.equal(imageResult.mime, 'image/png');
  assert.equal(imageResult.width, 1);
  assert.equal(imageResult.height, 1);
  assert.ok(String(imageResult.dataUrl).startsWith('data:image/png;base64,'));
});

test('run_command 沙箱：macOS sandbox-exec 阻止写工作区外路径', async () => {
  if (process.platform !== 'darwin' || !existsSync('/usr/bin/sandbox-exec')) return;
  const target = join(homedir(), '__harness_sandbox_escape_test__');
  if (existsSync(target)) rmSync(target, { force: true });
  const outcome = await executeTool(
    'run_command',
    JSON.stringify({ command: `echo escaped > ${JSON.stringify(target)}` }),
    { workspaceRoot: wsRoot, dataDir },
  );
  assert.equal(outcome.ok, true);
  const result = outcome.result as any;
  assert.equal(result.sandbox, 'macos');
  assert.notEqual(result.exitCode, 0, '写工作区外应失败');
  assert.equal(existsSync(target), false);

  const inside = await executeTool(
    'run_command',
    JSON.stringify({ command: 'echo ok > sandbox-inside.txt && cat sandbox-inside.txt' }),
    { workspaceRoot: wsRoot, dataDir },
  );
  assert.equal((inside.result as any).exitCode, 0);
  assert.match((inside.result as any).stdout, /ok/);
});

test('worktree：为 git 仓库创建工作树并登记为工作区', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'harness-git-'));
  try {
    writeFileSync(join(repo, 'README.md'), 'hello worktree\n', 'utf8');
    execFileSync('git', ['init', '-q'], { cwd: repo });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo });
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-qm', 'init'], { cwd: repo });

    const created = await api('/api/workspaces', { method: 'POST', body: JSON.stringify({ path: repo }) });
    assert.equal(created.status, 201);
    const worktree = await api(`/api/workspaces/${created.body.id}/worktree`, {
      method: 'POST',
      body: JSON.stringify({ branch: 'test-worktree-branch' }),
    });
    assert.equal(worktree.status, 201);
    assert.ok(existsSync(worktree.body.path));
    assert.ok(existsSync(join(worktree.body.path, 'README.md')));
    const branch = execFileSync('git', ['-C', worktree.body.path, 'rev-parse', '--abbrev-ref', 'HEAD'], {
      encoding: 'utf8',
    }).trim();
    assert.equal(branch, 'test-worktree-branch');
    await api(`/api/workspaces/${worktree.body.id}`, { method: 'DELETE' });
    await api(`/api/workspaces/${created.body.id}`, { method: 'DELETE' });
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('内置编码工程师、Coding 工具与 Computer Use 权限策略', async () => {
  const agentList = await api('/api/agents');
  assert.equal(agentList.status, 200);
  const agents = agentList.body.items as any[];
  const defaultAgent = agents.find((item) => item.id === 'agent_glass_assistant');
  assert.ok(defaultAgent, '默认助手应存在');
  for (const name of ['inspect_project', 'git_status', 'git_diff', 'computer']) {
    assert.ok(defaultAgent.toolNames.includes(name), `默认助手应包含 ${name}`);
  }
  const codingAgent = agents.find((item) => item.id === 'agent_code_engineer');
  assert.ok(codingAgent, '内置编码工程师应存在');
  assert.equal(codingAgent.name, '编码工程师');
  assert.equal(codingAgent.maxSteps, 24);
  for (const name of ['inspect_project', 'read_file', 'write_file', 'apply_patch', 'run_command', 'git_status', 'git_diff']) {
    assert.ok(codingAgent.toolNames.includes(name), `编码工程师应包含 ${name}`);
  }

  const tools = await api('/api/tools');
  const names = tools.body.items.map((item: any) => item.name);
  for (const name of ['computer', 'inspect_project', 'git_status', 'git_diff']) {
    assert.ok(names.includes(name), `工具列表应包含 ${name}`);
  }

  const status = await api('/api/computer/status');
  assert.equal(status.status, 200);
  assert.equal(status.body.platform, process.platform);
  assert.equal(status.body.supported, process.platform === 'darwin');

  const readonly = evaluateToolPolicy('computer', { action: 'state' }, { mode: 'readonly', workspaceRoot: null });
  assert.equal(readonly.action, 'deny');
  assert.equal(readonly.risk, 'high');
  const ask = evaluateToolPolicy('computer', { action: 'click', x: 10, y: 20 }, { mode: 'ask', workspaceRoot: null });
  assert.equal(ask.action, 'ask');
  assert.equal(ask.risk, 'high');
  assert.match(ask.reason ?? '', /不能永久放行/);
  const auto = evaluateToolPolicy('computer', { action: 'screenshot' }, { mode: 'auto', workspaceRoot: null });
  assert.equal(auto.action, 'allow');

  const readOnlyGit = evaluateToolPolicy('git_status', {}, { mode: 'readonly', workspaceRoot: wsRoot });
  assert.equal(readOnlyGit.action, 'allow');
});

test('Computer Use：坐标映射、按键解析与 macOS 状态 / 截图 smoke', async (t) => {
  const screen = {
    originX: 0,
    originY: 0,
    width: 1512,
    height: 982,
    scale: 2,
    pixelWidth: 3024,
    pixelHeight: 1964,
  };
  const screenshotPoint = mapComputerPoint({ x: 200, y: 100, coordinateSpace: 'screenshot', screen });
  assert.deepEqual({ x: screenshotPoint.x, y: screenshotPoint.y }, { x: 100, y: 50 });
  const logicalPoint = mapComputerPoint({ x: 100, y: 50, coordinateSpace: 'screen', screen });
  assert.equal(logicalPoint.x, 100);
  assert.equal(logicalPoint.y, 50);
  assert.throws(() => mapComputerPoint({ x: 5000, y: 10, coordinateSpace: 'screenshot', screen }), /超出主屏幕/);
  assert.deepEqual(resolveKeySpec('A'), { code: 0, needsShift: true });
  assert.deepEqual(resolveKeySpec('Enter'), { code: 36, needsShift: false });
  assert.deepEqual(resolveKeySpec('?'), { code: 44, needsShift: true });

  if (process.platform !== 'darwin') {
    const unsupported = await executeTool('computer', JSON.stringify({ action: 'state' }), { dataDir });
    assert.equal(unsupported.ok, false);
    assert.match(unsupported.error ?? '', /仅支持 macOS/);
    t.skip('macOS-only smoke');
    return;
  }

  const state = await executeTool('computer', JSON.stringify({ action: 'state' }), { dataDir });
  assert.equal(state.ok, true);
  const stateResult = state.result as any;
  assert.equal(stateResult.platform, 'darwin');
  assert.ok(stateResult.screen.width > 0);
  assert.ok(stateResult.screen.height > 0);

  const apps = await executeTool('computer', JSON.stringify({ action: 'list_apps', scope: 'running' }), { dataDir });
  assert.equal(apps.ok, true);
  assert.ok(Array.isArray((apps.result as any).running));

  const invalidClick = await executeTool(
    'computer',
    JSON.stringify({ action: 'click', x: -1, y: -1 }),
    { dataDir },
  );
  assert.equal(invalidClick.ok, false);
  assert.match(invalidClick.error ?? '', /辅助功能|超出主屏幕/);

  const shot = await executeTool('computer', JSON.stringify({ action: 'screenshot' }), { dataDir });
  if (!shot.ok) {
    assert.match(shot.error ?? '',/屏幕录制|截图|权限/);
    t.diagnostic(`当前环境未授权屏幕录制：${shot.error}`);
    return;
  }
  const shotResult = shot.result as any;
  assert.ok(shotResult.width > 0);
  assert.ok(shotResult.height > 0);
  assert.ok(String(shotResult.dataUrl).startsWith('data:image/png;base64,'));
  assert.match(String(shotResult.previewPath), /^\/computer\/screenshots\/shot-[\w-]+\.png$/);
  assert.equal(existsSync(join(dataDir, 'computer-screenshots', shotResult.file)), true);
});

test('Computer Use 审批：高风险管理不可被会话规则绕过，拒绝后不执行', async () => {
  const created = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ agentId }),
  });
  assert.equal(created.status, 201);
  const conversationId = created.body.id as string;
  await api(`/api/conversations/${conversationId}`, {
    method: 'PATCH',
    body: JSON.stringify({ permissionMode: 'ask' }),
  });

  const first = await collectRun(conversationId, '执行电脑操控审批测试', {
    decide: (event) => (event.tool === 'computer' ? 'allow_session' : 'allow'),
  });
  const firstApproval = first.events.find((event) => event.type === 'approval_request');
  assert.ok(firstApproval);
  assert.equal(firstApproval.tool, 'computer');
  assert.equal(firstApproval.risk, 'high');
  assert.ok(first.events.some((event) => event.type === 'tool_result' && event.name === 'computer' && event.ok === true));

  const second = await collectRun(conversationId, '执行电脑操控审批测试', {
    decide: (event) => (event.tool === 'computer' ? 'deny' : 'allow'),
  });
  const secondApprovals = second.events.filter((event) => event.type === 'approval_request');
  assert.equal(secondApprovals.length, 1, '高风险 Computer Use 不应被已保存的会话规则自动放行');
  assert.equal(secondApprovals[0].tool, 'computer');
  const secondResult = second.events.find((event) => event.type === 'tool_result' && event.name === 'computer');
  assert.ok(secondResult);
  assert.equal(secondResult.ok, false);
  assert.match(String(secondResult.result), /用户拒绝/);
});

test('编码闭环 E2E：inspect_project → write_file → run_command → git_diff → rollback', async () => {
  const calcPath = join(wsRoot, 'calc.js');
  const original = readFileSync(calcPath, 'utf8');
  const created = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ agentId, workspaceId }),
  });
  assert.equal(created.status, 201);
  const conversationId = created.body.id as string;
  await api(`/api/conversations/${conversationId}`, {
    method: 'PATCH',
    body: JSON.stringify({ permissionMode: 'auto' }),
  });

  const { events, runId } = await collectRun(conversationId, '执行编码闭环任务');
  assert.equal(events.filter((event) => event.type === 'approval_request').length, 0, '自动模式不应弹审批');

  const toolNames = events
    .filter((event) => event.type === 'tool_call')
    .map((event) => event.name);
  assert.deepEqual(toolNames, ['inspect_project', 'write_file', 'run_command', 'git_diff']);

  const inspectResult = events.find((event) => event.type === 'tool_result' && event.name === 'inspect_project');
  assert.ok(inspectResult?.ok);
  assert.equal(inspectResult.result.scripts.check, 'node check.mjs');
  assert.ok(inspectResult.result.stack.includes('TypeScript'));

  const writeResult = events.find((event) => event.type === 'tool_result' && event.name === 'write_file');
  assert.ok(writeResult?.ok);
  assert.equal(writeResult.fileChanges?.[0]?.path, 'calc.js');
  assert.match(readFileSync(calcPath, 'utf8'), /export function add/);

  const runResult = events.find((event) => event.type === 'tool_result' && event.name === 'run_command');
  assert.ok(runResult?.ok);
  assert.equal(runResult.result.exitCode, 0);
  assert.match(runResult.result.stdout, /add ok/);

  const diffResult = events.find((event) => event.type === 'tool_result' && event.name === 'git_diff');
  assert.ok(diffResult?.ok);
  assert.match(diffResult.result.diff, /\+export function add/);

  const done = events.find((event) => event.type === 'done');
  assert.match(done?.output ?? '', /编码闭环完成/);

  const detail = await api(`/api/conversations/${conversationId}`);
  const run = detail.body.runs.find((item: any) => item.id === runId);
  const stepNames = run.steps.filter((step: any) => step.type === 'tool').map((step: any) => step.name);
  assert.deepEqual(stepNames, ['inspect_project', 'write_file', 'run_command', 'git_diff']);

  const accepted = await api(`/api/runs/${runId}/accept`, { method: 'POST' });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.accepted, 1);
  assert.match(readFileSync(calcPath, 'utf8'), /export function add/);
  const acceptedRun = await api(`/api/runs/${runId}`);
  const acceptedWrite = acceptedRun.body.steps.find(
    (step: any) => step.type === 'tool' && step.name === 'write_file',
  );
  assert.equal(
    acceptedWrite.fileChanges[0].resolution,
    'accepted',
    '接受后变更记录应被持久化标记为已接受',
  );

  const rollback = await api(`/api/runs/${runId}/rollback`, { method: 'POST' });
  assert.equal(rollback.status, 200);
  assert.deepEqual(rollback.body.restored, ['calc.js']);
  assert.equal(readFileSync(calcPath, 'utf8'), original);
});

test('Computer Use 视觉闭环：截图剥离 dataUrl 并作为多模态输入回传', async (t) => {
  if (process.platform !== 'darwin') {
    t.skip('macOS-only smoke');
    return;
  }
  const visionModel = await api('/api/models', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Vision Fake Model',
      providerType: 'openai_compatible',
      modelName: 'fake-chat',
      baseUrl: fake.baseUrl,
      contextWindow: 16384,
      maxOutputTokens: 1024,
      capabilities: ['tools', 'vision'],
    }),
  });
  assert.equal(visionModel.status, 201);
  const visionAgent = await api('/api/agents', {
    method: 'POST',
    body: JSON.stringify({
      name: '视觉电脑助手',
      modelId: visionModel.body.id,
      maxSteps: 6,
      toolNames: ['computer'],
    }),
  });
  assert.equal(visionAgent.status, 201);
  const created = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ agentId: visionAgent.body.id }),
  });
  assert.equal(created.status, 201);
  const conversationId = created.body.id as string;
  await api(`/api/conversations/${conversationId}`, {
    method: 'PATCH',
    body: JSON.stringify({ permissionMode: 'auto' }),
  });

  const { events } = await collectRun(conversationId, '执行电脑截图闭环');
  const shotResult = events.find((event) => event.type === 'tool_result' && event.name === 'computer');
  assert.ok(shotResult);
  if (!shotResult.ok) {
    assert.match(String(shotResult.result), /屏幕录制|截图|权限/);
    t.diagnostic(`当前环境未授权屏幕录制：${shotResult.result}`);
    return;
  }
  assert.equal(shotResult.result.dataUrl, undefined, 'SSE / trace 不应携带原始截图 dataUrl');
  assert.match(String(shotResult.result.previewPath), /^\/computer\/screenshots\//);
  const done = events.find((event) => event.type === 'done');
  assert.match(done?.output ?? '', /已看到截图/);
  const lastRequest = fake.requests.at(-1)?.body;
  assert.ok(
    lastRequest.messages.some(
      (message: any) =>
        Array.isArray(message.content) &&
        message.content.some((part: any) => part?.type === 'image_url' && String(part.image_url?.url).startsWith('data:image/png;base64,')),
    ),
    '视觉模型下一轮应收到截图 image_url',
  );
});
