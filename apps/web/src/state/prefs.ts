/** 轻量的本地偏好（localStorage）：首次引导、默认助手、默认模型、草稿等 */
const PREFIX = 'harness:';

export function getPref(key: string): string {
  try {
    return localStorage.getItem(PREFIX + key) ?? '';
  } catch {
    return '';
  }
}

export function setPref(key: string, value: string): void {
  try {
    localStorage.setItem(PREFIX + key, value);
  } catch {
    // 忽略本地存储不可用
  }
}

export function removePref(key: string): void {
  try {
    localStorage.removeItem(PREFIX + key);
  } catch {
    // 忽略
  }
}
