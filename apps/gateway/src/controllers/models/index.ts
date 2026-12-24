import type { Context } from 'koa';
import {
  createModelSchema,
  modelProbeSchema,
  modelSecretSchema,
  updateModelSchema,
  type ReasoningLevel,
} from '@aster/contracts';
import { config } from '../../config/index.js';
import { getDb } from '../../db.js';
import { ModelRepository } from '../../repositories/models.js';
import { errorMessage } from '../../runtime/errors.js';
import { normalizeBaseUrl, providerErrorFromResponse } from '../../providers/openai-compatible.js';
import {
  mapOllamaCapabilities,
  normalizeOllamaReasoningEfforts,
} from '../../providers/ollama.js';
import {
  deleteModelSecret,
  getModelSecret,
  listModelSecretIds,
  setModelSecret,
} from '../../runtime/secrets/index.js';

export type DiscoveredModel = {
  id: string;
  size?: number;
  capabilities?: string[];
  contextWindow?: number;
  reasoningEfforts?: ReasoningLevel[];
};

async function discoverOllamaModels(): Promise<{ reachable: boolean; items: DiscoveredModel[] }> {
  let payload: any;
  try {
    const response = await fetch(`${config.ollamaBaseUrl}/api/tags`, { signal: AbortSignal.timeout(2000) });
    if (!response.ok) return { reachable: false, items: [] };
    payload = await response.json();
  } catch {
    return { reachable: false, items: [] };
  }

  const models: any[] = Array.isArray(payload?.models) ? payload.models : [];
  const items = await Promise.all(
    models
      .filter((model) => typeof model?.name === 'string' && model.name)
      .map(async (model): Promise<DiscoveredModel> => {
        let contextWindow: number | undefined;
        let showCapabilities: unknown[] = [];
        let thinkingMetadata: unknown;
        try {
          const show = await fetch(`${config.ollamaBaseUrl}/api/show`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: model.name }),
            signal: AbortSignal.timeout(1500),
          });
          if (show.ok) {
            const info = (await show.json()) as any;
            if (Array.isArray(info?.capabilities)) showCapabilities = info.capabilities;
            thinkingMetadata = info?.thinking;
            const modelInfo = info?.model_info ?? {};
            for (const [key, value] of Object.entries(modelInfo)) {
              if (key.endsWith('.context_length') && typeof value === 'number' && value >= 1024) {
                contextWindow = value;
                break;
              }
            }
          }
        } catch {
          // 拿不到上下文长度就留空
        }
        const rawCapabilities = [
          ...(Array.isArray(model.capabilities) ? model.capabilities : []),
          ...showCapabilities,
        ];
        const capabilities = mapOllamaCapabilities(rawCapabilities, thinkingMetadata);
        const reasoningEfforts = normalizeOllamaReasoningEfforts(thinkingMetadata, rawCapabilities);
        return {
          id: model.name,
          size: typeof model.size === 'number' ? model.size : undefined,
          capabilities,
          contextWindow,
          ...(capabilities.includes('reasoning') ? { reasoningEfforts } : {}),
        };
      }),
  );
  return { reachable: true, items };
}

function resolveProbeKey(payload: {
  apiKey?: string;
  apiKeyEnv?: string | null;
  modelId?: string;
}): string | undefined {
  if (payload.apiKey && payload.apiKey.trim()) return payload.apiKey.trim();
  if (payload.modelId) {
    const stored = getModelSecret(payload.modelId);
    if (stored) return stored;
  }
  if (payload.apiKeyEnv) return process.env[payload.apiKeyEnv] || undefined;
  return undefined;
}

function describeHttpFailure(status: number, detail: string): string {
  if (status === 401 || status === 403) return 'API Key 无效或没有权限';
  if (status === 404) return '模型不存在，或 Base URL 路径不正确';
  if (status === 429) return '请求过于频繁或额度不足';
  if (status >= 500) return `模型服务暂时不可用（HTTP ${status}）`;
  const snippet = detail.replace(/\s+/g, ' ').trim();
  return snippet ? `连接失败（HTTP ${status}）：${snippet.slice(0, 160)}` : `连接失败（HTTP ${status}）`;
}

export type ModelProbeResult = {
  ok: boolean;
  latencyMs?: number;
  message: string;
  category?: string;
  code?: string | null;
  httpStatus?: number;
  retryable?: boolean;
  retryAfterMs?: number | null;
  hint?: string;
};

async function probeModel(payload: {
  providerType?: string;
  modelName?: string;
  baseUrl?: string | null;
  apiKey?: string;
  apiKeyEnv?: string | null;
  modelId?: string;
}): Promise<ModelProbeResult> {
  if (payload.providerType === 'mock') {
    return { ok: true, latencyMs: 0, message: '离线诊断模型（mock）无需连接' };
  }
  const baseUrl = String(payload.baseUrl ?? '').trim();
  const modelName = String(payload.modelName ?? '').trim();
  if (!baseUrl || !modelName) {
    return {
      ok: false,
      message: '请先填写 Base URL 和模型名称',
      category: 'invalid_request',
      retryable: false,
    };
  }
  const apiKey = resolveProbeKey(payload);
  const startedAt = Date.now();
  try {
    const response = await fetch(`${normalizeBaseUrl(baseUrl)}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: modelName,
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 8,
        stream: false,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const latencyMs = Date.now() - startedAt;
    if (!response.ok) {
      const text = (await response.text().catch(() => '')).slice(0, 500);
      const classified = providerErrorFromResponse(response.status, text, response.headers);
      return {
        ok: false,
        latencyMs,
        message: classified.message,
        category: classified.category,
        code: classified.code,
        httpStatus: response.status,
        retryable: classified.retryable,
        retryAfterMs: classified.retryAfterMs,
      };
    }
    let body: any = null;
    try {
      body = await response.json();
    } catch {
      return {
        ok: false,
        latencyMs,
        message: '服务返回 200，但响应不是合法 JSON；请检查 Base URL 是否指向 OpenAI-compatible 接口',
        category: 'protocol',
        code: 'invalid_json',
        httpStatus: response.status,
        retryable: false,
      };
    }
    if (!Array.isArray(body?.choices) || body.choices.length === 0) {
      return {
        ok: false,
        latencyMs,
        message: '服务返回 200，但缺少 choices；请确认模型名和 OpenAI-compatible 协议',
        category: 'protocol',
        code: 'invalid_chat_response',
        httpStatus: response.status,
        retryable: false,
      };
    }
    return { ok: true, latencyMs, message: `连接成功（${latencyMs} ms）`, category: 'ok' };
  } catch (error) {
    const timeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    return {
      ok: false,
      message: timeout
        ? '连接超时（20 秒），请检查 Base URL 与网络'
        : `无法连接模型服务：${errorMessage(error)}`,
      category: timeout ? 'timeout' : 'network',
      code: timeout ? 'probe_timeout' : 'network_error',
      retryable: true,
    };
  }
}

export class ModelController {
  private readonly repository = new ModelRepository(getDb());

  async list(ctx: Context) {
    ctx.body = { items: this.repository.list() };
  }

  /** 本机 Ollama 模型发现 */
  async discover(ctx: Context) {
    ctx.body = await discoverOllamaModels();
  }

  /** 云端 / 自定义 OpenAI-compatible 端点的 /models 列表 */
  async discoverRemote(ctx: Context) {
    const parsed = modelProbeSchema.safeParse(ctx.request.body ?? {});
    if (!parsed.success) ctx.throw(400, parsed.error.message);
    const baseUrl = String(parsed.data.baseUrl ?? '').trim();
    if (!baseUrl) {
      ctx.body = { reachable: false, items: [], message: '请先填写 Base URL' };
      return;
    }
    const apiKey = resolveProbeKey(parsed.data);
    try {
      const response = await fetch(`${normalizeBaseUrl(baseUrl)}/models`, {
        headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        const text = (await response.text().catch(() => '')).slice(0, 300);
        ctx.body = { reachable: false, items: [], message: describeHttpFailure(response.status, text) };
        return;
      }
      const payload = (await response.json()) as any;
      const list: any[] = Array.isArray(payload?.data)
        ? payload.data
        : Array.isArray(payload?.models)
          ? payload.models
          : [];
      const items = list
        .map((item) => ({
          id: String(item?.id ?? item?.name ?? '').trim(),
        }))
        .filter((item) => item.id)
        .slice(0, 200);
      ctx.body = { reachable: true, items };
    } catch (error) {
      const timeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      ctx.body = {
        reachable: false,
        items: [],
        message: timeout ? '连接超时（10 秒）' : `无法连接模型服务：${errorMessage(error)}`,
      };
    }
  }

  /** 一键连接测试 */
  async test(ctx: Context) {
    const parsed = modelProbeSchema.safeParse(ctx.request.body ?? {});
    if (!parsed.success) ctx.throw(400, parsed.error.message);
    ctx.body = await probeModel(parsed.data);
  }

  async create(ctx: Context) {
    const result = createModelSchema.safeParse(ctx.request.body);
    if (!result.success) ctx.throw(400, result.error.message);
    ctx.status = 201;
    ctx.body = this.repository.create(result.data);
  }

  async update(ctx: Context) {
    const result = updateModelSchema.safeParse(ctx.request.body);
    if (!result.success) ctx.throw(400, result.error.message);
    const updated = this.repository.update(ctx.params.id, result.data);
    if (!updated) ctx.throw(404, '模型不存在');
    ctx.body = updated;
  }

  async remove(ctx: Context) {
    const model = this.repository.findById(ctx.params.id);
    if (!model) ctx.throw(404, '模型不存在');
    const using = this.repository.countAgentsUsing(ctx.params.id);
    if (using > 0) ctx.throw(409, `还有 ${using} 个 Agent 正在使用该模型，请先切换它们`);
    this.repository.remove(ctx.params.id);
    deleteModelSecret(ctx.params.id);
    ctx.status = 204;
  }

  /** 已保存密钥的模型 id 列表（绝不返回密钥内容） */
  async secretIds(ctx: Context) {
    ctx.body = { items: listModelSecretIds() };
  }

  async setSecret(ctx: Context) {
    const model = this.repository.findById(ctx.params.id);
    if (!model) ctx.throw(404, '模型不存在');
    const parsed = modelSecretSchema.safeParse(ctx.request.body);
    if (!parsed.success) ctx.throw(400, parsed.error.message);
    setModelSecret(ctx.params.id, parsed.data.apiKey.trim());
    ctx.body = { ok: true };
  }

  async deleteSecret(ctx: Context) {
    deleteModelSecret(ctx.params.id);
    ctx.status = 204;
  }
}
