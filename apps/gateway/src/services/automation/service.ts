import type { HarnessDb } from '@agent-harness/db';
import { HttpError, errorMessage } from '../../runtime/errors.js';
import { logger } from '../../runtime/logger/index.js';
import { AgentRepository } from '../../repositories/agents.js';
import {
  AutomationRepository,
  type AutomationPermissionMode,
  type AutomationRow,
  type AutomationRunRow,
  type AutomationScheduleKind,
} from '../../repositories/automations.js';
import { ConversationRepository } from '../../repositories/conversations.js';
import { ModelRepository } from '../../repositories/models.js';
import { RunRepository } from '../../repositories/runs.js';
import { WorkspaceRepository } from '../../repositories/workspaces.js';
import { AgentRuntime } from '../agent-run/runtime.js';

export const AUTOMATION_RUN_TIMEOUT_MS = 5 * 60_000;

export type ScheduleInput = {
  scheduleKind?: AutomationScheduleKind;
  intervalMinutes?: number | null;
  dailyTime?: string | null;
};

/** 校验并补齐调度参数；返回错误信息或规范化后的调度 */
export function normalizeSchedule(input: ScheduleInput): {
  error?: string;
  scheduleKind: AutomationScheduleKind;
  intervalMinutes: number | null;
  dailyTime: string | null;
} {
  const kind = input.scheduleKind ?? 'manual';
  if (kind === 'interval') {
    const minutes = Number(input.intervalMinutes);
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 10_080) {
      return {
        error: '间隔调度需要 1–10080 分钟（7 天）之间的间隔',
        scheduleKind: kind,
        intervalMinutes: null,
        dailyTime: null,
      };
    }
    return { scheduleKind: kind, intervalMinutes: Math.round(minutes), dailyTime: null };
  }
  if (kind === 'daily') {
    const time = typeof input.dailyTime === 'string' ? input.dailyTime.trim() : '';
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      return { error: '每日调度需要 HH:MM 格式的时间（例如 09:30）', scheduleKind: kind, intervalMinutes: null, dailyTime: null };
    }
    return { scheduleKind: kind, intervalMinutes: null, dailyTime: time };
  }
  return { scheduleKind: 'manual', intervalMinutes: null, dailyTime: null };
}

/** 计算下一次运行时间；手动触发返回 null */
export function computeNextRun(
  scheduleKind: AutomationScheduleKind,
  intervalMinutes: number | null,
  dailyTime: string | null,
  from: Date = new Date(),
): string | null {
  if (scheduleKind === 'interval' && intervalMinutes && intervalMinutes >= 1) {
    return new Date(from.getTime() + intervalMinutes * 60_000).toISOString();
  }
  if (scheduleKind === 'daily' && dailyTime) {
    const [hourRaw, minuteRaw] = dailyTime.split(':');
    const hour = Number(hourRaw);
    const minute = Number(minuteRaw);
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
    const next = new Date(from.getTime());
    next.setHours(hour, minute, 0, 0);
    if (next.getTime() <= from.getTime()) next.setDate(next.getDate() + 1);
    return next.toISOString();
  }
  return null;
}

export type AutomationExecutionResult = {
  automationRun: AutomationRunRow | null;
  conversationId: string | null;
  runId: string | null;
  status: string;
  output: string;
  error: string | null;
};

function stamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 执行一次自动化任务：
 * - 新建独立会话（标题 = 自动化名称 · 时间），以 automation.prompt 作为输入运行一次 AgentRuntime
 * - 权限模式只允许 readonly / auto（定时任务没有人可以点审批）
 * - 记录 automation_runs，并推进 next_run_at
 */
export async function runAutomation(
  db: HarnessDb,
  automationId: string,
  trigger: 'manual' | 'schedule' = 'manual',
): Promise<AutomationExecutionResult> {
  const repo = new AutomationRepository(db);
  const automation = repo.findById(automationId);
  if (!automation) throw new HttpError(404, '自动化任务不存在');

  const agents = new AgentRepository(db);
  const allAgents = agents.list();
  const agent =
    (automation.agentId ? agents.findById(automation.agentId) : null) ??
    allAgents.find((item) => item.enabled) ??
    allAgents[0];
  if (!agent) throw new HttpError(400, '没有可用的助手，请先在「设置 → 助手」创建');

  const models = new ModelRepository(db);
  if (automation.modelId && !models.findById(automation.modelId)) {
    throw new HttpError(400, '自动化任务指定的模型不存在');
  }
  if (automation.workspaceId && !new WorkspaceRepository(db).findById(automation.workspaceId)) {
    throw new HttpError(400, '自动化任务指定的工作区不存在');
  }

  const conversations = new ConversationRepository(db);
  const conversation = conversations.create(
    agent.id,
    `${automation.name} · ${stamp(new Date())}`,
    automation.modelId ?? null,
    automation.workspaceId ?? null,
  );
  conversations.update(conversation.id, {
    permissionMode: automation.permissionMode satisfies AutomationPermissionMode,
    memoryMode: 'off',
  });

  const automationRun = repo.createRun({ automationId, trigger });
  let status = 'failed';
  let output = '';
  let error: string | null = null;
  let runId: string | null = null;

  const runtime = new AgentRuntime(db);
  try {
    await runtime.runTurn({
      conversationId: conversation.id,
      input: automation.prompt,
      emit: () => undefined,
      signal: AbortSignal.timeout(AUTOMATION_RUN_TIMEOUT_MS),
    });
    const latest = new RunRepository(db).list({ conversationId: conversation.id, limit: 1 })[0];
    if (latest) {
      runId = latest.id;
      status = latest.status;
      output = latest.output ?? '';
      error = latest.error ?? null;
    } else {
      status = 'failed';
      error = '运行未产生记录';
    }
  } catch (caught) {
    status = 'failed';
    error = errorMessage(caught);
  }

  repo.finishRun(automationRun.id, {
    conversationId: conversation.id,
    runId,
    status,
    output: output || null,
    error,
  });
  const now = new Date();
  repo.markRun(automation.id, {
    lastRunAt: now.toISOString(),
    lastStatus: status,
    lastRunId: runId,
    lastError: error,
    nextRunAt: computeNextRun(automation.scheduleKind, automation.intervalMinutes, automation.dailyTime, now),
  });

  return {
    automationRun: repo.findRunById(automationRun.id),
    conversationId: conversation.id,
    runId,
    status,
    output,
    error,
  };
}

const inFlight = new Set<string>();

/** 扫描并执行所有到期的定时任务（调度器每 30s 调一次；测试可直接调用） */
export async function runDueAutomations(db: HarnessDb, now: Date = new Date()): Promise<string[]> {
  const repo = new AutomationRepository(db);
  const executed: string[] = [];
  const due = repo.list().filter((item: AutomationRow) => {
    if (!item.enabled || item.scheduleKind === 'manual' || !item.nextRunAt) return false;
    return new Date(item.nextRunAt).getTime() <= now.getTime();
  });
  for (const automation of due) {
    if (inFlight.has(automation.id)) continue;
    inFlight.add(automation.id);
    try {
      await runAutomation(db, automation.id, 'schedule');
      executed.push(automation.id);
    } catch (error) {
      logger.warn({ err: error, automationId: automation.id }, 'Automation run failed');
      repo.markRun(automation.id, {
        lastRunAt: new Date().toISOString(),
        lastStatus: 'failed',
        lastError: errorMessage(error),
        nextRunAt: computeNextRun(automation.scheduleKind, automation.intervalMinutes, automation.dailyTime, new Date()),
      });
    } finally {
      inFlight.delete(automation.id);
    }
  }
  return executed;
}
