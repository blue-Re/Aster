/**
 * 检索用分词：拉丁词按空白/标点切分，CJK 连续串切成二元组（bigram）。
 * 中文没有空格，整句匹配几乎不会命中；bigram 对中文检索效果好且零依赖。
 */

const LATIN_WORD = /[a-z0-9_]+/g;
const CJK_RUN = /[぀-ヿ㐀-䶿一-鿿가-힯]+/g;

export function tokenizeForSearch(text: string): string[] {
  if (!text) return [];
  const normalized = text.toLowerCase();
  const tokens: string[] = [];
  for (const match of normalized.matchAll(LATIN_WORD)) {
    tokens.push(match[0]);
  }
  for (const match of normalized.matchAll(CJK_RUN)) {
    const run = match[0];
    if (run.length === 1) {
      tokens.push(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i += 1) {
      tokens.push(run.slice(i, i + 2));
    }
  }
  return tokens;
}

export function tokenSet(text: string): Set<string> {
  return new Set(tokenizeForSearch(text));
}

export function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}
