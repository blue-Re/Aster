import type { HarnessDb } from '@agent-harness/db';
import type { CreateKnowledgeBaseInput, CreateKnowledgeDocumentInput } from '@agent-harness/contracts';
import {
  KnowledgeRepository,
  type KnowledgeBaseRow,
  type KnowledgeDocumentRow,
} from '../../repositories/knowledge.js';
import { ModelRepository } from '../../repositories/models.js';
import { SettingsService } from '../settings/service.js';
import { bm25Rank } from '../../retrieval/bm25.js';
import { HttpError, errorMessage } from '../../runtime/errors.js';
import { estimateTokens, truncateToTokens } from '../../runtime/tokenizer.js';
import { chunkText } from './chunker.js';
import { normalizeBaseUrl } from '../../providers/openai-compatible.js';
import { getModelSecret } from '../../runtime/secrets/index.js';

export type KnowledgeSearchHit = {
  id: string;
  documentId: string;
  title: string;
  content: string;
  score: number;
  mode?: 'bm25' | 'hybrid';
};

export type EmbeddingConfig = {
  modelId: string;
  modelName: string;
  baseUrl: string | null;
  apiKeyEnv: string | null;
  apiKey: string | null;
};

const EMBEDDING_BATCH = 32;

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

async function requestEmbeddings(config: EmbeddingConfig, inputs: string[]): Promise<number[][]> {
  if (!config.baseUrl) throw new Error('Embedding 模型没有配置 Base URL');
  const base = normalizeBaseUrl(config.baseUrl);
  const apiKey = config.apiKey || (config.apiKeyEnv ? process.env[config.apiKeyEnv] : undefined);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
  };
  let response: Response;
  try {
    response = await fetch(`${base}/embeddings`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: config.modelName, input: inputs }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    throw new Error(`无法连接 Embedding 服务：${errorMessage(error)}`);
  }

  if (!response.ok) {
    // 兼容 Ollama 原生 /api/embed
    try {
      const url = new URL(base);
      url.pathname = `${url.pathname.replace(/\/v1\/?$/, '')}/api/embed`;
      const alt = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: config.modelName, input: inputs }),
        signal: AbortSignal.timeout(30_000),
      });
      if (alt.ok) {
        const data = (await alt.json()) as { embeddings?: number[][] };
        if (Array.isArray(data.embeddings) && data.embeddings.length === inputs.length) return data.embeddings;
      }
    } catch {
      // 继续抛出 OpenAI-compatible 的错误
    }
    const detail = await response.text().catch(() => '');
    throw new Error(`Embedding 服务返回 HTTP ${response.status}${detail ? `：${detail.slice(0, 140)}` : ''}`);
  }

  const data = (await response.json()) as { data?: Array<{ embedding?: number[]; index?: number }> };
  const list = Array.isArray(data.data) ? [...data.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)) : [];
  if (list.length !== inputs.length || list.some((item) => !Array.isArray(item.embedding))) {
    throw new Error('Embedding 响应格式不正确');
  }
  return list.map((item) => item.embedding as number[]);
}

export class KnowledgeService {
  private readonly repo: KnowledgeRepository;
  private readonly models: ModelRepository;
  private readonly settings: SettingsService;

  constructor(db: HarnessDb) {
    this.repo = new KnowledgeRepository(db);
    this.models = new ModelRepository(db);
    this.settings = new SettingsService(db);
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
    const modelId = this.settings.getEmbeddingModelId();
    if (!modelId) return null;
    const model = this.models.findById(modelId);
    if (!model) return null;
    return {
      modelId: model.id,
      modelName: model.modelName,
      baseUrl: model.baseUrl,
      apiKeyEnv: model.apiKeyEnv,
      apiKey: getModelSecret(model.id) ?? null,
    };
  }

  getEmbeddingStatus(): { configured: boolean; modelId: string | null; modelName: string | null; weight: number } {
    const config = this.getEmbeddingConfig();
    return {
      configured: Boolean(config),
      modelId: config?.modelId ?? null,
      modelName: config?.modelName ?? null,
      weight: this.settings.getHybridWeight(),
    };
  }

  setEmbeddingSettings(input: { modelId: string | null; weight?: number }): ReturnType<KnowledgeService['getEmbeddingStatus']> {
    if (input.modelId) {
      const model = this.models.findById(input.modelId);
      if (!model) throw new HttpError(400, '选择的 Embedding 模型不存在');
      this.settings.set('embedding_model_id', model.id);
    } else {
      this.settings.delete('embedding_model_id');
    }
    if (typeof input.weight === 'number') {
      this.settings.set('hybrid_weight', String(Math.max(0, Math.min(1, input.weight))));
    }
    return this.getEmbeddingStatus();
  }

  private async embedTexts(texts: string[]): Promise<number[][] | null> {
    const config = this.getEmbeddingConfig();
    if (!config) return null;
    const vectors: number[][] = [];
    for (let offset = 0; offset < texts.length; offset += EMBEDDING_BATCH) {
      const batch = texts.slice(offset, offset + EMBEDDING_BATCH);
      vectors.push(...(await requestEmbeddings(config, batch)));
    }
    return vectors;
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

    const docs = chunks.map((chunk) => ({ id: chunk.id, text: `${chunk.title} ${chunk.content}` }));
    const ranked = bm25Rank(docs, query, Math.max(limit * 3, 15));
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
      const bm25Normalized = (bm25ById.get(chunk.id) ?? 0) / bm25Max;
      const vectorScore = chunk.embedding ? Math.max(0, cosineSimilarity(queryVector, chunk.embedding)) : 0;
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
