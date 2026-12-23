import type { Context } from 'koa';
import { createConversationSchema, updateConversationSchema } from '@agent-harness/contracts';
import { getDb } from '../../db.js';
import { AgentRepository } from '../../repositories/agents.js';
import { ConversationRepository } from '../../repositories/conversations.js';
import { MessageRepository } from '../../repositories/messages.js';
import { RunRepository } from '../../repositories/runs.js';
import { ModelRepository } from '../../repositories/models.js';
import { WorkspaceRepository } from '../../repositories/workspaces.js';
import { AgentRuntime } from '../../services/agent-run/runtime.js';
import { errorMessage } from '../../runtime/errors.js';

export class ConversationController {
  private readonly conversations = new ConversationRepository(getDb());
  private readonly agents = new AgentRepository(getDb());
  private readonly messages = new MessageRepository(getDb());
  private readonly runs = new RunRepository(getDb());
  private readonly models = new ModelRepository(getDb());
  private readonly workspaces = new WorkspaceRepository(getDb());

  async list(ctx: Context) {
    const agentId = typeof ctx.query.agentId === 'string' ? ctx.query.agentId : undefined;
    const limit = typeof ctx.query.limit === 'string' ? Number(ctx.query.limit) || 50 : 50;
    const includeArchived = ctx.query.includeArchived === 'true' || ctx.query.includeArchived === '1';
    const q = typeof ctx.query.q === 'string' ? ctx.query.q : undefined;
    ctx.body = { items: this.conversations.list({ agentId, includeArchived, limit, q }) };
  }

  async create(ctx: Context) {
    const result = createConversationSchema.safeParse(ctx.request.body);
    if (!result.success) ctx.throw(400, result.error.message);
    if (!this.agents.findById(result.data.agentId)) ctx.throw(400, '指定的 Agent 不存在');
    if (result.data.modelId && !this.models.findById(result.data.modelId)) {
      ctx.throw(400, '指定的模型不存在');
    }
    if (result.data.workspaceId && !this.workspaces.findById(result.data.workspaceId)) {
      ctx.throw(400, '指定的工作区不存在');
    }
    ctx.status = 201;
    const created = this.conversations.create(
      result.data.agentId,
      result.data.title,
      result.data.modelId ?? null,
      result.data.workspaceId ?? null,
    );
    if (result.data.contextWindowOverride !== undefined || result.data.reasoningEffort !== undefined) {
      const configured = this.conversations.update(created.id, {
        ...(result.data.contextWindowOverride !== undefined
          ? { contextWindowOverride: result.data.contextWindowOverride }
          : {}),
        ...(result.data.reasoningEffort !== undefined
          ? { reasoningEffort: result.data.reasoningEffort }
          : {}),
      });
      ctx.body = configured ?? created;
      return;
    }
    ctx.body = created;
  }

  async get(ctx: Context) {
    const conversation = this.conversations.findById(ctx.params.id);
    if (!conversation) ctx.throw(404, '会话不存在');
    ctx.body = {
      conversation,
      messages: this.messages.listByConversation(conversation.id),
      runs: this.runs.list({ conversationId: conversation.id, limit: 30 }).reverse(),
    };
  }

  async update(ctx: Context) {
    const result = updateConversationSchema.safeParse(ctx.request.body);
    if (!result.success) ctx.throw(400, result.error.message);
    if (result.data.modelId && !this.models.findById(result.data.modelId)) {
      ctx.throw(400, '指定的模型不存在');
    }
    if (result.data.workspaceId && !this.workspaces.findById(result.data.workspaceId)) {
      ctx.throw(400, '指定的工作区不存在');
    }
    if (result.data.agentId && !this.agents.findById(result.data.agentId)) {
      ctx.throw(400, '指定的助手不存在');
    }
    const updated = this.conversations.update(ctx.params.id, result.data);
    if (!updated) ctx.throw(404, '会话不存在');
    ctx.body = updated;
  }

  async remove(ctx: Context) {
    const removed = this.conversations.remove(ctx.params.id);
    if (!removed) ctx.throw(404, '会话不存在');
    ctx.status = 204;
  }

  /** POST /api/conversations/:id/clear：清空会话历史（/clear 命令） */
  async clear(ctx: Context) {
    const cleared = this.conversations.clearHistory(ctx.params.id);
    if (!cleared) ctx.throw(404, '会话不存在');
    const conversation = this.conversations.findById(ctx.params.id);
    ctx.body = { ok: true, conversation };
  }

  /** POST /api/conversations/:id/compact：手动把历史消息压缩为滚动摘要 */
  async compact(ctx: Context) {
    const conversation = this.conversations.findById(ctx.params.id);
    if (!conversation) ctx.throw(404, '会话不存在');
    try {
      const runtime = new AgentRuntime(getDb());
      ctx.body = await runtime.compactConversation(conversation.id);
    } catch (error: any) {
      ctx.throw(error?.status ?? 500, errorMessage(error));
    }
  }

  /** GET /api/conversations/:id/export?format=markdown|json */
  async export(ctx: Context) {
    const conversation = this.conversations.findById(ctx.params.id);
    if (!conversation) ctx.throw(404, '会话不存在');
    const messages = this.messages.listByConversation(conversation.id);
    const runs = this.runs.list({ conversationId: conversation.id, limit: 200 }).reverse();
    const format = String(ctx.query.format ?? 'markdown').toLowerCase();

    if (format === 'json') {
      ctx.set('Content-Type', 'application/json; charset=utf-8');
      ctx.set(
        'Content-Disposition',
        `attachment; filename="conversation-${conversation.id}.json"`,
      );
      ctx.body = JSON.stringify({ conversation, messages, runs }, null, 2);
      return;
    }

    const lines: string[] = [
      `# ${conversation.title}`,
      '',
      `- 助手：${conversation.agentName ?? this.agents.findById(conversation.agentId)?.name ?? conversation.agentId}`,
      `- 导出时间：${new Date().toISOString()}`,
      '',
      '---',
      '',
    ];
    for (const message of messages) {
      if (message.role === 'user') {
        lines.push('## 用户', '', message.content, '');
      } else if (message.role === 'assistant') {
        lines.push('## 助手', '', message.content || '（无文本输出）', '');
      } else if (message.role === 'tool') {
        lines.push(`### 工具：${message.name ?? 'tool'}`, '', '```', message.content.slice(0, 4000), '```', '');
      }
    }
    ctx.set('Content-Type', 'text/markdown; charset=utf-8');
    ctx.set('Content-Disposition', `attachment; filename="conversation-${conversation.id}.md"`);
    ctx.body = lines.join('\n');
  }
}
