import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 轻量 .env 加载：只支持 KEY=VALUE、# 注释、可选引号。
 * 不覆盖已存在的环境变量（shell 传入优先）。
 */
function loadEnvFile(file: string): void {
  if (!existsSync(file)) return;
  let content: string;
  try {
    content = readFileSync(file, 'utf8');
  } catch {
    return;
  }
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

function loadEnvironment(): void {
  const sourceDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(process.cwd(), '.env'),
    resolve(sourceDir, '../../../../.env'),
    resolve(sourceDir, '../../../.env'),
  ];
  for (const file of candidates) loadEnvFile(file);
}

loadEnvironment();

function numberFromEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && process.env[name] !== undefined && process.env[name] !== ''
    ? value
    : fallback;
}

function envValue(primary: string, legacy?: string): string | undefined {
  const value = process.env[primary];
  if (value !== undefined && value !== '') return value;
  return legacy ? process.env[legacy] : undefined;
}

function resolveBootstrapDataDir(): string {
  const configured = envValue('ASTER_DATA_DIR', 'HARNESS_DATA_DIR');
  if (configured) return resolve(configured);
  const canonical = join(homedir(), '.aster');
  const legacy = join(homedir(), '.agent-harness');
  // 兼容改名前的开发数据目录；新目录出现后优先使用新目录。
  return !existsSync(canonical) && existsSync(legacy) ? legacy : canonical;
}

function resolveDatabaseFile(dir: string): string {
  const configured = envValue('ASTER_DATABASE_FILE', 'HARNESS_DATABASE_FILE');
  if (configured) return resolve(configured);
  const canonical = join(dir, 'aster.db');
  const legacy = join(dir, 'harness.db');
  return !existsSync(canonical) && existsSync(legacy) ? legacy : canonical;
}

const bootstrapDataDir = resolveBootstrapDataDir();
const settingsFile = join(bootstrapDataDir, 'settings.json');

function readStoredDataDir(): string | null {
  if (!existsSync(settingsFile)) return null;
  try {
    const parsed = JSON.parse(readFileSync(settingsFile, 'utf8')) as { dataDir?: unknown };
    return typeof parsed?.dataDir === 'string' && parsed.dataDir.trim() ? resolve(parsed.dataDir) : null;
  } catch {
    return null;
  }
}

const dataDir = readStoredDataDir() ?? bootstrapDataDir;

/** 写入数据目录设置（重启后生效）：settings.json 始终放在 bootstrap 目录里 */
export function saveDataDirSetting(next: string): void {
  mkdirSync(bootstrapDataDir, { recursive: true });
  writeFileSync(settingsFile, JSON.stringify({ dataDir: next }, null, 2), 'utf8');
}

export const config = {
  gatewayPort: numberFromEnv('GATEWAY_PORT', numberFromEnv('API_PORT', 4000)),
  webOrigin: process.env.WEB_ORIGIN ?? 'http://127.0.0.1:5173',
  dataDir,
  bootstrapDataDir,
  settingsFile,
  databaseFile: resolveDatabaseFile(dataDir),
  /** 桌面端由 Electron 主进程传入日志文件路径；开发模式为 null（输出到终端） */
  logFile: envValue('ASTER_LOG_FILE', 'HARNESS_LOG_FILE') ?? null,
  ollamaBaseUrl: (process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434').replace(/\/+$/, ''),
  /** 流式调用时相邻两个数据块之间的最长等待（毫秒） */
  modelIdleTimeoutMs: numberFromEnv('MODEL_TIMEOUT_MS', 120_000),
  /** 摘要 / 记忆提炼等内部模型调用的总超时（毫秒） */
  internalModelTimeoutMs: numberFromEnv('INTERNAL_MODEL_TIMEOUT_MS', 30_000),
  memoryExtraction: (process.env.MEMORY_EXTRACTION ?? 'auto') as 'auto' | 'off',
  /** 单个工具结果进入上下文前的最大字符数（超出裁剪） */
  toolResultMaxChars: numberFromEnv('TOOL_RESULT_MAX_CHARS', 8000),
  /** 工具输出落盘目录（默认 dataDir/spills） */
  spillDir: join(dataDir, 'spills'),
  /** 命令沙箱：macOS 用 sandbox-exec 限制写入到工作区/临时目录（ASTER_SANDBOX=off 可关闭） */
  sandboxMode: ((envValue('ASTER_SANDBOX', 'HARNESS_SANDBOX') ?? '').toLowerCase() === 'off'
    ? 'off'
    : (envValue('ASTER_SANDBOX', 'HARNESS_SANDBOX') ?? '').toLowerCase() === 'macos'
      ? 'macos'
      : process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec')
        ? 'macos'
        : 'off') as 'off' | 'macos',
  logLevel: process.env.LOG_LEVEL ?? 'info',
};
