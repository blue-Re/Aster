import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { BuiltinTool, ToolExecutionContext } from './types.js';

const MAX_CAPTURE = 60_000;
const MAX_RETURN_OUTPUT = 20_000;
const MAX_STREAM_EMIT = 12_000;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 8_000;
const MAX_CONNECT_TIMEOUT_MS = 15_000;

export type SshCapability = {
  available: boolean;
  binary: string;
  version: string | null;
  platform: NodeJS.Platform;
  hostKeyPolicy: string;
  hint: string;
};

function sshBinary(): string {
  return process.env.ASTER_SSH_BINARY?.trim() || process.env.HARNESS_SSH_BINARY?.trim() || 'ssh';
}

function abortError(): Error {
  const error = new Error('运行已取消');
  error.name = 'AbortError';
  return error;
}

function clampInteger(value: unknown, fallback: number, min: number, max: number, label: string): number {
  const parsed = value === undefined || value === null || value === '' ? fallback : Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`${label} 必须是数字`);
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

function normalizeHostAndUser(rawHost: unknown, rawUser: unknown): { host: string; user: string | null } {
  let host = String(rawHost ?? '').trim();
  let user = String(rawUser ?? '').trim() || null;
  if (!host) throw new Error('host 不能为空');
  if (host.length > 255) throw new Error('host 过长');
  const at = host.lastIndexOf('@');
  if (at > 0) {
    if (user) throw new Error('host 和 user 不能同时包含用户名');
    user = host.slice(0, at).trim();
    host = host.slice(at + 1).trim();
  }
  if (!host || host.startsWith('-') || !/^[A-Za-z0-9._:\[\]-]+$/.test(host)) {
    throw new Error('host 格式无效：只支持主机名、IP、~/.ssh/config 别名，不能以 - 开头');
  }
  if (user && (!/^[A-Za-z0-9._-]+$/.test(user) || user.startsWith('-'))) {
    throw new Error('user 格式无效');
  }
  return { host, user };
}

function expandHome(file: string): string {
  if (file === '~') return homedir();
  if (file.startsWith('~/') || file.startsWith('~\\')) return join(homedir(), file.slice(2));
  return file;
}

function resolveIdentityFile(raw: unknown): string | null {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const file = expandHome(String(raw).trim());
  if (!existsSync(file)) throw new Error('identity_file 指向的私钥文件不存在');
  try {
    if (!statSync(file).isFile()) throw new Error('identity_file 必须指向文件');
  } catch {
    throw new Error('无法读取 identity_file');
  }
  return file;
}

/** POSIX 单引号转义：用于把 cwd 安全地拼进远端 shell 命令。 */
export function quoteRemoteShell(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export type SshBuildInput = {
  host: string;
  user?: string | null;
  port?: number;
  identityFile?: string | null;
  command: string;
  cwd?: string | null;
  connectTimeoutMs?: number;
  hostKeyPolicy?: string;
};

/** 纯函数：生成 OpenSSH 参数，便于离线测试参数注入与安全默认值。 */
export function buildSshArgs(input: SshBuildInput): string[] {
  const { host, user } = normalizeHostAndUser(input.host, input.user);
  const port = clampInteger(input.port, 22, 1, 65535, 'port');
  const connectTimeout = clampInteger(
    input.connectTimeoutMs,
    DEFAULT_CONNECT_TIMEOUT_MS,
    1_000,
    MAX_CONNECT_TIMEOUT_MS,
    'connect_timeout_ms',
  );
  const command = String(input.command ?? '').trim();
  if (!command) throw new Error('command 不能为空');
  if (command.length > 20_000) throw new Error('command 过长（上限 20000 字符）');
  const cwd = input.cwd === undefined || input.cwd === null ? '' : String(input.cwd).trim();
  const remoteCommand = cwd ? `cd -- ${quoteRemoteShell(cwd)} && ${command}` : command;
  const hostKeyPolicy = input.hostKeyPolicy || (process.env.ASTER_SSH_HOST_KEY_POLICY ?? process.env.HARNESS_SSH_HOST_KEY_POLICY) || 'accept-new';
  if (!['accept-new', 'yes', 'ask', 'no'].includes(hostKeyPolicy)) {
    throw new Error('ASTER_SSH_HOST_KEY_POLICY 只能是 accept-new / yes / ask / no');
  }
  const target = user ? `${user}@${host}` : host;
  const args = [
    '-T',
    '-o',
    'BatchMode=yes',
    '-o',
    `ConnectTimeout=${Math.max(1, Math.ceil(connectTimeout / 1000))}`,
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=2',
    '-o',
    `StrictHostKeyChecking=${hostKeyPolicy}`,
    '-o',
    'LogLevel=ERROR',
    '-p',
    String(port),
  ];
  if (input.identityFile) args.push('-i', expandHome(String(input.identityFile)));
  args.push(target, remoteCommand);
  return args;
}

function humanizeSshFailure(stderr: string, exitCode: number | null, timedOut: boolean, timeoutMs: number): Error {
  const text = stderr.replace(/\s+/g, ' ').trim();
  if (timedOut) return new Error(`SSH 执行超时（${timeoutMs} ms），远端命令已终止。`);
  if (/permission denied|authentication failed|no supported authentication/i.test(text)) {
    return new Error(
      `SSH 认证失败：请确认用户名、密钥路径或 ssh-agent 已配置；非交互模式不支持在对话中临时输入密码。${text ? `（${text.slice(0, 300)}）` : ''}`,
    );
  }
  if (/host key verification failed|remote host identification has changed/i.test(text)) {
    return new Error(`SSH 主机密钥校验失败：请先核对服务器指纹并更新 known_hosts。${text ? `（${text.slice(0, 300)}）` : ''}`);
  }
  if (/could not resolve hostname|name or service not known/i.test(text)) {
    return new Error(`SSH 主机无法解析：请检查 host 或 ~/.ssh/config。${text ? `（${text.slice(0, 300)}）` : ''}`);
  }
  if (/connection timed out|operation timed out/i.test(text)) {
    return new Error(`SSH 连接超时：请检查网络、防火墙或端口。${text ? `（${text.slice(0, 300)}）` : ''}`);
  }
  if (/connection refused/i.test(text)) {
    return new Error(`SSH 连接被拒绝：请检查目标端口是否开放 SSH 服务。${text ? `（${text.slice(0, 300)}）` : ''}`);
  }
  return new Error(
    `SSH 连接失败（退出码 ${exitCode ?? 'signal'}）：${text.slice(0, 700) || '没有返回错误详情'}`,
  );
}

function runSsh(
  args: string[],
  metadata: { host: string; user: string | null; port: number; command: string },
  timeoutMs: number,
  context: ToolExecutionContext,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const child = spawn(sshBinary(), args, {
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    let stdout = '';
    let stderr = '';
    let truncated = false;
    let emitted = 0;
    let timedOut = false;
    let aborted = false;
    let settled = false;

    const killTree = (): void => {
      try {
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        // 进程可能已经退出
      }
    };
    const onAbort = (): void => {
      aborted = true;
      killTree();
    };
    context.signal?.addEventListener('abort', onAbort, { once: true });
    if (context.signal?.aborted) onAbort();

    const append = (stream: 'stdout' | 'stderr', chunk: Buffer): void => {
      const text = chunk.toString('utf8');
      const current = stream === 'stdout' ? stdout : stderr;
      if (current.length >= MAX_CAPTURE) {
        truncated = true;
      } else {
        const remaining = MAX_CAPTURE - current.length;
        const piece = text.length > remaining ? text.slice(0, remaining) : text;
        if (stream === 'stdout') stdout += piece;
        else stderr += piece;
        if (text.length > remaining) truncated = true;
      }
      if (context.onOutput && emitted < MAX_STREAM_EMIT) {
        const piece = text.slice(0, MAX_STREAM_EMIT - emitted);
        if (piece) {
          emitted += piece.length;
          context.onOutput({ stream, text: piece });
        }
      }
    };

    child.stdout?.on('data', (chunk: Buffer) => append('stdout', chunk));
    child.stderr?.on('data', (chunk: Buffer) => append('stderr', chunk));

    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
    }, timeoutMs);

    const cleanup = (): void => {
      clearTimeout(timer);
      context.signal?.removeEventListener('abort', onAbort);
    };

    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`无法启动 SSH（${sshBinary()}）：${error.message}`));
    });

    child.on('close', (exitCode, signal) => {
      if (settled) return;
      settled = true;
      cleanup();

      let spillFile: string | undefined;
      if (truncated || stdout.length + stderr.length > 20_000) {
        try {
          const dir = join(context.dataDir ?? process.cwd(), 'spills');
          mkdirSync(dir, { recursive: true });
          spillFile = join(dir, `ssh-${Date.now()}.log`);
          writeFileSync(
            spillFile,
            `# ssh ${metadata.user ? `${metadata.user}@` : ''}${metadata.host}:${metadata.port}\n# exit=${exitCode ?? 'signal'} timedOut=${timedOut}\n# command=${metadata.command}\n\n--- stdout ---\n${stdout}\n\n--- stderr ---\n${stderr}\n`,
          );
        } catch {
          spillFile = undefined;
        }
      }

      if (aborted) {
        reject(abortError());
        return;
      }
      if (timedOut) {
        reject(humanizeSshFailure(stderr, exitCode, true, timeoutMs));
        return;
      }
      if (exitCode === 255) {
        reject(humanizeSshFailure(stderr, exitCode, false, timeoutMs));
        return;
      }
      resolve({
        host: metadata.host,
        user: metadata.user,
        port: metadata.port,
        command: metadata.command.slice(0, 500),
        exitCode,
        signal,
        timedOut: false,
        durationMs: Date.now() - startedAt,
        stdout: stdout.length > MAX_RETURN_OUTPUT ? `${stdout.slice(0, MAX_RETURN_OUTPUT)}\n…（已截断）` : stdout,
        stderr: stderr.length > MAX_RETURN_OUTPUT ? `${stderr.slice(0, MAX_RETURN_OUTPUT)}\n…（已截断）` : stderr,
        truncated,
        ...(spillFile ? { spillFile } : {}),
      });
    });
  });
}

export function getSshCapability(): SshCapability {
  const binary = sshBinary();
  const hostKeyPolicy = (process.env.ASTER_SSH_HOST_KEY_POLICY ?? process.env.HARNESS_SSH_HOST_KEY_POLICY) || 'accept-new';
  const result = spawnSync(binary, ['-V'], { encoding: 'utf8', timeout: 2_000 });
  const output = `${result.stderr ?? ''}${result.stdout ?? ''}`.trim();
  const available = !result.error && (result.status === 0 || Boolean(output));
  return {
    available,
    binary,
    version: output ? output.split(/\r?\n/)[0].slice(0, 240) : null,
    platform: process.platform,
    hostKeyPolicy,
    hint: available
      ? 'SSH 已就绪：复用系统 OpenSSH、~/.ssh/config 和 ssh-agent；非交互模式不会在对话里索取密码。'
      : `未找到可用的 SSH 客户端（${binary}）。请安装 OpenSSH 或配置 ASTER_SSH_BINARY。`,
  };
}

export const sshTool: BuiltinTool = {
  name: 'ssh_exec',
  description:
    '通过系统 OpenSSH 在远程服务器执行非交互式命令。复用 ~/.ssh/config、密钥文件和 ssh-agent；返回退出码、stdout、stderr、耗时。支持超时、取消和输出截断。禁止在参数中传密码；首次连接默认 accept-new 记录主机密钥。远程命令属于高风险操作，需要审批。',
  inputSchema: {
    type: 'object',
    properties: {
      host: { type: 'string', description: '主机名、IP，或 ~/.ssh/config 中的 Host 别名；也可写成 user@host' },
      user: { type: 'string', description: 'SSH 用户名（可选；也可写入 host 或 ~/.ssh/config）' },
      port: { type: 'integer', description: 'SSH 端口（默认 22）' },
      identity_file: { type: 'string', description: '私钥文件路径（可选；默认走 ssh-agent / ~/.ssh/config）' },
      cwd: { type: 'string', description: '远端命令执行前的 cd 目录（可选）' },
      command: { type: 'string', description: '要在远端执行的 shell 命令' },
      timeout_ms: { type: 'number', description: '总超时毫秒（默认 30000，最大 120000）' },
      connect_timeout_ms: { type: 'number', description: '连接超时毫秒（默认 8000，最大 15000）' },
    },
    required: ['host', 'command'],
  },
  timeoutMs: MAX_TIMEOUT_MS + 5_000,
  kind: 'execute',
  requiresWorkspace: false,
  execute(args, context) {
    const { host, user } = normalizeHostAndUser(args.host, args.user);
    const port = clampInteger(args.port, 22, 1, 65535, 'port');
    const identityFile = resolveIdentityFile(args.identity_file);
    const command = String(args.command ?? '').trim();
    if (!command) throw new Error('command 不能为空');
    const cwd = args.cwd === undefined || args.cwd === null ? '' : String(args.cwd);
    if (cwd.length > 2_000) throw new Error('cwd 过长（上限 2000 字符）');
    const timeoutMs = clampInteger(args.timeout_ms, DEFAULT_TIMEOUT_MS, 1_000, MAX_TIMEOUT_MS, 'timeout_ms');
    const connectTimeoutMs = clampInteger(
      args.connect_timeout_ms,
      DEFAULT_CONNECT_TIMEOUT_MS,
      1_000,
      MAX_CONNECT_TIMEOUT_MS,
      'connect_timeout_ms',
    );
    const sshArgs = buildSshArgs({
      host,
      user,
      port,
      identityFile,
      command,
      cwd,
      connectTimeoutMs,
    });
    return runSsh(
      sshArgs,
      { host, user, port, command: cwd ? `cd ${cwd} && ${command}` : command },
      timeoutMs,
      context,
    );
  },
};
