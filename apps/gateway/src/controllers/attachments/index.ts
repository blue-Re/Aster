import type { Context } from 'koa';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { config } from '../../config/index.js';

const ATTACHMENT_FILENAME = /^attachment-[0-9a-f-]{36}\.(?:png|jpg|webp|gif)$/i;
const CONTENT_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

/** GET /api/attachments/:file —— 读取当前用户粘贴的图片附件。 */
export class AttachmentController {
  get(ctx: Context) {
    const file = ctx.params.file;
    if (!ATTACHMENT_FILENAME.test(file)) ctx.throw(404, '附件不存在');
    const full = join(config.dataDir, 'attachments', file);
    if (!existsSync(full)) ctx.throw(404, '附件不存在');
    ctx.type = CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
    ctx.set('Cache-Control', 'private, max-age=3600');
    ctx.body = readFileSync(full);
  }
}
