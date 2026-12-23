import type { Context } from 'koa';
import { listTools } from '../../runtime/tools/index.js';

export class ToolController {
  async list(ctx: Context) {
    ctx.body = { items: listTools() };
  }
}
