import type { Context } from 'koa';
import { createAutomationSchema, updateAutomationSchema } from '@agent-harness/contracts';
import { getDb } from '../../db.js';
import { AgentRepository } from '../../repositories/agents.js';
import { AutomationRepository } from '../../repositories/automations.js';
import { ModelRepository } from '../../repositories/models.js';
import { WorkspaceRepository } from '../../repositories/workspaces.js';
import {
  computeNextRun,
  normalizeSchedule,
  runAutomation,
} from '../../services/automation/service.js';
import { errorMessage } from '../../runtime/errors.js';

export class AutomationController {
  private readonly repo = new AutomationRepository(getDb());
  private readonly agents = new AgentRepository(getDb());
  private readonly models = new ModelRepository(getDb());
  private readonly workspaces = new WorkspaceRepository(getDb());

  private validateRefs(input: { agentId?: string | null; modelId?: string | null; workspaceId?: string | null }): void {
    if (input.agentId && !this.agents.findById(input.agentId)) throw new Error('指定的助手不存在');
    if (input.modelId && !this.models.findById(input.modelId)) throw new Error('指定的模型不存在');
    if (input.workspaceId && !this.workspaces.findById(input.workspaceId)) throw new Error('指定的工作区不存在');
  }

  async list(ctx: Context) {
    ctx.body = { items: this.repo.list() };
  }

  async create(ctx: Context) {
    const parsed = createAutomationSchema.safeParse(ctx.request.body);
    if (!parsed.success) ctx.throw(400, parsed.error.message);
    const schedule = normalizeSchedule(parsed.data);
    if (schedule.error) ctx.throw(400, schedule.error);
    try {
      this.validateRefs(parsed.data);
    } catch (error) {
      ctx.throw(400, errorMessage(error));
    }
    const enabled = parsed.data.enabled !== false;
    const created = this.repo.create({
      ...parsed.data,
      enabled,
      scheduleKind: schedule.scheduleKind,
      intervalMinutes: schedule.intervalMinutes,
      dailyTime: schedule.dailyTime,
      nextRunAt: enabled
        ? computeNextRun(schedule.scheduleKind, schedule.intervalMinutes, schedule.dailyTime)
        : null,
    });
    ctx.status = 201;
    ctx.body = created;
  }

  async update(ctx: Context) {
    const existing = this.repo.findById(ctx.params.id);
    if (!existing) ctx.throw(404, '自动化任务不存在');
    const parsed = updateAutomationSchema.safeParse(ctx.request.body);
    if (!parsed.success) ctx.throw(400, parsed.error.message);
    try {
      this.validateRefs(parsed.data);
    } catch (error) {
      ctx.throw(400, errorMessage(error));
    }
    const schedule = normalizeSchedule({
      scheduleKind: parsed.data.scheduleKind ?? existing.scheduleKind,
      intervalMinutes:
        parsed.data.intervalMinutes !== undefined ? parsed.data.intervalMinutes : existing.intervalMinutes,
      dailyTime: parsed.data.dailyTime !== undefined ? parsed.data.dailyTime : existing.dailyTime,
    });
    if (schedule.error) ctx.throw(400, schedule.error);
    const enabled = parsed.data.enabled ?? existing.enabled;
    const nextRunAt = enabled
      ? computeNextRun(schedule.scheduleKind, schedule.intervalMinutes, schedule.dailyTime)
      : null;
    const updated = this.repo.update(existing.id, {
      ...parsed.data,
      scheduleKind: schedule.scheduleKind,
      intervalMinutes: schedule.intervalMinutes,
      dailyTime: schedule.dailyTime,
      enabled,
      nextRunAt,
    });
    ctx.body = updated;
  }

  async remove(ctx: Context) {
    const removed = this.repo.remove(ctx.params.id);
    if (!removed) ctx.throw(404, '自动化任务不存在');
    ctx.status = 204;
  }

  /** POST /api/automations/:id/run —— 立即手动执行一次并返回结果 */
  async run(ctx: Context) {
    const existing = this.repo.findById(ctx.params.id);
    if (!existing) ctx.throw(404, '自动化任务不存在');
    try {
      const result = await runAutomation(getDb(), existing.id, 'manual');
      ctx.body = {
        ok: result.status === 'succeeded',
        conversationId: result.conversationId,
        runId: result.runId,
        status: result.status,
        output: result.output,
        error: result.error,
        automationRun: result.automationRun,
        automation: this.repo.findById(existing.id),
      };
    } catch (error) {
      ctx.throw(400, errorMessage(error));
    }
  }

  async runs(ctx: Context) {
    const existing = this.repo.findById(ctx.params.id);
    if (!existing) ctx.throw(404, '自动化任务不存在');
    const limit = typeof ctx.query.limit === 'string' ? Number(ctx.query.limit) || 20 : 20;
    ctx.body = { items: this.repo.listRuns(existing.id, limit) };
  }
}
