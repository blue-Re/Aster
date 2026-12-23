export type InlineToken =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; children: InlineToken[] }
  | { type: 'strike'; children: InlineToken[] }
  | { type: 'emphasis'; children: InlineToken[] }
  | { type: 'link'; text: string; href: string };

/**
 * 行内 Markdown 语法。每次 parseInline 调用都会创建独立的 RegExp 实例——
 * 不能共享带 /g 的全局正则：递归解析粗体/斜体时，内层 exec 会重置 lastIndex，
 * 让外层再次命中同一个 token，形成死循环并耗尽渲染进程内存。
 */
const INLINE_PATTERN_SOURCE =
  '(`[^`\\n]+`)|(\\*\\*[^*\\n]+\\*\\*)|(__[^_\\n]+__)|(~~[^~\\n]+~~)|(\\*[^*\\n]+\\*)|(_[^_\\n]+_)|(\\[[^\\]\\n]+\\]\\((https?:\\/\\/[^\\s)]+)\\))';

const MAX_INLINE_DEPTH = 8;
const LINK_PATTERN = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/;

export function parseInline(text: string, depth = 0): InlineToken[] {
  if (!text) return [];
  if (depth >= MAX_INLINE_DEPTH) return [{ type: 'text', text }];

  const pattern = new RegExp(INLINE_PATTERN_SOURCE, 'g');
  const tokens: InlineToken[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: 'text', text: text.slice(lastIndex, match.index) });
    }

    const token = match[0];
    if (token.startsWith('`')) {
      tokens.push({ type: 'code', text: token.slice(1, -1) });
    } else if (token.startsWith('**') || token.startsWith('__')) {
      tokens.push({ type: 'strong', children: parseInline(token.slice(2, -2), depth + 1) });
    } else if (token.startsWith('~~')) {
      tokens.push({ type: 'strike', children: parseInline(token.slice(2, -2), depth + 1) });
    } else if (token.startsWith('*') || token.startsWith('_')) {
      tokens.push({ type: 'emphasis', children: parseInline(token.slice(1, -1), depth + 1) });
    } else if (token.startsWith('[')) {
      const link = token.match(LINK_PATTERN);
      if (link) {
        tokens.push({ type: 'link', text: link[1], href: link[2] });
      } else {
        tokens.push({ type: 'text', text: token });
      }
    } else {
      tokens.push({ type: 'text', text: token });
    }

    lastIndex = match.index + token.length;
    if (pattern.lastIndex === match.index) pattern.lastIndex += 1;
  }

  if (lastIndex < text.length) {
    tokens.push({ type: 'text', text: text.slice(lastIndex) });
  }
  return tokens;
}
