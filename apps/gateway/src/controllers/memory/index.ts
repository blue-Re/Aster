import type { Context } from 'koa';
import { createMemorySchema, importMemoriesSchema, updateMemorySchema } from '@agent-harness/contracts';
import { getDb } from '../../db.js';
import { MemoryService } from '../../services/memory/service.js';

export class MemoryController {
  private readonly service = new MemoryService(getDb());

  async list(ctx: Context) {
    const scope = typeof ctx.query.scope === 'string' && ctx.query.scope ? ctx.query.scope : undefined;
    const includeArchived = ctx.query.includeArchived === 'true' || ctx.query.includeArchived === '1';
    const query = typeof ctx.query.q === 'string' ? ctx.query.q.trim() : '';
    if (query) {
      const hits = this.service.search(query, scope ?? 'default', 20);
      ctx.body = { items: hits };
      return;
    }
    ctx.body = { items: this.service.list(scope, { includeArchived }) };
  }

  async create(ctx: Context) {
    const result = createMemorySchema.safeParse(ctx.request.body);
    if (!result.success) ctx.throw(400, result.error.message);
    ctx.status = 201;
    ctx.body = this.service.create(result.data);
  }

  async update(ctx: Context) {
    const result = updateMemorySchema.safeParse(ctx.request.body);
    if (!result.success) ctx.throw(400, result.error.message);
    ctx.body = this.service.update(ctx.params.id, result.data);
  }

  async remove(ctx: Context) {
    this.service.remove(ctx.params.id);
    ctx.status = 204;
  }

  /** GET /api/memory/duplicates —— 查找近重复记忆 */
  async duplicates(ctx: Context) {
    const scope = typeof ctx.query.scope === 'string' && ctx.query.scope ? ctx.query.scope : undefined;
    const pairs = this.service.findDuplicates(scope);
    ctx.body = {
      items: pairs.map((pair) => ({
        similarity: Number(pair.similarity.toFixed(3)),
        a: { id: pair.a.id, key: pair.a.key, content: pair.a.content, confidence: pair.a.confidence },
        b: { id: pair.b.id, key: pair.b.key, content: pair.b.content, confidence: pair.b.confidence },
      })),
    };
  }

  /** POST /api/memory/cleanup-duplicates —— 一键归档重复项（保留置信度最高 / 最新的） */
  async cleanupDuplicates(ctx: Context) {
    const body = (ctx.request.body ?? {}) as { scope?: string };
    ctx.body = { ok: true, ...this.service.cleanupDuplicates(body.scope) };
  }

  /** GET /api/memory/export —— 导出全部记忆（含已归档） */
  async exportAll(ctx: Context) {
    ctx.set('Content-Type', 'application/json; charset=utf-8');
    ctx.set('Content-Disposition', 'attachment; filename="memories.json"');
    ctx.body = JSON.stringify(
      { exportedAt: new Date().toISOString(), items: this.service.list(undefined, { includeArchived: true }) },
      null,
      2,
    );
  }

  /** POST /api/memory/import —— 导入记忆（按 scope + key upsert，去重逻辑与提炼一致） */
  async importMany(ctx: Context) {
    const parsed = importMemoriesSchema.safeParse(ctx.request.body ?? {});
    if (!parsed.success) ctx.throw(400, parsed.error.message);
    let created = 0;
    let updated = 0;
    let skipped = 0;
    for (const item of parsed.data.items) {
      const results = this.service.applyOps(
        item.scope ?? 'default',
        [
          {
            action: 'upsert',
            key: item.key,
            content: item.content,
            kind: item.kind,
            confidence: item.confidence,
            reason: 'import',
          },
        ],
        'import',
      );
      for (const result of results) {
        if (result.action === 'created') created += 1;
        else if (result.action === 'updated') updated += 1;
        else skipped += 1;
      }
    }
    ctx.body = { ok: true, created, updated, skipped };
  }
}
