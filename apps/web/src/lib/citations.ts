import type { KnowledgeSource } from '../types';

export type CitationGroup = {
  key: string;
  documentId: string;
  title: string;
  indices: number[];
  sources: KnowledgeSource[];
};

/** 按文档聚合知识来源，避免同一文档的多个 chunk 在界面上重复平铺。 */
export function groupKnowledgeSources(sources: KnowledgeSource[]): CitationGroup[] {
  const groups = new Map<string, CitationGroup>();
  for (const source of sources) {
    const key = source.documentId || source.title || source.chunkId;
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        documentId: source.documentId,
        title: source.title,
        indices: [],
        sources: [],
      };
      groups.set(key, group);
    }
    group.sources.push(source);
    if (!group.indices.includes(source.index)) group.indices.push(source.index);
  }
  return [...groups.values()].map((group) => ({
    ...group,
    indices: [...group.indices].sort((a, b) => a - b),
    sources: [...group.sources].sort((a, b) => a.index - b.index),
  }));
}

/** 只保留回答正文里实际出现 [n] / 【n】 引用编号的来源。 */
export function citedKnowledgeSources(sources: KnowledgeSource[], texts: string[]): KnowledgeSource[] {
  if (sources.length === 0) return [];
  const cited = new Set<number>();
  for (const text of texts) {
    for (const match of text.matchAll(/\[(\d+)\]|【(\d+)】/g)) {
      const index = Number(match[1] ?? match[2]);
      if (Number.isFinite(index)) cited.add(index);
    }
  }
  if (cited.size === 0) return [];
  return sources.filter((source) => cited.has(source.index));
}
