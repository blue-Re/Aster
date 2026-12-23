import { api } from '../api';

/**
 * 模型 API Key 的保存 / 删除。
 * - 桌面端（Electron）：走 preload → 主进程 safeStorage（OS Keychain）→ 网关内存。
 * - 开发 / 浏览器：走本地网关 REST，网关写 0600 权限的 secrets.json。
 */
export async function saveModelSecret(modelId: string, apiKey: string): Promise<void> {
  if (window.desktopRuntime?.saveSecret) {
    await window.desktopRuntime.saveSecret(modelId, apiKey);
    return;
  }
  await api.setModelSecret(modelId, apiKey);
}

export async function deleteModelSecret(modelId: string): Promise<void> {
  if (window.desktopRuntime?.deleteSecret) {
    await window.desktopRuntime.deleteSecret(modelId);
    return;
  }
  await api.deleteModelSecret(modelId);
}

export async function listModelSecretIds(): Promise<string[]> {
  return api.modelSecretIds();
}
