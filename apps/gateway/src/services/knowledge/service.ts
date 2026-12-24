import type { HarnessDb } from '@aster/db';
import type { CreateKnowledgeBaseInput, CreateKnowledgeDocumentInput } from '@aster/contracts';
import {
  KnowledgeRepository,
  type KnowledgeBaseRow,
  type KnowledgeDocumentRow,
} from '../../repositories/knowledge.js';
import { SettingsService } from '../settings/service.js';
import { bm25Rank } from '../../retrieval/bm25.js';
import { tokenizeForSearch } from '../../retrieval/tokenize.js';
import { HttpError, errorMessage } from '../../runtime/errors.js';
import { estimateTokens, truncateToTokens } from '../../runtime/tokenizer.js';
import { chunkText } from './chunker.js';
import {
  EmbeddingService,
  cosineSimilarity,
  type EmbeddingConfig,
  type EmbeddingStatus,
} from '../embeddings/service.js';

export type KnowledgeSearchHit = {
  id: string;
  documentId: string;
  title: string;
  content: string;
  score: number;
  mode?: 'bm25' | 'hybrid';
};

const QUERY_STOP_TOKENS = new Set([
  // 中文口语里的高频二元片段，避免“可以 / 怎么 / 这个”之类的词单独触发召回。
  '你可', '可以', '什么', '怎么', '这个', '那个', '我们', '你们', '他们',
  '请问', '是否', '能否', '如何', '一下', '帮我', '我想', '需要', '应该',
  '还是', '或者', '就是', '不是', '没有', '有没', '一个', '一些', '之类',
  '的话', '可以吗', '码吗', '嘛吗',
  // 英文常见虚词。
  'a', 'an', 'and', 'are', 'can', 'could', 'do', 'does', 'for', 'how',
  'i', 'is', 'of', 'or', 'please', 'the', 'to', 'what', 'with', 'you',
]);
const MIN_LEXICAL_COVERAGE = 0.34;
const SEMANTIC_RELEVANCE_THRESHOLD = 0.68;

function meaningfulQueryTerms(query: string): string[] {
  return [...new Set(tokenizeForSearch(query).filter((term) => !QUERY_STOP_TOKENS.has(term)))];
}

function lexicalMatch(queryTerms: string[], text: string): { matched: number; coverage: number } {
  if (queryTerms.length === 0) return { matched: 0, coverage: 0 };
  const documentTokens = new Set(tokenizeForSearch(text));
  let matched = 0;
  for (const term of queryTerms) {
    if (documentTokens.has(term)) matched += 1;
  }
  return { matched, coverage: matched / queryTerms.length };
}

export class KnowledgeService {
  private readonly repo: KnowledgeRepository;
  private readonly settings: SettingsService;
  private readonly embeddings: EmbeddingService;

  constructor(db: HarnessDb) {
    this.repo = new KnowledgeRepository(db);
    this.settings = new SettingsService(db);
    this.embeddings = new EmbeddingService(db);
  }

  listBases(): KnowledgeBaseRow[] {
    return this.repo.listBases();
  }

  createBase(input: CreateKnowledgeBaseInput): KnowledgeBaseRow {
    return this.repo.createBase(input);
  }

  removeBase(id: string): void {
    if (!this.repo.removeBase(id)) throw new HttpError(404, '知识库不存在');
  }

  listDocuments(baseId: string): KnowledgeDocumentRow[] {
    if (!this.repo.findBase(baseId)) throw new HttpError(404, '知识库不存在');
    return this.repo.listDocuments(baseId);
  }

  /* ------------------------------- Embedding ------------------------------- */

  getEmbeddingConfig(): EmbeddingConfig | null {
    return this.embeddings.getConfig();
  }

  getEmbeddingStatus(): EmbeddingStatus {
    return this.embeddings.getStatus();
  }

  setEmbeddingSettings(input: { modelId: string | null; weight?: number }): EmbeddingStatus {
    return this.embeddings.setSettings(input);
  }

  private async embedTexts(texts: string[]): Promise<number[][] | null> {
    return this.embeddings.embedTexts(texts);
  }

  /** 对文档做向量化；没有配置 embedding 模型时跳过（BM25 仍可用） */
  async indexDocument(documentId: string): Promise<{ status: string; embeddedChunks: number; error?: string }> {
    const document = this.repo.findDocument(documentId);
    if (!document) throw new HttpError(404, '文档不存在');
    const chunks = this.repo.listChunksOfDocument(documentId);
    if (chunks.length === 0) {
      this.repo.setDocumentIndexStatus(documentId, 'ready', null);
      return { status: 'ready', embeddedChunks: 0 };
    }
    if (!this.getEmbeddingConfig()) {
      this.repo.setDocumentIndexStatus(documentId, 'ready', null);
      return { status: 'ready', embeddedChunks: 0 };
    }
    try {
      const vectors = await this.embedTexts(chunks.map((chunk) => chunk.content));
      if (!vectors) throw new Error('Embedding 服务不可用');
      this.repo.updateChunkEmbeddings(chunks.map((chunk, index) => ({ chunkId: chunk.id, embedding: vectors[index] ?? null })));
      this.repo.setDocumentIndexStatus(documentId, 'embedded', null);
      return { status: 'embedded', embeddedChunks: chunks.filter((_, index) => vectors[index]).length };
    } catch (error) {
      const message = errorMessage(error);
      this.repo.setDocumentIndexStatus(documentId, 'failed', message);
      return { status: 'failed', embeddedChunks: 0, error: message };
    }
  }

  /* ------------------------------- Documents ------------------------------- */

  async createDocument(baseId: string, input: CreateKnowledgeDocumentInput): Promise<KnowledgeDocumentRow> {
    if (!this.repo.findBase(baseId)) throw new HttpError(404, '知识库不存在');
    const chunks = chunkText(input.content).map((content) => ({ content, tokens: estimateTokens(content) }));
    if (chunks.length === 0) throw new HttpError(400, '文档内容为空');
    const document = this.repo.createDocument(
      baseId,
      { title: input.title, content: input.content, source: input.source ?? 'manual' },
      chunks,
    );
    await this.indexDocument(document.id);
    return this.repo.findDocument(document.id)!;
  }

  async updateDocument(id: string, patch: { title?: string; content?: string }): Promise<KnowledgeDocumentRow> {
    const existing = this.repo.findDocument(id);
    if (!existing) throw new HttpError(404, '文档不存在');
    this.repo.updateDocument(id, patch);
    if (patch.content !== undefined && patch.content !== existing.content) {
      const chunks = chunkText(patch.content).map((content) => ({ content, tokens: estimateTokens(content) }));
      this.repo.replaceDocumentChunks(id, chunks);
      await this.indexDocument(id);
    }
    return this.repo.findDocument(id)!;
  }

  async reindexDocument(id: string): Promise<KnowledgeDocumentRow> {
    const existing = this.repo.findDocument(id);
    if (!existing) throw new HttpError(404, '文档不存在');
    const chunks = chunkText(existing.content).map((content) => ({ content, tokens: estimateTokens(content) }));
    this.repo.replaceDocumentChunks(id, chunks);
    await this.indexDocument(id);
    return this.repo.findDocument(id)!;
  }

  removeDocument(id: string): void {
    if (!this.repo.removeDocument(id)) throw new HttpError(404, '文档不存在');
  }

  /* --------------------------------- Search -------------------------------- */

  async search(
    query: string,
    baseIds?: string | string[],
    limit = 5,
    weightOverride?: number,
  ): Promise<KnowledgeSearchHit[]> {
    const ids = Array.isArray(baseIds) ? baseIds : baseIds ? [baseIds] : undefined;
    const chunks = this.repo.listAllChunks(ids);
    if (chunks.length === 0 || !query.trim()) return [];

    const queryTerms = meaningfulQueryTerms(query);
    if (queryTerms.length === 0) return [];

    const docs = chunks.map((chunk) => ({ id: chunk.id, text: `${chunk.title} ${chunk.content}` }));
    const ranked = bm25Rank(docs, queryTerms.join(' '), Math.max(limit * 3, 15));
    const byId = new Map(chunks.map((chunk) => [chunk.id, chunk]));
    const bm25ById = new Map(ranked.map((hit) => [hit.id, hit.score]));
    const bm25Max = Math.max(...ranked.map((hit) => hit.score), 1);

    const weight = Math.max(0, Math.min(1, weightOverride ?? this.settings.getHybridWeight()));
    const embeddedChunks = chunks.filter((chunk) => Array.isArray(chunk.embedding) && chunk.embedding.length > 0);
    let queryVector: number[] | null = null;
    if (weight > 0 && embeddedChunks.length > 0) {
      try {
        const vectors = await this.embedTexts([query]);
        queryVector = vectors?.[0] ?? null;
      } catch {
        queryVector = null;
      }
    }

    if (!queryVector) {
      const results: KnowledgeSearchHit[] = [];
      for (const hit of ranked) {
        const chunk = byId.get(hit.id);
        if (!chunk) continue;
        const lexical = lexicalMatch(queryTerms, `${chunk.title} ${chunk.content}`);
        if (lexical.matched === 0 || lexical.coverage < MIN_LEXICAL_COVERAGE) continue;
        results.push({
          id: chunk.id,
          documentId: chunk.documentId,
          title: chunk.title,
          content: chunk.content,
          score: hit.score,
          mode: 'bm25',
        });
        if (results.length >= limit) break;
      }
      return results;
    }

    const hybrid: KnowledgeSearchHit[] = [];
    for (const chunk of chunks) {
      const lexical = lexicalMatch(queryTerms, `${chunk.title} ${chunk.content}`);
      const lexicalRelevant = lexical.matched > 0 && lexical.coverage >= MIN_LEXICAL_COVERAGE;
      const bm25Normalized = (bm25ById.get(chunk.id) ?? 0) / bm25Max;
      const vectorScore = chunk.embedding ? Math.max(0, cosineSimilarity(queryVector, chunk.embedding)) : 0;
      const semanticRelevant = vectorScore >= SEMANTIC_RELEVANCE_THRESHOLD;
      if (!lexicalRelevant && !semanticRelevant) continue;
      const score = (1 - weight) * bm25Normalized + weight * vectorScore;
      if (score <= 0) continue;
      hybrid.push({
        id: chunk.id,
        documentId: chunk.documentId,
        title: chunk.title,
        content: chunk.content,
        score,
        mode: 'hybrid',
      });
    }
    hybrid.sort((a, b) => b.score - a.score);
    return hybrid.slice(0, limit);
  }

  /** 生成一个知识库的速览（供 @kb:<id> 引用注入） */
  getBaseDigest(baseId: string, maxChars = 4000): string {
    const base = this.repo.findBase(baseId);
    if (!base) return '';
    const chunks = this.repo.listAllChunks([baseId]).slice(0, 20);
    const text = chunks.map((chunk) => `《${chunk.title}》\n${chunk.content}`).join('\n\n');
    return text.length > maxChars ? `${text.slice(0, maxChars)}\n…（已截断）` : text;
  }

  /** 生成注入系统提示词的记忆块，按 token 预算截断 */
  buildContextBlock(hits: KnowledgeSearchHit[], maxTokens = 1000): { block: string; usedTokens: number } {
    if (hits.length === 0) return { block: '', usedTokens: 0 };
    const parts: string[] = [];
    let used = 0;
    for (let index = 0; index < hits.length; index += 1) {
      const hit = hits[index];
      const entry = `[${index + 1}] 《${hit.title}》\n${hit.content}`;
      const entryTokens = estimateTokens(entry) + 2;
      if (used + entryTokens > maxTokens) {
        const remaining = maxTokens - used;
        if (remaining > 40) {
          parts.push(truncateToTokens(entry, remaining));
          used += remaining;
        }
        break;
      }
      parts.push(entry);
      used += entryTokens;
    }
    return { block: parts.join('\n---\n'), usedTokens: used };
  }
}
