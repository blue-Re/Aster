import type { Context } from 'koa';
import { attachmentUploadSchema } from '@agent-harness/contracts';
import { AttachmentService } from '../../services/attachments/index.js';

function encodedFilename(name: string): string {
  return encodeURIComponent(name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** 本地通用附件：POST 上传、GET 预览/下载、DELETE 清理未发送的附件。 */
export class AttachmentController {
  private readonly service = new AttachmentService();

  async upload(ctx: Context) {
    const parsed = attachmentUploadSchema.safeParse(ctx.request.body ?? {});
    if (!parsed.success) ctx.throw(400, parsed.error.message);
    ctx.status = 201;
    ctx.body = this.service.saveUpload(parsed.data);
  }

  get(ctx: Context) {
    const file = String(ctx.params.file ?? '').trim();
    const item = this.service.readById(file);
    if (!item) ctx.throw(404, '附件不存在');
    const download = ctx.query.download === '1';
    const disposition = download ? 'attachment' : 'inline';
    ctx.type = item.meta.mime || 'application/octet-stream';
    ctx.set('Cache-Control', 'private, max-age=3600');
    ctx.set('X-Content-Type-Options', 'nosniff');
    ctx.set('Content-Disposition', `${disposition}; filename*=UTF-8''${encodedFilename(item.meta.name)}`);
    ctx.body = item.buffer;
  }

  remove(ctx: Context) {
    this.service.remove(String(ctx.params.file ?? ''));
    ctx.status = 204;
  }
}
