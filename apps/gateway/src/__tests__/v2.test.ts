import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSshArgs, getSshCapability, quoteRemoteShell, sshTool } from '../runtime/tools/ssh-tool.js';
import { mapWindowsPoint, resolveWindowsKeySpec } from '../runtime/tools/computer-windows.js';
import { evaluateToolPolicy, executeTool } from '../runtime/tools/index.js';
import { shouldInjectEngineeringBaseline } from '../services/rules/service.js';

test('SSH 参数：安全默认值、端口、目标与 cwd 转义', () => {
  const args = buildSshArgs({
    host: 'deploy@example.com',
    port: 2222,
    command: 'uname -a',
    cwd: "/srv/app's dir",
    connectTimeoutMs: 5000,
  });
  assert.ok(args.includes('BatchMode=yes'));
  assert.ok(args.includes('StrictHostKeyChecking=accept-new'));
  assert.ok(args.includes('ConnectTimeout=5'));
  assert.ok(args.includes('2222'));
  assert.equal(args.at(-2), 'deploy@example.com');
  assert.match(args.at(-1) ?? '', /^cd -- '\/srv\/app'\\''s dir' && uname -a$/);
  assert.equal(quoteRemoteShell("a'b"), "'a'\\''b'");
});

test('SSH 参数：拒绝选项注入和非法端口', () => {
  assert.throws(() => buildSshArgs({ host: '-oProxyCommand=evil', command: 'id' }), /host 格式无效/);
  assert.throws(() => buildSshArgs({ host: 'example.com', user: '-root', command: 'id' }), /user 格式无效/);
  assert.ok(buildSshArgs({ host: '127.0.0.1', port: 99999, command: 'id' }).includes('65535'));
});

test('SSH 工具：通过可替换 ssh 二进制执行并返回 stdout', async (t) => {
  if (process.platform === 'win32') {
    t.skip('POSIX fake ssh smoke');
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), 'harness-ssh-'));
  const fakeSsh = join(dir, 'ssh');
  const argsFile = join(dir, 'args.txt');
  writeFileSync(
    fakeSsh,
    `#!/bin/sh\nprintf '%s\\n' "$@" > "$HARNESS_SSH_ARGS_FILE"\nprintf 'remote ok\\n'\nexit 0\n`,
    'utf8',
  );
  chmodSync(fakeSsh, 0o755);
  const oldBinary = process.env.HARNESS_SSH_BINARY;
  const oldArgsFile = process.env.HARNESS_SSH_ARGS_FILE;
  process.env.HARNESS_SSH_BINARY = fakeSsh;
  process.env.HARNESS_SSH_ARGS_FILE = argsFile;
  try {
    const outcome = await executeTool(
      'ssh_exec',
      JSON.stringify({ host: 'demo.example', user: 'alice', port: 2200, command: 'echo ok' }),
      { dataDir: dir },
    );
    assert.equal(outcome.ok, true);
    const result = outcome.result as Record<string, unknown>;
    assert.equal(result.exitCode, 0);
    assert.match(String(result.stdout), /remote ok/);
    const args = readFileSync(argsFile, 'utf8');
    assert.match(args, /BatchMode=yes/);
    assert.match(args, /alice@demo\.example/);
    assert.match(args, /echo ok/);
    const capability = getSshCapability();
    assert.equal(capability.available, true);
  } finally {
    if (oldBinary === undefined) delete process.env.HARNESS_SSH_BINARY;
    else process.env.HARNESS_SSH_BINARY = oldBinary;
    if (oldArgsFile === undefined) delete process.env.HARNESS_SSH_ARGS_FILE;
    else process.env.HARNESS_SSH_ARGS_FILE = oldArgsFile;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SSH 工具：认证失败给出可操作错误，不泄露密码', async (t) => {
  if (process.platform === 'win32') {
    t.skip('POSIX fake ssh smoke');
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), 'harness-ssh-fail-'));
  const fakeSsh = join(dir, 'ssh');
  writeFileSync(
    fakeSsh,
    `#!/bin/sh\nprintf 'alice@host: Permission denied (publickey).\\n' >&2\nexit 255\n`,
    'utf8',
  );
  chmodSync(fakeSsh, 0o755);
  const oldBinary = process.env.HARNESS_SSH_BINARY;
  process.env.HARNESS_SSH_BINARY = fakeSsh;
  try {
    const outcome = await executeTool(
      'ssh_exec',
      JSON.stringify({ host: 'host', user: 'alice', command: 'id' }),
      { dataDir: dir },
    );
    assert.equal(outcome.ok, false);
    assert.match(outcome.error ?? '', /SSH 认证失败/);
    assert.match(outcome.error ?? '', /不会.*密码|不支持.*密码|不要.*密码|非交互/);
  } finally {
    if (oldBinary === undefined) delete process.env.HARNESS_SSH_BINARY;
    else process.env.HARNESS_SSH_BINARY = oldBinary;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SSH 权限：只读拒绝，询问逐次确认，自动允许', () => {
  const args = { host: 'srv', command: 'systemctl status nginx' };
  assert.equal(evaluateToolPolicy('ssh_exec', args, { mode: 'readonly', workspaceRoot: null }).action, 'deny');
  const ask = evaluateToolPolicy('ssh_exec', args, { mode: 'ask', workspaceRoot: null });
  assert.equal(ask.action, 'ask');
  assert.equal(ask.risk, 'high');
  const auto = evaluateToolPolicy('ssh_exec', args, { mode: 'auto', workspaceRoot: null });
  assert.equal(auto.action, 'allow');
  assert.equal(auto.risk, 'high');
});

test('Windows Computer Use：按键映射与坐标映射', () => {
  assert.equal(resolveWindowsKeySpec('a').vk, 0x41);
  assert.equal(resolveWindowsKeySpec('Enter').vk, 0x0d);
  assert.equal(resolveWindowsKeySpec('F12').vk, 123);
  assert.deepEqual(resolveWindowsKeySpec('?'), { vk: 0xbf, needsShift: true });
  const point = mapWindowsPoint({
    x: 150,
    y: 90,
    coordinateSpace: 'screenshot',
    screen: { originX: 0, originY: 0, width: 1280, height: 720, scale: 1, pixelWidth: 1280, pixelHeight: 720 },
  });
  assert.deepEqual(point, { x: 150, y: 90, screenshotX: 150, screenshotY: 90 });
  assert.throws(
    () =>
      mapWindowsPoint({
        x: 2000,
        y: 100,
        screen: { originX: 0, originY: 0, width: 1280, height: 720, scale: 1, pixelWidth: 1280, pixelHeight: 720 },
      }),
    /超出主屏幕范围/,
  );
});

test('sshTool 已注册并具备非交互安全说明', () => {
  assert.equal(sshTool.name, 'ssh_exec');
  assert.match(sshTool.description, /BatchMode|非交互|ssh-agent/);
  assert.equal(sshTool.kind, 'execute');
});

test('工程规范基线：编码任务注入，普通闲聊不注入', () => {
  const base = {
    agentId: 'custom',
    agentName: '日常助手',
    agentDescription: '通用问答',
    toolNames: ['write_file', 'run_command'],
  };
  assert.equal(shouldInjectEngineeringBaseline({ ...base, userInput: '你好，今天怎么样' }), false);
  assert.equal(shouldInjectEngineeringBaseline({ ...base, userInput: '请修复这个函数并跑测试' }), true);
  assert.equal(
    shouldInjectEngineeringBaseline({
      ...base,
      agentId: 'agent_code_engineer',
      userInput: '你好',
    }),
    true,
  );
});
