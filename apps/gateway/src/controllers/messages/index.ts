import type { Context } from 'koa';
import {
  rerunMessageSchema,
  sendMessageSchema,
  storedAttachmentSchema,
  type StoredAttachment,
} from '@agent-harness/contracts';
import { getDb } from '../../db.js';
import { ConversationRepository } from '../../repositories/conversations.js';
import { MessageRepository } from '../../repositories/messages.js';
import { RunRepository } from '../../repositories/runs.js';
import { AgentRuntime } from '../../services/agent-run/runtime.js';
import { AttachmentService } from '../../services/attachments/index.js';
import { errorMessage } from '../../runtime/errors.js';
import { logger } from '../../runtime/logger/index.js';
import { createSseWriter } from '../../runtime/sse.js';

function attachmentsFromRun(db: ReturnType<typeof getDb>, runId: string | null): StoredAttachment[] | undefined {
  if (!runId) return undefined;
  const run = new RunRepository(db).findById(runId);
  const step = run?.steps.find((item) => (item as { type?: string })?.type === 'attachments') as
    | { items?: unknown }
    | undefined;
  if (!step || !Array.isArray(step.items)) return undefined;
  const items: StoredAttachment[] = [];
  for (const raw of step.items) {
    const parsed = storedAttachmentSchema.safeParse(raw);
    if (parsed.success) items.push(parsed.data);
  }
  return items.length > 0 ? items : undefined;
}

/**
 * POST /api/conversations/:id/messages
 * 以 SSE 流式返回一次完整运行的事件序列。
 */
export class MessageController {
  async send(ctx: Context) {
    const conversationId = ctx.params.id;
    const parsed = sendMessageSchema.safeParse(ctx.request.body);
    if (!parsed.success) ctx.throw(400, parsed.error.message);

    const db = getDb();
    // SSE 开始后无法再改状态码，所以前置校验放在这里
    const conversation = new ConversationRepository(db).findById(conversationId);
    if (!conversation) ctx.throw(404, '会话不存在');
    try {
      new AttachmentService().assertDescriptorsAvailable(parsed.data.attachments ?? []);
    } catch (error) {
      ctx.throw(400, errorMessage(error));
    }

    const writer = createSseWriter(ctx);
    const abort = new AbortController();
    writer.onClientClose(() => abort.abort());

    const runtime = new AgentRuntime(db);
    try {
      await runtime.runTurn({
        conversationId,
        input: parsed.data.input,
        planMode: parsed.data.planMode,
        attachments: parsed.data.attachments,
        images: parsed.data.images,
        emit: (event) => writer.send(event as { type: string } & Record<string, unknown>),
        signal: abort.signal,
      });
    } catch (error) {
      logger.error({ err: error, conversationId }, 'SSE run crashed');
      writer.send({ type: 'error', message: errorMessage(error) });
      writer.send({ type: 'done', runId: '', status: 'failed', output: '' });
    } finally {
      writer.end();
    }
  }

  /**
   * POST /api/conversations/:id/messages/:messageId/rerun
   * 重跑某条用户消息之后的回复：重新生成 / 编辑后重发 / 失败重试。
   * 会删除这条用户消息之后的所有消息（旧回复），复用这条用户消息，再以 SSE 流式返回新回复。
   */
  async rerun(ctx: Context) {
    const conversationId = ctx.params.id;
    const messageId = ctx.params.messageId;
    const parsed = rerunMessageSchema.safeParse(ctx.request.body ?? {});
    if (!parsed.success) ctx.throw(400, parsed.error.message);

    const db = getDb();
    const conversation = new ConversationRepository(db).findById(conversationId);
    if (!conversation) ctx.throw(404, '会话不存在');

    const messages = new MessageRepository(db);
    const message = messages.findById(messageId);
    if (!message || message.conversationId !== conversationId) ctx.throw(404, '要重跑的消息不存在');
    if (message.role !== 'user') ctx.throw(400, '只能重跑用户消息之后的回复');

    const input = (parsed.data.input ?? message.content).trim();
    if (!input) ctx.throw(400, '消息内容不能为空');
    const attachments = parsed.data.attachments ?? attachmentsFromRun(db, message.runId);
    try {
      new AttachmentService().assertDescriptorsAvailable(attachments ?? []);
    } catch (error) {
      ctx.throw(400, errorMessage(error));
    }
    if (input !== message.content) messages.updateContent(messageId, input);
    messages.deleteAfter(conversationId, message.seq);

    const writer = createSseWriter(ctx);
    const abort = new AbortController();
    writer.onClientClose(() => abort.abort());

    const runtime = new AgentRuntime(db);
    try {
      await runtime.runTurn({
        conversationId,
        input,
        planMode: parsed.data.planMode,
        attachments,
        images: parsed.data.images,
        reuseUserMessageId: messageId,
        emit: (event) => writer.send(event as { type: string } & Record<string, unknown>),
        signal: abort.signal,
      });
    } catch (error) {
      logger.error({ err: error, conversationId, messageId }, 'SSE rerun crashed');
      writer.send({ type: 'error', message: errorMessage(error) });
      writer.send({ type: 'done', runId: '', status: 'failed', output: '' });
    } finally {
      writer.end();
    }
  }
}
