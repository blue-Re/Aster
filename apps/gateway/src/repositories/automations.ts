import { randomUUID } from 'node:crypto';
import type { HarnessDb } from '@agent-harness/db';

export type AutomationScheduleKind = 'manual' | 'interval' | 'daily';
export type AutomationPermissionMode = 'readonly' | 'auto';

export type AutomationRow = {
  id: string;
  name: string;
  prompt: string;
  agentId: string | null;
  modelId: string | null;
  workspaceId: string | null;
  scheduleKind: AutomationScheduleKind;
  intervalMinutes: number | null;
  dailyTime: string | null;
  permissionMode: AutomationPermissionMode;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastRunId: string | null;
  lastError: string | null;
  runCount: number;
  createdAt: string;
  updatedAt: string;
};

export type AutomationRunRow = {
  id: string;
  automationId: string;
  conversationId: string | null;
  runId: string | null;
  status: string;
  output: string | null;
  error: string | null;
  trigger: 'manual' | 'schedule';
  startedAt: string;
  completedAt: string | null;
};

type RawAutomation = {
  id: string;
  name: string;
  prompt: string;
  agent_id: string | null;
  model_id: string | null;
  workspace_id: string | null;
  schedule_kind: string;
  interval_minutes: number | null;
  daily_time: string | null;
  permission_mode: string;
  enabled: number;
  next_run_at: string | null;
  last_run_at: string | null;
  last_status: string | null;
  last_run_id: string | null;
  last_error: string | null;
  run_count: number;
  created_at: string;
  updated_at: string;
};

type RawAutomationRun = {
  id: string;
  automation_id: string;
  conversation_id: string | null;
  run_id: string | null;
  status: string;
  output: string | null;
  error: string | null;
  trigger: string;
  started_at: string;
  completed_at: string | null;
};

function mapAutomation(row: RawAutomation): AutomationRow {
  const kind = row.schedule_kind === 'interval' || row.schedule_kind === 'daily' ? row.schedule_kind : 'manual';
  return {
    id: row.id,
    name: row.name,
    prompt: row.prompt,
    agentId: row.agent_id,
    modelId: row.model_id,
    workspaceId: row.workspace_id,
    scheduleKind: kind,
    intervalMinutes: row.interval_minutes ?? null,
    dailyTime: row.daily_time,
    permissionMode: row.permission_mode === 'auto' ? 'auto' : 'readonly',
    enabled: Boolean(row.enabled),
    nextRunAt: row.next_run_at,
    lastRunAt: row.last_run_at,
    lastStatus: row.last_status,
    lastRunId: row.last_run_id,
    lastError: row.last_error,
    runCount: row.run_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapAutomationRun(row: RawAutomationRun): AutomationRunRow {
  return {
    id: row.id,
    automationId: row.automation_id,
    conversationId: row.conversation_id,
    runId: row.run_id,
    status: row.status,
    output: row.output,
    error: row.error,
    trigger: row.trigger === 'manual' ? 'manual' : 'schedule',
    startedAt: row.started_at,
    completedAt: row.completed_at,
  };
}

export type AutomationCreateInput = {
  name: string;
  prompt: string;
  agentId?: string | null;
  modelId?: string | null;
  workspaceId?: string | null;
  scheduleKind?: AutomationScheduleKind;
  intervalMinutes?: number | null;
  dailyTime?: string | null;
  permissionMode?: AutomationPermissionMode;
  enabled?: boolean;
  nextRunAt?: string | null;
};

export type AutomationUpdateInput = Partial<Omit<AutomationCreateInput, 'name' | 'prompt'>> & {
  name?: string;
  prompt?: string;
};

export class AutomationRepository {
  constructor(private readonly db: HarnessDb) {}

  list(): AutomationRow[] {
    const rows = this.db
      .prepare('SELECT * FROM automations ORDER BY created_at DESC')
      .all() as unknown as RawAutomation[];
    return rows.map(mapAutomation);
  }

  findById(id: string): AutomationRow | null {
    const row = this.db.prepare('SELECT * FROM automations WHERE id = ?').get(id) as unknown as
      | RawAutomation
      | undefined;
    return row ? mapAutomation(row) : null;
  }

  create(input: AutomationCreateInput): AutomationRow {
    const id = `auto_${randomUUID()}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO automations (id, name, prompt, agent_id, model_id, workspace_id, schedule_kind, interval_minutes, daily_time, permission_mode, enabled, next_run_at, last_run_at, last_status, last_run_id, last_error, run_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, 0, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.prompt,
        input.agentId ?? null,
        input.modelId ?? null,
        input.workspaceId ?? null,
        input.scheduleKind ?? 'manual',
        input.intervalMinutes ?? null,
        input.dailyTime ?? null,
        input.permissionMode ?? 'readonly',
        input.enabled === false ? 0 : 1,
        input.nextRunAt ?? null,
        now,
        now,
      );
    return this.findById(id)!;
  }

  update(id: string, patch: AutomationUpdateInput): AutomationRow | null {
    const existing = this.findById(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE automations SET name = ?, prompt = ?, agent_id = ?, model_id = ?, workspace_id = ?, schedule_kind = ?, interval_minutes = ?, daily_time = ?, permission_mode = ?, enabled = ?, next_run_at = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        patch.name ?? existing.name,
        patch.prompt ?? existing.prompt,
        patch.agentId !== undefined ? patch.agentId : existing.agentId,
        patch.modelId !== undefined ? patch.modelId : existing.modelId,
        patch.workspaceId !== undefined ? patch.workspaceId : existing.workspaceId,
        patch.scheduleKind ?? existing.scheduleKind,
        patch.intervalMinutes !== undefined ? patch.intervalMinutes : existing.intervalMinutes,
        patch.dailyTime !== undefined ? patch.dailyTime : existing.dailyTime,
        patch.permissionMode ?? existing.permissionMode,
        (patch.enabled ?? existing.enabled) ? 1 : 0,
        patch.nextRunAt !== undefined ? patch.nextRunAt : existing.nextRunAt,
        now,
        id,
      );
    return this.findById(id);
  }

  remove(id: string): boolean {
    const result = this.db.prepare('DELETE FROM automations WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  /** 记录一次运行的结果，并更新调度状态 */
  markRun(
    id: string,
    patch: {
      lastRunAt: string;
      lastStatus: string;
      lastRunId?: string | null;
      lastError?: string | null;
      nextRunAt?: string | null;
    },
  ): void {
    this.db
      .prepare(
        'UPDATE automations SET last_run_at = ?, last_status = ?, last_run_id = ?, last_error = ?, next_run_at = ?, run_count = run_count + 1, updated_at = ? WHERE id = ?',
      )
      .run(
        patch.lastRunAt,
        patch.lastStatus,
        patch.lastRunId ?? null,
        patch.lastError ?? null,
        patch.nextRunAt !== undefined ? patch.nextRunAt : null,
        new Date().toISOString(),
        id,
      );
  }

  createRun(input: { automationId: string; trigger: 'manual' | 'schedule' }): AutomationRunRow {
    const id = `autorun_${randomUUID()}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO automation_runs (id, automation_id, conversation_id, run_id, status, output, error, trigger, started_at, completed_at)
         VALUES (?, ?, NULL, NULL, 'running', NULL, NULL, ?, ?, NULL)`,
      )
      .run(id, input.automationId, input.trigger, now);
    return this.findRunById(id)!;
  }

  finishRun(
    id: string,
    patch: {
      conversationId: string | null;
      runId: string | null;
      status: string;
      output: string | null;
      error: string | null;
    },
  ): AutomationRunRow | null {
    this.db
      .prepare(
        'UPDATE automation_runs SET conversation_id = ?, run_id = ?, status = ?, output = ?, error = ?, completed_at = ? WHERE id = ?',
      )
      .run(
        patch.conversationId,
        patch.runId,
        patch.status,
        patch.output,
        patch.error,
        new Date().toISOString(),
        id,
      );
    return this.findRunById(id);
  }

  findRunById(id: string): AutomationRunRow | null {
    const row = this.db.prepare('SELECT * FROM automation_runs WHERE id = ?').get(id) as unknown as
      | RawAutomationRun
      | undefined;
    return row ? mapAutomationRun(row) : null;
  }

  listRuns(automationId: string, limit = 20): AutomationRunRow[] {
    const rows = this.db
      .prepare('SELECT * FROM automation_runs WHERE automation_id = ? ORDER BY started_at DESC LIMIT ?')
      .all(automationId, Math.min(Math.max(limit, 1), 100)) as unknown as RawAutomationRun[];
    return rows.map(mapAutomationRun);
  }
}
