import type { Context } from 'koa';
import { approvalDecisionInputSchema, questionAnswerSchema } from '@agent-harness/contracts';
import { getDb } from '../../db.js';
import { ApprovalRepository } from '../../repositories/approvals.js';
import { resolveInteraction } from '../../runtime/interactions.js';

export class ApprovalController {
  private readonly approvals = new ApprovalRepository(getDb());

  /** POST /api/runs/:id/approvals/:approvalId —— 用户对一次工具调用做出决定 */
  async decide(ctx: Context) {
    const parsed = approvalDecisionInputSchema.safeParse(ctx.request.body ?? {});
    if (!parsed.success) ctx.throw(400, parsed.error.message);
    const approval = this.approvals.findById(ctx.params.approvalId);
    if (!approval || approval.runId !== ctx.params.id) ctx.throw(404, '审批请求不存在');
    const resolved = resolveInteraction(`approval:${approval.id}`, parsed.data.decision);
    if (!resolved) ctx.throw(409, '审批请求已处理，或运行已结束');
    ctx.body = { ok: true, decision: parsed.data.decision };
  }

  /** POST /api/runs/:id/questions/:questionId —— 回答 ask_user_question */
  async answer(ctx: Context) {
    const parsed = questionAnswerSchema.safeParse(ctx.request.body ?? {});
    if (!parsed.success) ctx.throw(400, parsed.error.message);
    const resolved = resolveInteraction(`question:${ctx.params.questionId}`, parsed.data.answer);
    if (!resolved) ctx.throw(409, '问题已失效，或运行已结束');
    ctx.body = { ok: true };
  }
}
