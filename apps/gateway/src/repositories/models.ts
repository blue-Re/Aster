import { randomUUID } from 'node:crypto';
import type { HarnessDb } from '@aster/db';
import type { CreateModelInput, ReasoningLevel, UpdateModelInput } from '@aster/contracts';

const DEFAULT_REASONING_EFFORTS: ReasoningLevel[] = ['none', 'low', 'medium', 'high'];
const REASONING_LEVELS = new Set<ReasoningLevel>(['none', 'on', 'low', 'medium', 'high']);

export type ModelRow = {
  id: string;
  name: string;
  description: string;
  provider: 'mock' | 'openai_compatible';
  modelName: string;
  baseUrl: string | null;
  apiKeyEnv: string | null;
  contextWindow: number;
  maxOutputTokens: number;
  temperature: number;
  capabilities: string[];
  reasoningEfforts: ReasoningLevel[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

type RawModel = {
  id: string;
  name: string;
  description: string;
  provider: string;
  model_name: string;
  base_url: string | null;
  api_key_env: string | null;
  context_window: number;
  max_output_tokens: number;
  temperature: number;
  capabilities: string | null;
  reasoning_efforts: string | null;
  enabled: number;
  created_at: string;
  updated_at: string;
};

function parseCapabilities(raw: string | null): string[] {
  if (!raw) return ['tools'];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    // 损坏数据按默认处理
  }
  return ['tools'];
}

function normalizeReasoningEfforts(values: unknown): ReasoningLevel[] | null {
  if (!Array.isArray(values)) return null;
  const result: ReasoningLevel[] = [];
  for (const value of values) {
    if (typeof value !== 'string' || !REASONING_LEVELS.has(value as ReasoningLevel)) continue;
    const level = value as ReasoningLevel;
    if (!result.includes(level)) result.push(level);
  }
  return result;
}

function parseReasoningEfforts(raw: string | null, capabilities: string[]): ReasoningLevel[] {
  if (raw === null || raw === undefined) {
    return capabilities.includes('reasoning') ? [...DEFAULT_REASONING_EFFORTS] : [];
  }
  try {
    const parsed = normalizeReasoningEfforts(JSON.parse(raw));
    if (parsed) return parsed;
  } catch {
    // 损坏数据按能力标签的默认档位处理
  }
  return capabilities.includes('reasoning') ? [...DEFAULT_REASONING_EFFORTS] : [];
}

function mapModel(row: RawModel): ModelRow {
  const capabilities = parseCapabilities(row.capabilities);
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    provider: row.provider === 'mock' ? 'mock' : 'openai_compatible',
    modelName: row.model_name,
    baseUrl: row.base_url,
    apiKeyEnv: row.api_key_env,
    contextWindow: row.context_window,
    maxOutputTokens: row.max_output_tokens,
    temperature: row.temperature,
    capabilities,
    reasoningEfforts: parseReasoningEfforts(row.reasoning_efforts, capabilities),
    enabled: Boolean(row.enabled),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class ModelRepository {
  constructor(private readonly db: HarnessDb) {}

  list(): ModelRow[] {
    const rows = this.db.prepare('SELECT * FROM models ORDER BY created_at DESC').all() as unknown as RawModel[];
    return rows.map(mapModel);
  }

  findById(id: string): ModelRow | null {
    const row = this.db.prepare('SELECT * FROM models WHERE id = ?').get(id) as unknown as RawModel | undefined;
    return row ? mapModel(row) : null;
  }

  create(input: CreateModelInput): ModelRow {
    const id = `model_${randomUUID()}`;
    const now = new Date().toISOString();
    const capabilities = input.capabilities ?? ['tools'];
    const reasoningEfforts =
      normalizeReasoningEfforts(input.reasoningEfforts) ??
      (capabilities.includes('reasoning') ? [...DEFAULT_REASONING_EFFORTS] : []);
    this.db
      .prepare(
        `INSERT INTO models (id, name, description, provider, model_name, base_url, api_key_env, context_window, max_output_tokens, temperature, capabilities, reasoning_efforts, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.description ?? '',
        input.providerType ?? 'openai_compatible',
        input.modelName,
        input.baseUrl ?? null,
        input.apiKeyEnv ?? null,
        input.contextWindow ?? 16384,
        input.maxOutputTokens ?? 2048,
        input.temperature ?? 0.3,
        JSON.stringify(capabilities),
        JSON.stringify(reasoningEfforts),
        now,
        now,
      );
    return this.findById(id)!;
  }

  update(id: string, patch: UpdateModelInput): ModelRow | null {
    const existing = this.findById(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    const capabilities = patch.capabilities ?? existing.capabilities;
    let reasoningEfforts =
      normalizeReasoningEfforts(patch.reasoningEfforts) ?? existing.reasoningEfforts;
    if (
      patch.reasoningEfforts === undefined &&
      patch.capabilities?.includes('reasoning') &&
      reasoningEfforts.length === 0
    ) {
      reasoningEfforts = [...DEFAULT_REASONING_EFFORTS];
    }
    this.db
      .prepare(
        `UPDATE models SET name = ?, description = ?, provider = ?, model_name = ?, base_url = ?, api_key_env = ?,
           context_window = ?, max_output_tokens = ?, temperature = ?, capabilities = ?, reasoning_efforts = ?, enabled = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name ?? existing.name,
        patch.description ?? existing.description,
        patch.providerType ?? existing.provider,
        patch.modelName ?? existing.modelName,
        patch.baseUrl !== undefined ? patch.baseUrl : existing.baseUrl,
        patch.apiKeyEnv !== undefined ? patch.apiKeyEnv : existing.apiKeyEnv,
        patch.contextWindow ?? existing.contextWindow,
        patch.maxOutputTokens ?? existing.maxOutputTokens,
        patch.temperature ?? existing.temperature,
        JSON.stringify(capabilities),
        JSON.stringify(reasoningEfforts),
        (patch.enabled ?? existing.enabled) ? 1 : 0,
        now,
        id,
      );
    return this.findById(id);
  }

  remove(id: string): boolean {
    const result = this.db.prepare('DELETE FROM models WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  countAgentsUsing(id: string): number {
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM agents WHERE model_id = ?').get(id) as unknown as {
      count: number;
    };
    return row.count;
  }
}
