import type { TranslationKey } from './i18n';

/**
 * token 数量的可读单位换算。
 *
 * token 数在业界同时存在十进制（1K = 1000，例如 128K = 128,000）和二进制
 * （1K = 1024，例如 128K = 131,072）两种口径。这里同时算出两种结果，取更接近
 * 整数的那一种：32768 → 32K、200000 → 200K、1048576 → 1M。
 */
export function formatTokenUnit(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens < 1000) return String(Math.round(tokens));

  const decimal = unitCandidate(tokens, 1000, 1_000_000);
  const binary = unitCandidate(tokens, 1024, 1024 * 1024);
  // 误差接近时优先十进制写法（更符合 128K / 200K / 1M 这类模型卡口径）
  return binary.error + 0.0005 < decimal.error ? binary.text : decimal.text;
}

type UnitCandidate = { text: string; error: number };

function unitCandidate(tokens: number, kilo: number, mega: number): UnitCandidate {
  const useMega = tokens >= mega;
  const raw = useMega ? tokens / mega : tokens / kilo;
  const decimals = raw >= 100 ? 0 : 1;
  const factor = 10 ** decimals;
  const rounded = Math.round(raw * factor) / factor;
  return {
    text: `${rounded}${useMega ? 'M' : 'K'}`,
    error: Math.abs(raw - rounded) / raw,
  };
}

type Translate = (key: TranslationKey, vars?: Record<string, string | number>) => string;

/**
 * 原始 token 数 + 可读单位，用于浮层 / title 等需要同时展示精确值的场景：
 * 32768 → "32,768 tokens（32K）"；不足 1000 时省略括号单位。
 */
export function formatTokenWithUnit(tokens: number, t: Translate, locale = 'en-US'): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return t('tokens.count', { count: 0 });
  const raw = Math.round(tokens).toLocaleString(locale);
  if (tokens < 1000) return t('tokens.count', { count: raw });
  return t('tokens.countWithUnit', { count: raw, unit: formatTokenUnit(tokens) });
}
