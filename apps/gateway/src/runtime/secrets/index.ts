import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../../config/index.js';

/**
 * 模型 API Key 的安全存储（只存在内存 + OS Keychain / 0600 文件）。
 *
 * 两种模式：
 * 1. 桌面端（HARNESS_SECRETS_MANAGED=1）：Electron 主进程用 safeStorage（OS Keychain）
 *    加密保存到 credentials.json；启动时通过 env HARNESS_SECRETS 注入内存，变更时通过
 *    utilityProcess 的 message 通道推送完整快照。网关自己不落盘。
 * 2. 独立网关 / 开发模式：读写 dataDir/secrets.json（0600，仅当前用户可读）。
 *
 * 数据库里永远只保存 api_key_env 引用名，不保存明文 Key。
 */
const secrets = new Map<string, string>();

function managedByHost(): boolean {
  return process.env.HARNESS_SECRETS_MANAGED === '1';
}

function secretsFile(): string {
  return join(config.dataDir, 'secrets.json');
}

function loadFromDisk(): void {
  const file = secretsFile();
  if (!existsSync(file)) return;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    for (const [modelId, value] of Object.entries(parsed)) {
      if (typeof value === 'string' && value) secrets.set(modelId, value);
    }
  } catch {
    // 损坏的密钥文件不影响启动
  }
}

function persist(): void {
  if (managedByHost()) return;
  try {
    mkdirSync(config.dataDir, { recursive: true });
    writeFileSync(secretsFile(), JSON.stringify(Object.fromEntries(secrets), null, 2), { mode: 0o600 });
    try {
      chmodSync(secretsFile(), 0o600);
    } catch {
      // 忽略 chmod 失败
    }
  } catch {
    // 写盘失败时至少保留内存里的密钥
  }
}

/** 启动时调用一次：加载注入的密钥 / 本地密钥文件 */
export function initSecrets(): void {
  secrets.clear();
  const injected = process.env.HARNESS_SECRETS;
  if (injected) {
    try {
      const parsed = JSON.parse(injected) as Record<string, unknown>;
      for (const [modelId, value] of Object.entries(parsed)) {
        if (typeof value === 'string' && value) secrets.set(modelId, value);
      }
    } catch {
      // 忽略
    }
  }
  if (!managedByHost()) loadFromDisk();
}

/** 用完整快照替换内存里的密钥（Electron 主进程推送时使用） */
export function applySecretsSnapshot(record: Record<string, string>): void {
  secrets.clear();
  for (const [modelId, value] of Object.entries(record)) {
    if (typeof value === 'string' && value) secrets.set(modelId, value);
  }
}

/** 监听 Electron utilityProcess 的消息通道（非 Electron 环境为空操作） */
export function initSecretsBridge(): void {
  const parentPort = (process as unknown as { parentPort?: { on?: (event: string, cb: (msg: any) => void) => void } })
    .parentPort;
  if (!parentPort || typeof parentPort.on !== 'function') return;
  parentPort.on('message', (message: any) => {
    if (message?.type === 'harness:secrets' && message.secrets && typeof message.secrets === 'object') {
      applySecretsSnapshot(message.secrets as Record<string, string>);
    }
  });
}

export function getModelSecret(modelId: string): string | undefined {
  return secrets.get(modelId);
}

export function listModelSecretIds(): string[] {
  return [...secrets.keys()];
}

export function setModelSecret(modelId: string, apiKey: string): void {
  secrets.set(modelId, apiKey);
  persist();
}

export function deleteModelSecret(modelId: string): void {
  if (!secrets.has(modelId)) return;
  secrets.delete(modelId);
  persist();
}

export function clearModelSecrets(): void {
  secrets.clear();
  persist();
}
