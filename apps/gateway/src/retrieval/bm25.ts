import { tokenizeForSearch } from './tokenize.js';

export type Bm25Doc = { id: string; text: string };
export type Bm25Hit = { id: string; score: number };

/**
 * Okapi BM25 排序。数据集为本地记忆/知识块（规模小），每次查询重建索引足够快。
 * 未来接 FTS5 / embedding 时可替换此实现。
 */
export function bm25Rank(docs: Bm25Doc[], query: string, limit: number): Bm25Hit[] {
  const queryTokens = tokenizeForSearch(query);
  if (queryTokens.length === 0 || docs.length === 0) return [];

  const prepared = docs.map((doc) => {
    const tokens = tokenizeForSearch(doc.text);
    const tf = new Map<string, number>();
    for (const token of tokens) tf.set(token, (tf.get(token) ?? 0) + 1);
    return { id: doc.id, tf, length: tokens.length };
  });

  const totalDocs = prepared.length;
  const avgLength = prepared.reduce((sum, doc) => sum + doc.length, 0) / totalDocs || 1;

  const df = new Map<string, number>();
  for (const doc of prepared) {
    for (const term of doc.tf.keys()) df.set(term, (df.get(term) ?? 0) + 1);
  }

  const k1 = 1.2;
  const b = 0.75;
  const uniqueQueryTokens = new Set(queryTokens);

  const scored: Bm25Hit[] = [];
  for (const doc of prepared) {
    let score = 0;
    for (const term of uniqueQueryTokens) {
      const tf = doc.tf.get(term);
      if (!tf) continue;
      const docFreq = df.get(term) ?? 0;
      const idf = Math.log(1 + (totalDocs - docFreq + 0.5) / (docFreq + 0.5));
      score += (idf * tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * doc.length) / avgLength));
    }
    if (score > 0) scored.push({ id: doc.id, score });
  }

  scored.sort((a, b2) => b2.score - a.score);
  return scored.slice(0, limit);
}
