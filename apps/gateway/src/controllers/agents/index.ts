import type { Context } from 'koa';
import { createAgentSchema, updateAgentSchema } from '@agent-harness/contracts';
import { getDb } from '../../db.js';
import { AgentRepository } from '../../repositories/agents.js';
import { ModelRepository } from '../../repositories/models.js';

export class AgentController {
  private readonly repository = new AgentRepository(getDb());
  private readonly models = new ModelRepository(getDb());

  async list(ctx: Context) {
    ctx.body = { items: this.repository.list() };
  }

  async get(ctx: Context) {
    const item = this.repository.findById(ctx.params.id);
    if (!item) ctx.throw(404, 'Agent 不存在');
    ctx.body = item;
  }

  async create(ctx: Context) {
    const result = createAgentSchema.safeParse(ctx.request.body);
    if (!result.success) ctx.throw(400, result.error.message);
    if (!this.models.findById(result.data.modelId)) ctx.throw(400, '指定的模型不存在');
    ctx.status = 201;
    ctx.body = this.repository.create(result.data);
  }

  async update(ctx: Context) {
    const result = updateAgentSchema.safeParse(ctx.request.body);
    if (!result.success) ctx.throw(400, result.error.message);
    if (result.data.modelId && !this.models.findById(result.data.modelId)) {
      ctx.throw(400, '指定的模型不存在');
    }
    const updated = this.repository.update(ctx.params.id, result.data);
    if (!updated) ctx.throw(404, 'Agent 不存在');
    ctx.body = updated;
  }

  async remove(ctx: Context) {
    const removed = this.repository.remove(ctx.params.id);
    if (!removed) ctx.throw(404, 'Agent 不存在');
    ctx.status = 204;
  }
}
