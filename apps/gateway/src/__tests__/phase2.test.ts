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

let evaluateToolPolicy!: (typeof import('../runtime/tools/index.js'))['evaluateToolPolicy'];
let executeTool!: (typeof import('../runtime/tools/index.js'))['executeTool'];

const dataDir = mkdtempSync(join(tmpdir(), 'harness-p2-'));
process.env.HARNESS_DATA_DIR = dataDir;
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

  const lastUser = [...messages].reverse().find((message: any) => message.role === 'user');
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
  writeFileSync(join(outsideRoot, 'secret.txt'), 'outside secret', 'utf8');
  symlinkSync(outsideRoot, join(wsRoot, 'link-out'));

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
