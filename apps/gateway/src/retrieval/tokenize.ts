/**
 * 多语言检索分词：
 * - 拉丁 / 西里尔 / 希腊 / 阿拉伯 / 天城文等有词边界的语言按完整词切分；
 * - 中文、日文、韩文、泰文等无空格/弱空格文字按字符 bigram 切分；
 * - 拉丁变音符号额外生成去重音形式，便于 café / cafe 互相命中。
 */

const WORD_RUN = /[\p{L}\p{M}\p{N}_]+/gu;
const NO_SPACE_RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]+/gu;
const NO_SPACE_SPLIT = /([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]+)/u;

function appendNoSpaceTokens(run: string, tokens: string[]): void {
  const normalized = run.normalize('NFKC').toLowerCase();
  if (normalized.length === 1) {
    tokens.push(normalized);
    return;
  }
  for (let i = 0; i < normalized.length - 1; i += 1) {
    tokens.push(normalized.slice(i, i + 2));
  }
}

function appendWordTokens(word: string, tokens: string[]): void {
  const normalized = word.normalize('NFKC').toLowerCase().replace(/^_+|_+$/g, '');
  if (!normalized) return;
  tokens.push(normalized);
  const folded = normalized.normalize('NFD').replace(/\p{M}+/gu, '').normalize('NFC');
  if (folded && folded !== normalized) tokens.push(folded);
}

export function tokenizeForSearch(text: string): string[] {
  if (!text) return [];
  const normalized = text.normalize('NFKC').toLowerCase();
  const tokens: string[] = [];

  for (const match of normalized.matchAll(WORD_RUN)) {
    const run = match[0];
    if (!run) continue;
    if (NO_SPACE_RUN.test(run)) {
      NO_SPACE_RUN.lastIndex = 0;
      // 同一条 run 里可能混有 “Node和SQLite” 这类中英混排，按脚本片段拆开。
      for (const part of run.split(NO_SPACE_SPLIT)) {
        if (!part) continue;
        if (NO_SPACE_RUN.test(part)) {
          NO_SPACE_RUN.lastIndex = 0;
          appendNoSpaceTokens(part, tokens);
        } else {
          appendWordTokens(part, tokens);
        }
      }
    } else {
      appendWordTokens(run, tokens);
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
