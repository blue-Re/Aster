import { randomUUID } from 'node:crypto';
import type { HarnessDb } from '@agent-harness/db';
import type { CreateAgentInput, UpdateAgentInput } from '@agent-harness/contracts';

export type AgentRow = {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  maxSteps: number;
  modelId: string;
  toolNames: string[];
  memoryScope: string;
  knowledgeBaseIds: string[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

type RawAgent = {
  id: string;
  name: string;
  description: string;
  system_prompt: string;
  max_steps: number;
  model_id: string;
  tool_names: string;
  memory_scope: string;
  knowledge_base_ids: string;
  enabled: number;
  created_at: string;
  updated_at: string;
};

function parseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    // 损坏数据按空数组处理
  }
  return [];
}

function mapAgent(row: RawAgent): AgentRow {
  const toolNames = parseStringArray(row.tool_names);
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    systemPrompt: row.system_prompt,
    maxSteps: row.max_steps,
    modelId: row.model_id,
    toolNames,
    memoryScope: row.memory_scope,
    knowledgeBaseIds: parseStringArray(row.knowledge_base_ids),
    enabled: Boolean(row.enabled),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class AgentRepository {
  constructor(private readonly db: HarnessDb) {}

  list(): AgentRow[] {
    const rows = this.db.prepare('SELECT * FROM agents ORDER BY created_at ASC').all() as unknown as RawAgent[];
    return rows.map(mapAgent);
  }

  findById(id: string): AgentRow | null {
    const row = this.db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as unknown as RawAgent | undefined;
    return row ? mapAgent(row) : null;
  }

  create(input: CreateAgentInput): AgentRow {
    const id = `agent_${randomUUID()}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO agents (id, name, description, system_prompt, max_steps, model_id, tool_names, memory_scope, knowledge_base_ids, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.description ?? '',
        input.systemPrompt,
        input.maxSteps ?? 8,
        input.modelId,
        JSON.stringify(input.toolNames ?? []),
        input.memoryScope ?? 'default',
        JSON.stringify(input.knowledgeBaseIds ?? []),
        now,
        now,
      );
    return this.findById(id)!;
  }

  update(id: string, patch: UpdateAgentInput): AgentRow | null {
    const existing = this.findById(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE agents SET name = ?, description = ?, system_prompt = ?, max_steps = ?, model_id = ?,
           tool_names = ?, memory_scope = ?, knowledge_base_ids = ?, enabled = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name ?? existing.name,
        patch.description ?? existing.description,
        patch.systemPrompt ?? existing.systemPrompt,
        patch.maxSteps ?? existing.maxSteps,
        patch.modelId ?? existing.modelId,
        JSON.stringify(patch.toolNames ?? existing.toolNames),
        patch.memoryScope ?? existing.memoryScope,
        JSON.stringify(patch.knowledgeBaseIds ?? existing.knowledgeBaseIds),
        (patch.enabled ?? existing.enabled) ? 1 : 0,
        now,
        id,
      );
    return this.findById(id);
  }

  remove(id: string): boolean {
    const result = this.db.prepare('DELETE FROM agents WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }
}
