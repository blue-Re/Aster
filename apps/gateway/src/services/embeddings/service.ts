import type { HarnessDb } from '@agent-harness/db';
import { ModelRepository } from '../../repositories/models.js';
import { normalizeBaseUrl } from '../../providers/openai-compatible.js';
import { HttpError, errorMessage } from '../../runtime/errors.js';
import { getModelSecret } from '../../runtime/secrets/index.js';
import { SettingsService } from '../settings/service.js';

export type EmbeddingConfig = {
  modelId: string;
  modelName: string;
  baseUrl: string | null;
  apiKeyEnv: string | null;
  apiKey: string | null;
};

export type EmbeddingStatus = {
  configured: boolean;
  modelId: string | null;
  modelName: string | null;
  weight: number;
};

const EMBEDDING_BATCH = 32;

export function cosineSimilarity(a: number[], b: number[]): number {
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

export async function requestEmbeddings(config: EmbeddingConfig, inputs: string[]): Promise<number[][]> {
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

/** 全局 Embedding 配置：知识库与记忆共用同一组模型设置。 */
export class EmbeddingService {
  private readonly models: ModelRepository;
  private readonly settings: SettingsService;

  constructor(private readonly db: HarnessDb) {
    this.models = new ModelRepository(db);
    this.settings = new SettingsService(db);
  }

  getConfig(): EmbeddingConfig | null {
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

  getStatus(): EmbeddingStatus {
    const config = this.getConfig();
    return {
      configured: Boolean(config),
      modelId: config?.modelId ?? null,
      modelName: config?.modelName ?? null,
      weight: this.settings.getHybridWeight(),
    };
  }

  setSettings(input: { modelId: string | null; weight?: number }): EmbeddingStatus {
    const previousModelId = this.settings.getEmbeddingModelId();
    if (input.modelId) {
      const model = this.models.findById(input.modelId);
      if (!model) throw new HttpError(400, '选择的 Embedding 模型不存在');
      this.settings.set('embedding_model_id', model.id);
    } else {
      this.settings.delete('embedding_model_id');
    }
    if ((previousModelId ?? null) !== input.modelId) {
      // 不同 Embedding 模型的向量空间不兼容，切换时清空记忆缓存向量，下次召回自动重算。
      this.db.prepare('UPDATE memories SET embedding = NULL').run();
    }
    if (typeof input.weight === 'number') {
      this.settings.set('hybrid_weight', String(Math.max(0, Math.min(1, input.weight))));
    }
    return this.getStatus();
  }

  getHybridWeight(): number {
    return this.settings.getHybridWeight();
  }

  async embedTexts(texts: string[]): Promise<number[][] | null> {
    const config = this.getConfig();
    if (!config) return null;
    const vectors: number[][] = [];
    for (let offset = 0; offset < texts.length; offset += EMBEDDING_BATCH) {
      const batch = texts.slice(offset, offset + EMBEDDING_BATCH);
      vectors.push(...(await requestEmbeddings(config, batch)));
    }
    return vectors;
  }
}
