/**
 * 轻量 token 估算（不依赖分词器）。
 *
 * 设计原则：宁可高估也不要低估，用于上下文预算分配。
 * - CJK（中文/日文/韩文/全角符号）≈ 1 token / 字符（实际多数分词器 0.6~1.0）
 * - ASCII 可打印字符 ≈ 1 token / 3.6 字符
 * - 其他（emoji 等）≈ 1 token / 2 字符
 *
 * 当模型服务返回真实 usage 时，运行时会以真实值为准并标注 measured。
 */

function isCjkCodePoint(cp: number): boolean {
  return (
    (cp >= 0x2e80 && cp <= 0x9fff) || // CJK radicals、假名、CJK 统一表意文字
    (cp >= 0xac00 && cp <= 0xd7af) || // 谚文
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xffef) || // 全角形式
    (cp >= 0x20000 && cp <= 0x2ffff)
  );
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let ascii = 0;
  let other = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x80) {
      if (cp >= 0x21 && cp <= 0x7e) ascii += 1;
      else ascii += 0.25; // 空白/控制符
    } else if (isCjkCodePoint(cp)) {
      cjk += 1;
    } else {
      other += 1;
    }
  }
  const tokens = cjk + ascii / 3.6 + other / 2;
  return Math.max(1, Math.ceil(tokens));
}

export type TokenCountableContentPart = {
  type?: string;
  text?: string;
  image_url?: { url?: string };
};

export type TokenCountableMessage = {
  content?: string | null | TokenCountableContentPart[];
  tool_calls?: unknown;
};

/** 单条消息的估算 token 数（含角色/格式开销；图片按固定预算估算） */
export function estimateMessageTokens(message: TokenCountableMessage): number {
  let tokens = 4;
  if (typeof message.content === 'string') {
    tokens += estimateTokens(message.content);
  } else if (Array.isArray(message.content)) {
    for (const part of message.content) {
      if (part?.type === 'text') tokens += estimateTokens(String(part.text ?? ''));
      else if (part?.type === 'image_url') tokens += 1000;
    }
  }
  if (message.tool_calls) {
    tokens += estimateTokens(JSON.stringify(message.tool_calls)) + 2;
  }
  return tokens;
}

/** 按 token 预算截断文本（在字符边界处截断，尽量不破坏语义） */
export function truncateToTokens(text: string, maxTokens: number): string {
  if (maxTokens <= 0 || !text) return '';
  if (estimateTokens(text) <= maxTokens) return text;
  let used = 0;
  let end = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    let weight: number;
    if (cp < 0x80) weight = cp >= 0x21 && cp <= 0x7e ? 1 / 3.6 : 0.25 / 3.6;
    else if (isCjkCodePoint(cp)) weight = 1;
    else weight = 0.5;
    if (used + weight > maxTokens) break;
    used += weight;
    end += ch.length;
  }
  return text.slice(0, end);
}
