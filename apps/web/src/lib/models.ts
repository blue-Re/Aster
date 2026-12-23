import type { Model } from '../types';

/** 与 Gateway 的云端判定保持一致：mock / 本机 / 局域网 / 私有网段都视为本地。 */
export function isLocalModel(model: Pick<Model, 'provider' | 'baseUrl'>): boolean {
  if (model.provider === 'mock' || !model.baseUrl) return true;
  try {
    const host = new URL(model.baseUrl).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (host === 'localhost' || host.endsWith('.localhost') || host === '::1' || host === '0.0.0.0') {
      return true;
    }
    if (host.endsWith('.local')) return true;
    if (/^(127\.|10\.|192\.168\.|169\.254\.)/.test(host)) return true;
    const private172 = host.match(/^172\.(\d+)\./);
    if (private172 && Number(private172[1]) >= 16 && Number(private172[1]) <= 31) return true;
    const cgnat = host.match(/^100\.(\d+)\./);
    if (cgnat && Number(cgnat[1]) >= 64 && Number(cgnat[1]) <= 127) return true;
    if (/^f[cd][0-9a-f]{2}:/i.test(host) || /^fe80:/i.test(host)) return true;
    return false;
  } catch {
    return false;
  }
}

export function modelSourceLabel(model: Pick<Model, 'provider' | 'baseUrl'>): string {
  if (!model.baseUrl) return model.provider === 'mock' ? '内置' : '自定义';
  try {
    const url = new URL(model.baseUrl);
    if (url.hostname === '127.0.0.1' && url.port === '11434') return 'Ollama';
    return url.host;
  } catch {
    return model.baseUrl;
  }
}

export function modelLocationLabel(model: Pick<Model, 'provider' | 'baseUrl'>): '本机' | '云端' {
  return isLocalModel(model) ? '本机' : '云端';
}
