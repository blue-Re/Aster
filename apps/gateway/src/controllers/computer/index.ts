import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Context } from 'koa';
import { config } from '../../config/index.js';
import { getComputerStatus } from '../../runtime/tools/computer-tools.js';

export class ComputerController {
  async status(ctx: Context) {
    ctx.body = await getComputerStatus();
  }

  async screenshot(ctx: Context) {
    const file = String(ctx.params.file ?? '').trim();
    if (!/^shot-[a-zA-Z0-9-]+\.png$/.test(file)) {
      ctx.throw(400, '非法截图文件名');
    }
    const full = path.join(config.dataDir, 'computer-screenshots', file);
    if (!existsSync(full)) ctx.throw(404, '截图不存在，可能已被自动清理');
    ctx.type = 'image/png';
    ctx.set('Cache-Control', 'private, max-age=86400');
    ctx.body = readFileSync(full);
  }
}
