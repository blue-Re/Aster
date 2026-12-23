import { randomUUID } from 'node:crypto';
import type { HarnessDb } from '@agent-harness/db';

export type RunStatus = 'running' | 'waiting_approval' | 'succeeded' | 'failed' | 'cancelled';

export type RunUsage = { promptTokens?: number; completionTokens?: number };

export type RunRow = {
  id: string;
  conversationId: string | null;
  agentId: string | null;
  modelId: string | null;
  /** 子 agent 运行：指向发起它的主 run */
  parentRunId: string | null;
  status: RunStatus;
  input: string;
  output: string | null;
  error: string | null;
  steps: unknown[];
  usage: RunUsage | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
};

type RawRun = {
  id: string;
  conversation_id: string | null;
  agent_id: string | null;
  model_id: string | null;
  parent_run_id?: string | null;
  status: string;
  input: string;
  output: string | null;
  error: string | null;
  steps: string;
  usage: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
};

function parseJson(value: string | null, fallback: unknown): unknown {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function mapRun(row: RawRun): RunRow {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    agentId: row.agent_id,
    modelId: row.model_id,
    parentRunId: row.parent_run_id ?? null,
    status: row.status as RunStatus,
    input: row.input,
    output: row.output,
    error: row.error,
    steps: (parseJson(row.steps, []) as unknown[]) ?? [],
    usage: parseJson(row.usage, null) as RunUsage | null,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    createdAt: row.created_at,
  };
}

export class RunRepository {
  constructor(private readonly db: HarnessDb) {}

  create(input: {
    conversationId: string | null;
    agentId: string;
    modelId: string;
    input: string;
    parentRunId?: string | null;
  }): RunRow {
    const id = `run_${randomUUID()}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO runs (id, conversation_id, agent_id, model_id, parent_run_id, status, input, output, error, steps, usage, started_at, completed_at, created_at)
         VALUES (?, ?, ?, ?, ?, 'running', ?, NULL, NULL, '[]', NULL, ?, NULL, ?)`,
      )
      .run(
        id,
        input.conversationId,
        input.agentId,
        input.modelId,
        input.parentRunId ?? null,
        input.input,
        now,
        now,
      );
    return this.findById(id)!;
  }

  update(
    id: string,
    patch: {
      status?: RunStatus;
      output?: string | null;
      error?: string | null;
      steps?: unknown[];
      usage?: RunUsage | null;
      completedAt?: string | null;
    },
  ): RunRow | null {
    const existing = this.findById(id);
    if (!existing) return null;
    this.db
      .prepare('UPDATE runs SET status = ?, output = ?, error = ?, steps = ?, usage = ?, completed_at = ? WHERE id = ?')
      .run(
        patch.status ?? existing.status,
        patch.output !== undefined ? patch.output : existing.output,
        patch.error !== undefined ? patch.error : existing.error,
        JSON.stringify(patch.steps ?? existing.steps),
        patch.usage !== undefined ? (patch.usage ? JSON.stringify(patch.usage) : null) : existing.usage ? JSON.stringify(existing.usage) : null,
        patch.completedAt !== undefined ? patch.completedAt : existing.completedAt,
        id,
      );
    return this.findById(id);
  }

  findById(id: string): RunRow | null {
    const row = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(id) as unknown as RawRun | undefined;
    return row ? mapRun(row) : null;
  }

  list(options: { conversationId?: string; agentId?: string; parentRunId?: string; limit?: number } = {}): RunRow[] {
    const conditions: string[] = [];
    const params: Array<string | number> = [];
    if (options.conversationId) {
      conditions.push('conversation_id = ?');
      params.push(options.conversationId);
    }
    if (options.agentId) {
      conditions.push('agent_id = ?');
      params.push(options.agentId);
    }
    if (options.parentRunId) {
      conditions.push('parent_run_id = ?');
      params.push(options.parentRunId);
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
    const rows = this.db
      .prepare(`SELECT * FROM runs ${where} ORDER BY created_at DESC LIMIT ${limit}`)
      .all(...params) as unknown as RawRun[];
    return rows.map(mapRun);
  }

  count(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM runs').get() as unknown as { count: number };
    return row.count;
  }
}
