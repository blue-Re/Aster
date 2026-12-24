import type { TranslationKey } from './i18n';
import type { Model, ModelCapability, ReasoningLevel } from '../types';

export const REASONING_LEVEL_ORDER: ReasoningLevel[] = ['none', 'on', 'low', 'medium', 'high'];
export const DEFAULT_REASONING_LEVELS: ReasoningLevel[] = ['none', 'low', 'medium', 'high'];
const CAPABILITY_ORDER: ModelCapability[] = ['tools', 'vision', 'reasoning', 'embedding'];

/** 兼容 Ollama 原始能力名，也接受应用内标准能力名。 */
export function normalizeModelCapabilities(
  raw: string[] | undefined,
  fallback: ModelCapability[] = ['tools'],
): ModelCapability[] {
  if (!Array.isArray(raw)) return [...fallback];
  if (raw.length === 0) return [];
  const set = new Set<ModelCapability>();
  for (const item of raw) {
    const value = item.trim().toLowerCase();
    if (value === 'thinking') set.add('reasoning');
    else if (value === 'tools' || value === 'vision' || value === 'reasoning' || value === 'embedding') {
      set.add(value);
    }
  }
  return CAPABILITY_ORDER.filter((capability) => set.has(capability));
}

export function normalizeReasoningLevels(raw: string[] | undefined): ReasoningLevel[] {
  if (!Array.isArray(raw)) return [];
  const set = new Set(
    raw.filter((item): item is ReasoningLevel =>
      (REASONING_LEVEL_ORDER as string[]).includes(item),
    ),
  );
  return REASONING_LEVEL_ORDER.filter((level) => set.has(level));
}

/** 对话栏可用的推理档位；显式空数组表示模型没有可调档位。 */
export function reasoningLevelsForModel(
  model: Pick<Model, 'capabilities' | 'reasoningEfforts'> | null | undefined,
): ReasoningLevel[] {
  if (!model?.capabilities?.includes('reasoning')) return [];
  if (Array.isArray(model.reasoningEfforts)) return normalizeReasoningLevels(model.reasoningEfforts);
  return [...DEFAULT_REASONING_LEVELS];
}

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

type Translate = (key: TranslationKey, vars?: Record<string, string | number>) => string;

export function modelSourceLabel(model: Pick<Model, 'provider' | 'baseUrl'>, t: Translate): string {
  if (!model.baseUrl) return model.provider === 'mock' ? t('models.builtin') : t('models.custom');
  try {
    const url = new URL(model.baseUrl);
    if (url.hostname === '127.0.0.1' && url.port === '11434') return 'Ollama';
    return url.host;
  } catch {
    return model.baseUrl;
  }
}

export function modelLocationLabel(model: Pick<Model, 'provider' | 'baseUrl'>, t: Translate): string {
  return isLocalModel(model) ? t('models.local') : t('models.cloud');
}
