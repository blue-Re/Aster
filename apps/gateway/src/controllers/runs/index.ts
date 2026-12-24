import type { Context } from 'koa';
import { replayRunSchema } from '@aster/contracts';
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { getDb } from '../../db.js';
import { FileChangeRepository } from '../../repositories/file-changes.js';
import { RunRepository } from '../../repositories/runs.js';
import { errorMessage } from '../../runtime/errors.js';
import { cancelRun } from '../../services/agent-run/registry.js';
import { replayRun } from '../../services/evals/service.js';

function describeStep(step: any): string {
  switch (step?.type) {
    case 'context':
      return `- **上下文**：${step.plan?.totalTokens ?? '?'} / ${step.plan?.inputBudget ?? '?'} tokens${
        step.compaction ? '（已压缩历史）' : ''
      }`;
    case 'model':
      return `- **模型**：请求了 ${step.toolCount ?? 0} 个工具调用`;
    case 'reasoning': {
      const text = String(step.text ?? '').trim();
      if (!text) return '- **推理过程**：无内容';
      const clipped = text.length > 4000 ? `${text.slice(0, 4000)}…` : text;
      return `- **推理过程**（${text.length} 字）：\n\n  ${clipped.replace(/\n/g, '\n  ')}`;
    }
    case 'tool': {
      const files = Array.isArray(step.fileChanges) && step.fileChanges.length > 0
        ? ` · 改动 ${step.fileChanges.map((item: any) => item.path).join(', ')}`
        : '';
      return `- **工具 \`${step.name}\`**：${step.status === 'completed' ? '完成' : step.status === 'denied' ? '被拒绝' : '失败'}（${
        step.durationMs ?? 0
      } ms）${files}`;
    }
    case 'approval':
      return `- **审批 \`${step.name}\`**：${step.decision}（${step.summary ?? ''}）`;
    case 'question':
      return `- **提问**：${step.question ?? ''}`;
    case 'question_answer':
      return `- **用户回答**：${step.answer ?? ''}`;
    case 'todo':
      return `- **待办**：${(step.items ?? [])
        .map((item: any) => `[${item.status}] ${item.content}`)
        .join(' / ')}`;
    case 'memory':
      return `- **记忆**：写入 / 更新 ${(step.items ?? []).length} 条`;
    case 'subagent': {
      const tasks = Array.isArray(step.tasks) ? (step.tasks as any[]) : [];
      return `- **子 agent**：${tasks
        .map((task) => `${task.title ?? '子任务'}（${task.ok ? '完成' : '失败'}）`)
        .join('、')}`;
    }
    case 'context_trim':
      return `- **上下文裁剪**：省略 ${step.droppedGroups ?? 0} 组`;
    default:
      return `- **${step?.type ?? 'step'}**`;
  }
}

function annotateFileChanges(
  steps: unknown[],
  resolution: 'accepted' | 'rolled_back',
  resolvedAt: string,
): unknown[] {
  return steps.map((step) => {
    if (!step || typeof step !== 'object') return step;
    const record = step as Record<string, unknown>;
    if (!Array.isArray(record.fileChanges)) return step;
    return {
      ...record,
      fileChanges: record.fileChanges.map((change) =>
        change && typeof change === 'object'
          ? { ...(change as Record<string, unknown>), resolution, resolvedAt }
          : change,
      ),
    };
  });
}

function resolutionLabel(resolution: string | undefined): string {
  if (resolution === 'accepted') return ' · 已接受';
  if (resolution === 'rolled_back') return ' · 已回滚';
  return '';
}

export class RunController {
  private readonly repository = new RunRepository(getDb());
  private readonly fileChanges = new FileChangeRepository(getDb());

  async list(ctx: Context) {
    const limit = typeof ctx.query.limit === 'string' ? Number(ctx.query.limit) || 20 : 20;
    const conversationId = typeof ctx.query.conversationId === 'string' ? ctx.query.conversationId : undefined;
    const agentId = typeof ctx.query.agentId === 'string' ? ctx.query.agentId : undefined;
    const parentRunId = typeof ctx.query.parentRunId === 'string' ? ctx.query.parentRunId : undefined;
    ctx.body = { items: this.repository.list({ conversationId, agentId, parentRunId, limit }) };
  }

  async get(ctx: Context) {
    const item = this.repository.findById(ctx.params.id);
    if (!item) ctx.throw(404, '运行记录不存在');
    ctx.body = item;
  }

  async cancel(ctx: Context) {
    const item = this.repository.findById(ctx.params.id);
    if (!item) ctx.throw(404, '运行记录不存在');
    const cancelled = cancelRun(ctx.params.id);
    ctx.body = { cancelled, status: item.status };
  }

  /** GET /api/runs/:id/export?format=markdown|json —— 导出 trace */
  async exportTrace(ctx: Context) {
    const run = this.repository.findById(ctx.params.id);
    if (!run) ctx.throw(404, '运行记录不存在');
    const changes = this.fileChanges.listByRun(run.id);
    const format = String(ctx.query.format ?? 'markdown').toLowerCase();
    if (format === 'json') {
      ctx.set('Content-Type', 'application/json; charset=utf-8');
      ctx.set('Content-Disposition', `attachment; filename="run-${run.id}.json"`);
      ctx.body = JSON.stringify({ run, fileChanges: changes.map(({ before, after, ...rest }) => rest) }, null, 2);
      return;
    }

    const started = run.startedAt ? new Date(run.startedAt).getTime() : null;
    const completed = run.completedAt ? new Date(run.completedAt).getTime() : null;
    const duration = started && completed ? `${completed - started} ms` : '—';
    const lines: string[] = [
      `# Run ${run.id}`,
      '',
      `- 状态：${run.status}`,
      `- 开始：${run.startedAt ?? '—'}`,
      `- 结束：${run.completedAt ?? '—'}`,
      `- 耗时：${duration}`,
      `- 用量：${JSON.stringify(run.usage ?? {})}`,
      '',
      '## 用户输入',
      '',
      run.input,
      '',
      '## 时间线',
      '',
    ];
    for (const step of run.steps as any[]) lines.push(describeStep(step));
    if (run.output) lines.push('', '## 最终输出', '', run.output);
    if (run.error) lines.push('', '## 错误', '', run.error);
    if (changes.length > 0) {
      lines.push('', '## 变更文件', '');
      for (const change of changes) {
        lines.push(
          `- ${change.changeType} \`${change.path}\`（+${change.added} / -${change.removed}）${resolutionLabel(change.resolution)}`,
        );
      }
      for (const change of changes) {
        lines.push('', `### ${change.path}`, '', '```diff', change.diff.slice(0, 8000), '```');
      }
    }
    ctx.set('Content-Type', 'text/markdown; charset=utf-8');
    ctx.set('Content-Disposition', `attachment; filename="run-${run.id}.md"`);
    ctx.body = lines.join('\n');
  }

  /** POST /api/runs/:id/replay —— 用相同输入在新会话里回放一次并对比结果 */
  async replay(ctx: Context) {
    const parsed = replayRunSchema.safeParse(ctx.request.body ?? undefined);
    if (!parsed.success) ctx.throw(400, parsed.error.message);
    ctx.body = await replayRun(getDb(), ctx.params.id, parsed.data ?? {});
  }

  /** POST /api/runs/:id/accept —— 接受本次运行的文件改动并关闭待确认状态 */
  async accept(ctx: Context) {
    const run = this.repository.findById(ctx.params.id);
    if (!run) ctx.throw(404, '运行记录不存在');
    const changes = this.fileChanges.listByRun(run.id);
    const resolvedAt = new Date().toISOString();
    this.fileChanges.resolveRun(run.id, 'accepted');
    this.repository.update(run.id, {
      steps: annotateFileChanges(run.steps, 'accepted', resolvedAt),
    });
    ctx.body = { ok: true, accepted: changes.length };
  }

  /** POST /api/runs/:id/rollback —— 把本次运行改动过的文件恢复到运行前 */
  async rollback(ctx: Context) {
    const run = this.repository.findById(ctx.params.id);
    if (!run) ctx.throw(404, '运行记录不存在');
    const changes = this.fileChanges.listByRun(run.id);
    if (changes.length === 0) {
      ctx.body = { ok: true, restored: [] };
      return;
    }
    const restored: string[] = [];
    try {
      for (const change of [...changes].reverse()) {
        if (change.before === null) {
          if (existsSync(change.absPath)) unlinkSync(change.absPath);
        } else {
          mkdirSync(dirname(change.absPath), { recursive: true });
          writeFileSync(change.absPath, change.before, 'utf8');
        }
        restored.push(change.path);
      }
    } catch (error) {
      ctx.throw(500, `回滚失败：${errorMessage(error)}`);
      return;
    }
    const resolvedAt = new Date().toISOString();
    this.fileChanges.resolveRun(run.id, 'rolled_back');
    this.repository.update(run.id, {
      steps: annotateFileChanges(run.steps, 'rolled_back', resolvedAt),
    });
    ctx.body = { ok: true, restored };
  }
}
