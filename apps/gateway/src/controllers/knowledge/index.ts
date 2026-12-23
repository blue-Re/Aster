import { createRequire } from 'node:module';
import type { Context } from 'koa';
import {
  createKnowledgeBaseSchema,
  createKnowledgeDocumentSchema,
  knowledgeEmbeddingSettingsSchema,
  knowledgeFromUrlSchema,
  knowledgeUploadSchema,
  updateKnowledgeDocumentSchema,
} from '@agent-harness/contracts';
import { getDb } from '../../db.js';
import { errorMessage } from '../../runtime/errors.js';
import { htmlToText, webFetchUrl } from '../../runtime/tools/web-tools.js';
import { KnowledgeService } from '../../services/knowledge/service.js';

const require = createRequire(import.meta.url);

async function extractFileText(filename: string, buffer: Buffer): Promise<string> {
  const ext = (filename.split('.').pop() ?? '').toLowerCase();
  if (['md', 'markdown', 'txt', 'text', 'json', 'csv'].includes(ext)) return buffer.toString('utf8');
  if (ext === 'html' || ext === 'htm') return htmlToText(buffer.toString('utf8')).text;
  if (ext === 'pdf') {
    const pdfParse = require('pdf-parse');
    const data = await pdfParse(buffer);
    return String(data?.text ?? '');
  }
  if (ext === 'docx') {
    const mammoth = require('mammoth');
    const result = await mammoth.extractRawText({ buffer });
    return String(result?.value ?? '');
  }
  throw new Error(`不支持的文件类型：.${ext}（支持 md / txt / html / json / csv / pdf / docx）`);
}

export class KnowledgeController {
  private readonly service = new KnowledgeService(getDb());

  async listBases(ctx: Context) {
    ctx.body = { items: this.service.listBases() };
  }

  async createBase(ctx: Context) {
    const result = createKnowledgeBaseSchema.safeParse(ctx.request.body);
    if (!result.success) ctx.throw(400, result.error.message);
    ctx.status = 201;
    ctx.body = this.service.createBase(result.data);
  }

  async removeBase(ctx: Context) {
    this.service.removeBase(ctx.params.id);
    ctx.status = 204;
  }

  async listDocuments(ctx: Context) {
    ctx.body = { items: this.service.listDocuments(ctx.params.id) };
  }

  async createDocument(ctx: Context) {
    const result = createKnowledgeDocumentSchema.safeParse(ctx.request.body);
    if (!result.success) ctx.throw(400, result.error.message);
    ctx.status = 201;
    ctx.body = await this.service.createDocument(ctx.params.id, result.data);
  }

  async updateDocument(ctx: Context) {
    const result = updateKnowledgeDocumentSchema.safeParse(ctx.request.body ?? {});
    if (!result.success) ctx.throw(400, result.error.message);
    ctx.body = await this.service.updateDocument(ctx.params.id, result.data);
  }

  async reindexDocument(ctx: Context) {
    ctx.body = await this.service.reindexDocument(ctx.params.id);
  }

  async removeDocument(ctx: Context) {
    this.service.removeDocument(ctx.params.id);
    ctx.status = 204;
  }

  /** POST /api/knowledge-bases/:id/documents/from-url */
  async createFromUrl(ctx: Context) {
    const result = knowledgeFromUrlSchema.safeParse(ctx.request.body ?? {});
    if (!result.success) ctx.throw(400, result.error.message);
    try {
      const fetched = await webFetchUrl(result.data.url);
      const fallbackTitle = (() => {
        try {
          return new URL(fetched.url).hostname;
        } catch {
          return '网页内容';
        }
      })();
      const title = result.data.title?.trim() || fetched.title || fallbackTitle;
      const document = await this.service.createDocument(ctx.params.id, {
        title: title.slice(0, 200),
        content: fetched.content || `${title}\n\n（页面没有可提取的文本）`,
        source: fetched.url,
      });
      ctx.status = 201;
      ctx.body = document;
    } catch (error) {
      ctx.throw(400, `导入 URL 失败：${errorMessage(error)}`);
    }
  }

  /** POST /api/knowledge-bases/:id/documents/upload —— 本地解析 md / txt / html / json / csv / pdf / docx */
  async uploadDocument(ctx: Context) {
    const result = knowledgeUploadSchema.safeParse(ctx.request.body ?? {});
    if (!result.success) ctx.throw(400, result.error.message);
    const base64 = result.data.base64.replace(/^data:[^,]+,/, '');
    let buffer: Buffer;
    try {
      buffer = Buffer.from(base64, 'base64');
    } catch {
      ctx.throw(400, '文件内容不是合法的 base64');
      return;
    }
    if (buffer.length === 0) ctx.throw(400, '文件为空');
    if (buffer.length > 15_000_000) ctx.throw(400, '文件过大（上限 15MB）');
    try {
      const text = (await extractFileText(result.data.filename, buffer)).trim();
      if (!text) ctx.throw(400, '没有从文件里解析出文本');
      const document = await this.service.createDocument(ctx.params.id, {
        title: result.data.filename.slice(0, 200),
        content: text.slice(0, 500_000),
        source: `upload:${result.data.filename}`,
      });
      ctx.status = 201;
      ctx.body = document;
    } catch (error: any) {
      if (error?.status === 400) throw error;
      ctx.throw(400, `解析文件失败：${errorMessage(error)}`);
    }
  }

  async search(ctx: Context) {
    const query = typeof ctx.query.q === 'string' ? ctx.query.q.trim() : '';
    if (!query) ctx.throw(400, '缺少 q 参数');
    const single = typeof ctx.query.baseId === 'string' && ctx.query.baseId ? ctx.query.baseId : undefined;
    const multi = typeof ctx.query.baseIds === 'string' && ctx.query.baseIds
      ? ctx.query.baseIds.split(',').map((item) => item.trim()).filter(Boolean)
      : undefined;
    const baseIds = multi ?? single;
    const weightRaw = typeof ctx.query.weight === 'string' ? Number(ctx.query.weight) : undefined;
    const weight = weightRaw !== undefined && Number.isFinite(weightRaw) ? weightRaw : undefined;
    const items = await this.service.search(query, baseIds, 10, weight);
    ctx.body = { items, embedding: this.service.getEmbeddingStatus() };
  }

  async getEmbeddingSettings(ctx: Context) {
    ctx.body = this.service.getEmbeddingStatus();
  }

  async setEmbeddingSettings(ctx: Context) {
    const parsed = knowledgeEmbeddingSettingsSchema.safeParse(ctx.request.body ?? {});
    if (!parsed.success) ctx.throw(400, parsed.error.message);
    try {
      ctx.body = this.service.setEmbeddingSettings(parsed.data);
    } catch (error: any) {
      ctx.throw(error?.status ?? 400, errorMessage(error));
    }
  }
}
