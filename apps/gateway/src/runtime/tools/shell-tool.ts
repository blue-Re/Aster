import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { config } from '../../config/index.js';
import { resolveWorkspacePath } from '../workspace.js';
import type { BuiltinTool, ToolExecutionContext } from './types.js';

const MAX_CAPTURE = 60_000;
const MAX_STREAM_EMIT = 12_000;
const ENV_ALLOW = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'TMPDIR',
  'TZ',
  'SHELL',
];

function pickShell(): { bin: string; args: (command: string) => string[] } {
  if (process.platform === 'win32') {
    return { bin: process.env.ComSpec || 'cmd.exe', args: (command) => ['/d', '/s', '/c', command] };
  }
  const candidate = process.env.SHELL && /(zsh|bash|sh)$/.test(basename(process.env.SHELL))
    ? process.env.SHELL
    : process.platform === 'darwin'
      ? '/bin/zsh'
      : '/bin/sh';
  const isSh = basename(candidate) === 'sh';
  return { bin: candidate, args: (command) => [isSh ? '-c' : '-lc', command] };
}

function abortError(): Error {
  const error = new Error('运行已取消');
  error.name = 'AbortError';
  return error;
}


function buildSandboxProfile(root: string, dataDir?: string): string {
  const allowed = new Set<string>();
  const add = (candidate?: string | null): void => {
    if (!candidate) return;
    try {
      allowed.add(realpathSync(candidate));
    } catch {
      allowed.add(candidate);
    }
  };
  add(root);
  add('/tmp');
  add('/private/tmp');
  add(tmpdir());
  add(dataDir);
  const home = process.env.HOME;
  if (home) {
    for (const suffix of ['/.npm', '/.cache', '/.local/share/pnpm', '/.pnpm-store', '/Library/Caches']) {
      if (existsSync(home + suffix)) add(home + suffix);
    }
  }
  const subpaths = [...allowed].map((item) => `(subpath ${JSON.stringify(item)})`).join(' ');
  return `(version 1)(allow default)(deny file-write*)(allow file-write* ${subpaths} (literal "/dev/null") (literal "/dev/tty"))`;
}

function runShellCommand(
  command: string,
  args: Record<string, unknown>,
  context: ToolExecutionContext,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const root = context.workspaceRoot;
    if (!root) {
      reject(new Error('当前对话还没有选择工作区'));
      return;
    }
    if (!command.trim()) {
      reject(new Error('command 不能为空'));
      return;
    }

    let cwd = root;
    if (typeof args.cwd === 'string' && args.cwd.trim()) {
      const resolved = resolveWorkspacePath(root, args.cwd);
      if (!resolved.inside) {
        reject(new Error(`cwd 超出工作区：${args.cwd}`));
        return;
      }
      cwd = resolved.abs;
    }

    const timeoutMs = Math.min(Math.max(Number(args.timeout_ms) || 30_000, 1_000), 300_000);
    const env: Record<string, string> = {};
    for (const key of ENV_ALLOW) {
      if (process.env[key]) env[key] = process.env[key]!;
    }
    env.HARNESS_WORKSPACE = root;

    const shell = pickShell();
    const sandboxed = config.sandboxMode === 'macos' && existsSync('/usr/bin/sandbox-exec');
    const spawnBin = sandboxed ? '/usr/bin/sandbox-exec' : shell.bin;
    const spawnArgs = sandboxed
      ? ['-p', buildSandboxProfile(root, context.dataDir), shell.bin, ...shell.args(command)]
      : shell.args(command);
    const startedAt = Date.now();
    const child = spawn(spawnBin, spawnArgs, {
      cwd,
      env,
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
        // 进程可能已退出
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

    const finish = (exitCode: number | null, signal: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      context.signal?.removeEventListener('abort', onAbort);

      let spillFile: string | undefined;
      if (truncated || stdout.length + stderr.length > 20_000) {
        try {
          const dir = join(context.dataDir ?? cwd, 'spills');
          mkdirSync(dir, { recursive: true });
          spillFile = join(dir, `run-${Date.now()}.log`);
          writeFileSync(
            spillFile,
            `# ${command}\n# exit=${exitCode ?? 'signal'} timedOut=${timedOut}\n\n--- stdout ---\n${stdout}\n\n--- stderr ---\n${stderr}\n`,
          );
        } catch {
          spillFile = undefined;
        }
      }

      if (aborted) {
        reject(abortError());
        return;
      }
      resolve({
        command: command.slice(0, 500),
        cwd,
        exitCode,
        signal,
        timedOut,
        durationMs: Date.now() - startedAt,
        stdout: stdout.length > 20_000 ? `${stdout.slice(0, 20_000)}\n…（已截断）` : stdout,
        stderr: stderr.length > 20_000 ? `${stderr.slice(0, 20_000)}\n…（已截断）` : stderr,
        truncated,
        sandbox: sandboxed ? 'macos' : 'off',
        ...(spillFile ? { spillFile } : {}),
      });
    };

    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      context.signal?.removeEventListener('abort', onAbort);
      reject(new Error(`无法启动命令：${error.message}`));
    });
    child.on('close', (code, signal) => finish(code, signal));
  });
}

export const shellTool: BuiltinTool = {
  name: 'run_command',
  description:
    '在工作区目录下执行 shell 命令（macOS/Linux 用 zsh -lc）。返回退出码、stdout、stderr；超时或取消会终止整个进程组。',
  inputSchema: {
    type: 'object',
    properties: {
      command: { type: 'string', description: '要执行的 shell 命令' },
      cwd: { type: 'string', description: '工作目录（相对工作区，可选）' },
      timeout_ms: { type: 'number', description: '超时毫秒（默认 30000，最大 300000）' },
    },
    required: ['command'],
  },
  timeoutMs: 310_000,
  kind: 'execute',
  requiresWorkspace: true,
  execute(args, context) {
    return runShellCommand(String(args.command ?? ''), args, context);
  },
};
