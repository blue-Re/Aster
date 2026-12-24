import type { ModelCapability, ReasoningLevel } from '@aster/contracts';

const CAPABILITY_ORDER: ModelCapability[] = ['tools', 'vision', 'reasoning', 'embedding'];
const REASONING_LEVEL_ORDER: ReasoningLevel[] = ['none', 'on', 'low', 'medium', 'high'];

function capabilityTokens(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

function reasoningLevelFromValue(value: unknown): ReasoningLevel | null {
  if (value === false) return 'none';
  if (value === true) return 'on';
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'none' || normalized === 'off' || normalized === 'disabled') return 'none';
  if (normalized === 'on' || normalized === 'enabled') return 'on';
  if (normalized === 'low' || normalized === 'minimal') return 'low';
  if (normalized === 'medium' || normalized === 'mid' || normalized === 'balanced') return 'medium';
  if (normalized === 'high' || normalized === 'max' || normalized === 'xhigh') return 'high';
  return null;
}

function orderedUnique(values: ReasoningLevel[]): ReasoningLevel[] {
  const set = new Set(values);
  return REASONING_LEVEL_ORDER.filter((level) => set.has(level));
}

/**
 * 将 Ollama `/api/show` 的 thinking 元数据归一为本应用可表达的推理档位。
 *
 * Ollama 会用 custom 模型字符串定义自己的档位，当前 API 只接受本应用已知档位；
 * `false/true` 分别映射为 `none/on`，`minimal/low/medium/high/max/xhigh` 映射到
 * 对应的固定档位。布尔模型只暴露 `none` 与 `on`，不会伪装成四档可调。
 */
export function normalizeOllamaReasoningEfforts(
  thinking: unknown,
  rawCapabilities: unknown,
): ReasoningLevel[] {
  const tokens = capabilityTokens(rawCapabilities);
  const supportsThinking = tokens.includes('thinking') || tokens.includes('reasoning');
  const rawValues = Array.isArray(thinking)
    ? thinking
    : thinking && typeof thinking === 'object' && Array.isArray((thinking as { values?: unknown }).values)
      ? (thinking as { values: unknown[] }).values
      : [];
  const mapped = orderedUnique(
    rawValues
      .map(reasoningLevelFromValue)
      .filter((level): level is ReasoningLevel => level !== null),
  );
  const hasThinkingSignal = supportsThinking || mapped.some((level) => level !== 'none');
  if (!hasThinkingSignal) return [];
  if (mapped.length > 0) return mapped;
  // 旧版 Ollama 或没有提供 thinking 元数据时按最常见的开/关模型处理。
  return ['none', 'on'];
}

/** 将 Ollama 的原始能力名转换为应用内模型能力标签。 */
export function mapOllamaCapabilities(rawCapabilities: unknown, thinking?: unknown): ModelCapability[] {
  const tokens = new Set(capabilityTokens(rawCapabilities));
  const efforts = normalizeOllamaReasoningEfforts(thinking, rawCapabilities);
  const capabilities = new Set<ModelCapability>();
  if (tokens.has('tools')) capabilities.add('tools');
  if (tokens.has('vision')) capabilities.add('vision');
  if (tokens.has('reasoning')) capabilities.add('reasoning');
  if (tokens.has('embedding')) capabilities.add('embedding');
  if (tokens.has('thinking') && efforts.some((level) => level !== 'none')) capabilities.add('reasoning');
  // `/api/show` 可能给出 thinking 元数据但 `/api/tags` 尚未列出 capabilities。
  if (efforts.some((level) => level !== 'none')) capabilities.add('reasoning');
  return CAPABILITY_ORDER.filter((capability) => capabilities.has(capability));
}
