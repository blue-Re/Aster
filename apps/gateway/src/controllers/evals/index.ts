import type { Context } from 'koa';
import {
  createEvalCaseSchema,
  createEvalSuiteSchema,
  runEvalSchema,
  updateEvalCaseSchema,
  updateEvalSuiteSchema,
} from '@agent-harness/contracts';
import { getDb } from '../../db.js';
import { EvalRepository } from '../../repositories/evals.js';
import { ModelRepository } from '../../repositories/models.js';
import { buildEvalReportMarkdown, runEvalSuite } from '../../services/evals/service.js';

export class EvalController {
  private readonly repo = new EvalRepository(getDb());

  async listSuites(ctx: Context) {
    ctx.body = { items: this.repo.listSuites() };
  }

  async createSuite(ctx: Context) {
    const parsed = createEvalSuiteSchema.safeParse(ctx.request.body);
    if (!parsed.success) ctx.throw(400, parsed.error.message);
    ctx.status = 201;
    ctx.body = this.repo.createSuite(parsed.data);
  }

  async updateSuite(ctx: Context) {
    const parsed = updateEvalSuiteSchema.safeParse(ctx.request.body);
    if (!parsed.success) ctx.throw(400, parsed.error.message);
    const updated = this.repo.updateSuite(ctx.params.id, parsed.data);
    if (!updated) ctx.throw(404, '评测套件不存在');
    ctx.body = updated;
  }

  async removeSuite(ctx: Context) {
    if (!this.repo.removeSuite(ctx.params.id)) ctx.throw(404, '评测套件不存在');
    ctx.status = 204;
  }

  async listCases(ctx: Context) {
    if (!this.repo.findSuite(ctx.params.id)) ctx.throw(404, '评测套件不存在');
    ctx.body = { items: this.repo.listCases(ctx.params.id) };
  }

  async createCase(ctx: Context) {
    if (!this.repo.findSuite(ctx.params.id)) ctx.throw(404, '评测套件不存在');
    const parsed = createEvalCaseSchema.safeParse(ctx.request.body);
    if (!parsed.success) ctx.throw(400, parsed.error.message);
    if (parsed.data.modelId && !new ModelRepository(getDb()).findById(parsed.data.modelId)) {
      ctx.throw(400, '指定的模型不存在');
    }
    ctx.status = 201;
    ctx.body = this.repo.createCase(ctx.params.id, parsed.data);
  }

  async updateCase(ctx: Context) {
    const parsed = updateEvalCaseSchema.safeParse(ctx.request.body);
    if (!parsed.success) ctx.throw(400, parsed.error.message);
    const existing = this.repo.findCase(ctx.params.id);
    if (!existing) ctx.throw(404, '评测用例不存在');
    if (parsed.data.modelId && !new ModelRepository(getDb()).findById(parsed.data.modelId)) {
      ctx.throw(400, '指定的模型不存在');
    }
    ctx.body = this.repo.updateCase(existing.id, parsed.data);
  }

  async removeCase(ctx: Context) {
    if (!this.repo.removeCase(ctx.params.id)) ctx.throw(404, '评测用例不存在');
    ctx.status = 204;
  }

  /** POST /api/eval-suites/:id/run —— 运行套件（同步执行并返回结果） */
  async runSuite(ctx: Context) {
    const parsed = runEvalSchema.safeParse(ctx.request.body ?? undefined);
    if (!parsed.success) ctx.throw(400, parsed.error.message);
    const modelId = parsed.data?.modelId ?? null;
    if (modelId && !new ModelRepository(getDb()).findById(modelId)) ctx.throw(400, '指定的模型不存在');
    const run = await runEvalSuite(getDb(), ctx.params.id, { modelId });
    ctx.body = run;
  }

  async listRuns(ctx: Context) {
    const suiteId = typeof ctx.query.suiteId === 'string' && ctx.query.suiteId ? ctx.query.suiteId : undefined;
    const limit = typeof ctx.query.limit === 'string' ? Number(ctx.query.limit) || 30 : 30;
    // 列表不返回逐用例明细，减小响应体积
    ctx.body = { items: this.repo.listRuns(suiteId, limit).map((run) => ({ ...run, results: [] })) };
  }

  async getRun(ctx: Context) {
    const run = this.repo.findRun(ctx.params.id);
    if (!run) ctx.throw(404, '评测运行不存在');
    ctx.body = run;
  }

  /** GET /api/eval-runs/:id/report?format=markdown|json */
  async report(ctx: Context) {
    const run = this.repo.findRun(ctx.params.id);
    if (!run) ctx.throw(404, '评测运行不存在');
    const suite = this.repo.findSuite(run.suiteId);
    const format = String(ctx.query.format ?? 'markdown').toLowerCase();
    if (format === 'json') {
      ctx.set('Content-Type', 'application/json; charset=utf-8');
      ctx.set('Content-Disposition', `attachment; filename="eval-${run.id}.json"`);
      ctx.body = JSON.stringify({ suite, run }, null, 2);
      return;
    }
    ctx.set('Content-Type', 'text/markdown; charset=utf-8');
    ctx.set('Content-Disposition', `attachment; filename="eval-${run.id}.md"`);
    ctx.body = buildEvalReportMarkdown(
      suite ?? { id: run.suiteId, name: run.suiteId, description: '', caseCount: 0, createdAt: run.startedAt, updatedAt: run.startedAt },
      run,
    );
  }
}
