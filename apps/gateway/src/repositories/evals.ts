import { randomUUID } from 'node:crypto';
import type { HarnessDb } from '@agent-harness/db';

export type EvalAssertion = {
  type: 'contains' | 'not_contains' | 'regex' | 'tool_used' | 'tool_not_used';
  value: string;
};

export type EvalCheck = {
  type: string;
  value: string;
  passed: boolean;
  detail?: string;
};

export type EvalCaseResult = {
  caseId: string;
  name: string;
  input: string;
  passed: boolean;
  status: string;
  output: string;
  error: string | null;
  checks: EvalCheck[];
  tools: string[];
  runId: string | null;
  conversationId: string | null;
  durationMs: number;
  usage?: { promptTokens?: number; completionTokens?: number } | null;
};

export type EvalSuiteRow = {
  id: string;
  name: string;
  description: string;
  caseCount: number;
  createdAt: string;
  updatedAt: string;
};

export type EvalCaseRow = {
  id: string;
  suiteId: string;
  name: string;
  input: string;
  agentId: string | null;
  modelId: string | null;
  workspaceId: string | null;
  assertions: EvalAssertion[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

export type EvalRunRow = {
  id: string;
  suiteId: string;
  status: string;
  total: number;
  passed: number;
  results: EvalCaseResult[];
  summary: string | null;
  startedAt: string;
  completedAt: string | null;
};

type RawSuite = {
  id: string;
  name: string;
  description: string;
  created_at: string;
  updated_at: string;
  case_count?: number;
};

type RawCase = {
  id: string;
  suite_id: string;
  name: string;
  input: string;
  agent_id: string | null;
  model_id: string | null;
  workspace_id: string | null;
  assertions: string;
  enabled: number;
  created_at: string;
  updated_at: string;
};

type RawRun = {
  id: string;
  suite_id: string;
  status: string;
  total: number;
  passed: number;
  results: string;
  summary: string | null;
  started_at: string;
  completed_at: string | null;
};

function parseArray<T>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function mapSuite(row: RawSuite): EvalSuiteRow {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    caseCount: row.case_count ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapCase(row: RawCase): EvalCaseRow {
  return {
    id: row.id,
    suiteId: row.suite_id,
    name: row.name,
    input: row.input,
    agentId: row.agent_id,
    modelId: row.model_id,
    workspaceId: row.workspace_id,
    assertions: parseArray<EvalAssertion>(row.assertions),
    enabled: Boolean(row.enabled),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapRun(row: RawRun): EvalRunRow {
  return {
    id: row.id,
    suiteId: row.suite_id,
    status: row.status,
    total: row.total,
    passed: row.passed,
    results: parseArray<EvalCaseResult>(row.results),
    summary: row.summary,
    startedAt: row.started_at,
    completedAt: row.completed_at,
  };
}

export type EvalCaseInput = {
  name: string;
  input: string;
  agentId?: string | null;
  modelId?: string | null;
  workspaceId?: string | null;
  assertions?: EvalAssertion[];
  enabled?: boolean;
};

export class EvalRepository {
  constructor(private readonly db: HarnessDb) {}

  listSuites(): EvalSuiteRow[] {
    const rows = this.db
      .prepare(
        `SELECT s.*, (SELECT COUNT(*) FROM eval_cases c WHERE c.suite_id = s.id) AS case_count
         FROM eval_suites s ORDER BY s.updated_at DESC`,
      )
      .all() as unknown as RawSuite[];
    return rows.map(mapSuite);
  }

  findSuite(id: string): EvalSuiteRow | null {
    const row = this.db
      .prepare(
        `SELECT s.*, (SELECT COUNT(*) FROM eval_cases c WHERE c.suite_id = s.id) AS case_count
         FROM eval_suites s WHERE s.id = ?`,
      )
      .get(id) as unknown as RawSuite | undefined;
    return row ? mapSuite(row) : null;
  }

  createSuite(input: { name: string; description?: string }): EvalSuiteRow {
    const id = `evals_${randomUUID()}`;
    const now = new Date().toISOString();
    this.db
      .prepare('INSERT INTO eval_suites (id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, input.name, input.description ?? '', now, now);
    return this.findSuite(id)!;
  }

  updateSuite(id: string, patch: { name?: string; description?: string }): EvalSuiteRow | null {
    const existing = this.findSuite(id);
    if (!existing) return null;
    this.db
      .prepare('UPDATE eval_suites SET name = ?, description = ?, updated_at = ? WHERE id = ?')
      .run(patch.name ?? existing.name, patch.description ?? existing.description, new Date().toISOString(), id);
    return this.findSuite(id);
  }

  removeSuite(id: string): boolean {
    const result = this.db.prepare('DELETE FROM eval_suites WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  listCases(suiteId: string): EvalCaseRow[] {
    const rows = this.db
      .prepare('SELECT * FROM eval_cases WHERE suite_id = ? ORDER BY created_at ASC')
      .all(suiteId) as unknown as RawCase[];
    return rows.map(mapCase);
  }

  findCase(id: string): EvalCaseRow | null {
    const row = this.db.prepare('SELECT * FROM eval_cases WHERE id = ?').get(id) as unknown as RawCase | undefined;
    return row ? mapCase(row) : null;
  }

  createCase(suiteId: string, input: EvalCaseInput): EvalCaseRow {
    const id = `evalc_${randomUUID()}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO eval_cases (id, suite_id, name, input, agent_id, model_id, workspace_id, assertions, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        suiteId,
        input.name,
        input.input,
        input.agentId ?? null,
        input.modelId ?? null,
        input.workspaceId ?? null,
        JSON.stringify(input.assertions ?? []),
        input.enabled === false ? 0 : 1,
        now,
        now,
      );
    this.db.prepare('UPDATE eval_suites SET updated_at = ? WHERE id = ?').run(now, suiteId);
    return this.findCase(id)!;
  }

  updateCase(id: string, patch: Partial<EvalCaseInput>): EvalCaseRow | null {
    const existing = this.findCase(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE eval_cases SET name = ?, input = ?, agent_id = ?, model_id = ?, workspace_id = ?, assertions = ?, enabled = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        patch.name ?? existing.name,
        patch.input ?? existing.input,
        patch.agentId !== undefined ? patch.agentId : existing.agentId,
        patch.modelId !== undefined ? patch.modelId : existing.modelId,
        patch.workspaceId !== undefined ? patch.workspaceId : existing.workspaceId,
        JSON.stringify(patch.assertions ?? existing.assertions),
        (patch.enabled ?? existing.enabled) ? 1 : 0,
        now,
        id,
      );
    this.db.prepare('UPDATE eval_suites SET updated_at = ? WHERE id = ?').run(now, existing.suiteId);
    return this.findCase(id);
  }

  removeCase(id: string): boolean {
    const result = this.db.prepare('DELETE FROM eval_cases WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  createRun(suiteId: string, total: number): EvalRunRow {
    const id = `evalr_${randomUUID()}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO eval_runs (id, suite_id, status, total, passed, results, summary, started_at, completed_at)
         VALUES (?, ?, 'running', ?, 0, '[]', NULL, ?, NULL)`,
      )
      .run(id, suiteId, total, now);
    return this.findRun(id)!;
  }

  finishRun(
    id: string,
    patch: { status: string; passed: number; results: EvalCaseResult[]; summary: string | null },
  ): EvalRunRow | null {
    this.db
      .prepare(
        'UPDATE eval_runs SET status = ?, passed = ?, results = ?, summary = ?, completed_at = ? WHERE id = ?',
      )
      .run(patch.status, patch.passed, JSON.stringify(patch.results), patch.summary, new Date().toISOString(), id);
    return this.findRun(id);
  }

  findRun(id: string): EvalRunRow | null {
    const row = this.db.prepare('SELECT * FROM eval_runs WHERE id = ?').get(id) as unknown as RawRun | undefined;
    return row ? mapRun(row) : null;
  }

  listRuns(suiteId?: string, limit = 30): EvalRunRow[] {
    const rows = (suiteId
      ? this.db
          .prepare('SELECT * FROM eval_runs WHERE suite_id = ? ORDER BY started_at DESC LIMIT ?')
          .all(suiteId, Math.min(Math.max(limit, 1), 100))
      : this.db
          .prepare('SELECT * FROM eval_runs ORDER BY started_at DESC LIMIT ?')
          .all(Math.min(Math.max(limit, 1), 100))) as unknown as RawRun[];
    return rows.map(mapRun);
  }
}
