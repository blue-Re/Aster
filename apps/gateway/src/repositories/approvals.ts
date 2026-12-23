import type { HarnessDb } from '@agent-harness/db';

export type ApprovalRow = {
  id: string;
  runId: string;
  callId: string;
  toolName: string;
  arguments: unknown;
  summary: string;
  risk: string;
  decision: string;
  createdAt: string;
  decidedAt: string | null;
};

type RawApproval = {
  id: string;
  run_id: string;
  call_id: string;
  tool_name: string;
  arguments: string;
  summary: string;
  risk: string;
  decision: string;
  created_at: string;
  decided_at: string | null;
};

function mapApproval(row: RawApproval): ApprovalRow {
  let args: unknown = {};
  try {
    args = JSON.parse(row.arguments);
  } catch {
    args = row.arguments;
  }
  return {
    id: row.id,
    runId: row.run_id,
    callId: row.call_id,
    toolName: row.tool_name,
    arguments: args,
    summary: row.summary,
    risk: row.risk,
    decision: row.decision,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
  };
}

export type ApprovalRuleRow = {
  key: string;
  scope: string;
  toolName: string;
  conversationId: string | null;
  workspaceId: string | null;
  createdAt: string;
};

type RawRule = {
  key: string;
  scope: string;
  tool_name: string;
  conversation_id: string | null;
  workspace_id: string | null;
  created_at: string;
};

export class ApprovalRepository {
  constructor(private readonly db: HarnessDb) {}

  create(input: {
    id: string;
    runId: string;
    callId: string;
    toolName: string;
    arguments: unknown;
    summary: string;
    risk: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO approvals (id, run_id, call_id, tool_name, arguments, summary, risk, decision, created_at, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL)`,
      )
      .run(
        input.id,
        input.runId,
        input.callId,
        input.toolName,
        JSON.stringify(input.arguments ?? {}),
        input.summary,
        input.risk,
        new Date().toISOString(),
      );
  }

  findById(id: string): ApprovalRow | null {
    const row = this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(id) as unknown as
      | RawApproval
      | undefined;
    return row ? mapApproval(row) : null;
  }

  decide(id: string, decision: string): void {
    this.db
      .prepare('UPDATE approvals SET decision = ?, decided_at = ? WHERE id = ?')
      .run(decision, new Date().toISOString(), id);
  }

  cancelPendingForRun(runId: string): void {
    this.db
      .prepare(
        "UPDATE approvals SET decision = 'cancelled', decided_at = ? WHERE run_id = ? AND decision = 'pending'",
      )
      .run(new Date().toISOString(), runId);
  }

  listByRun(runId: string): ApprovalRow[] {
    const rows = this.db
      .prepare('SELECT * FROM approvals WHERE run_id = ? ORDER BY created_at ASC')
      .all(runId) as unknown as RawApproval[];
    return rows.map(mapApproval);
  }

  /* ------------------------- 持久化的"总是允许"规则 ------------------------- */

  findRule(key: string): ApprovalRuleRow | null {
    const row = this.db.prepare('SELECT * FROM approval_rules WHERE key = ?').get(key) as unknown as
      | RawRule
      | undefined;
    if (!row) return null;
    return {
      key: row.key,
      scope: row.scope,
      toolName: row.tool_name,
      conversationId: row.conversation_id,
      workspaceId: row.workspace_id,
      createdAt: row.created_at,
    };
  }

  addRule(input: {
    key: string;
    scope: string;
    toolName: string;
    conversationId?: string | null;
    workspaceId?: string | null;
  }): void {
    this.db
      .prepare(
        `INSERT INTO approval_rules (key, scope, tool_name, conversation_id, workspace_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET created_at = excluded.created_at`,
      )
      .run(
        input.key,
        input.scope,
        input.toolName,
        input.conversationId ?? null,
        input.workspaceId ?? null,
        new Date().toISOString(),
      );
  }

  listRules(): ApprovalRuleRow[] {
    const rows = this.db
      .prepare('SELECT * FROM approval_rules ORDER BY created_at DESC')
      .all() as unknown as RawRule[];
    return rows.map((row) => ({
      key: row.key,
      scope: row.scope,
      toolName: row.tool_name,
      conversationId: row.conversation_id,
      workspaceId: row.workspace_id,
      createdAt: row.created_at,
    }));
  }

  removeRule(key: string): boolean {
    const result = this.db.prepare('DELETE FROM approval_rules WHERE key = ?').run(key);
    return Number(result.changes) > 0;
  }
}
