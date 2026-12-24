import type { Context } from 'koa';
import { getDb } from '../../db.js';
import { getDiagnosticsOverview } from '../../services/diagnostics/service.js';

export class DiagnosticsController {
  async overview(ctx: Context) {
    const rawDays = typeof ctx.query.days === 'string' ? Number(ctx.query.days) : undefined;
    const days = rawDays !== undefined && Number.isFinite(rawDays) ? rawDays : undefined;
    ctx.body = await getDiagnosticsOverview(getDb(), { days });
  }
}
