import { randomUUID } from 'node:crypto';
import type { HarnessDb } from '@agent-harness/db';
import type { ToolCallPayload } from '../providers/types.js';
import { estimateMessageTokens } from '../runtime/tokenizer.js';

export type MessageRole = 'system' | 'user' | 'assistant' | 'tool';

export type MessageRow = {
  id: string;
  conversationId: string;
  seq: number;
  role: MessageRole;
  content: string;
  toolCalls: ToolCallPayload[] | null;
  toolCallId: string | null;
  name: string | null;
  runId: string | null;
  tokens: number;
  createdAt: string;
};

type RawMessage = {
  id: string;
  conversation_id: string;
  seq: number;
  role: string;
  content: string;
  tool_calls: string | null;
  tool_call_id: string | null;
  name: string | null;
  run_id: string | null;
  tokens: number;
  created_at: string;
};

function mapMessage(row: RawMessage): MessageRow {
  let toolCalls: ToolCallPayload[] | null = null;
  if (row.tool_calls) {
    try {
      const parsed = JSON.parse(row.tool_calls);
      if (Array.isArray(parsed)) toolCalls = parsed as ToolCallPayload[];
    } catch {
      toolCalls = null;
    }
  }
  return {
    id: row.id,
    conversationId: row.conversation_id,
    seq: row.seq,
    role: row.role as MessageRole,
    content: row.content,
    toolCalls,
    toolCallId: row.tool_call_id,
    name: row.name,
    runId: row.run_id,
    tokens: row.tokens,
    createdAt: row.created_at,
  };
}

export type AppendMessageInput = {
  conversationId: string;
  seq: number;
  role: MessageRole;
  content: string;
  toolCalls?: ToolCallPayload[] | null;
  toolCallId?: string | null;
  name?: string | null;
  runId?: string | null;
};

export class MessageRepository {
  constructor(private readonly db: HarnessDb) {}

  listByConversation(conversationId: string): MessageRow[] {
    const rows = this.db
      .prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq ASC')
      .all(conversationId) as unknown as RawMessage[];
    return rows.map(mapMessage);
  }

  nextSeq(conversationId: string): number {
    const row = this.db
      .prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM messages WHERE conversation_id = ?')
      .get(conversationId) as unknown as { next: number };
    return row.next;
  }

  append(input: AppendMessageInput): MessageRow {
    const id = `msg_${randomUUID()}`;
    const now = new Date().toISOString();
    const tokens = estimateMessageTokens({ content: input.content, tool_calls: input.toolCalls ?? undefined });
    this.db
      .prepare(
        `INSERT INTO messages (id, conversation_id, seq, role, content, tool_calls, tool_call_id, name, run_id, tokens, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.conversationId,
        input.seq,
        input.role,
        input.content,
        input.toolCalls ? JSON.stringify(input.toolCalls) : null,
        input.toolCallId ?? null,
        input.name ?? null,
        input.runId ?? null,
        tokens,
        now,
      );
    return {
      id,
      conversationId: input.conversationId,
      seq: input.seq,
      role: input.role,
      content: input.content,
      toolCalls: input.toolCalls ?? null,
      toolCallId: input.toolCallId ?? null,
      name: input.name ?? null,
      runId: input.runId ?? null,
      tokens,
      createdAt: now,
    };
  }

  findById(id: string): MessageRow | null {
    const row = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as unknown as
      | RawMessage
      | undefined;
    return row ? mapMessage(row) : null;
  }

  updateContent(id: string, content: string): void {
    const tokens = estimateMessageTokens({ content });
    this.db.prepare('UPDATE messages SET content = ?, tokens = ? WHERE id = ?').run(content, tokens, id);
  }

  updateRunId(id: string, runId: string): void {
    this.db.prepare('UPDATE messages SET run_id = ? WHERE id = ?').run(runId, id);
  }

  /** 删除某个位置之后的所有消息（用于重新生成 / 编辑后重发） */
  deleteAfter(conversationId: string, seq: number): number {
    const result = this.db
      .prepare('DELETE FROM messages WHERE conversation_id = ? AND seq > ?')
      .run(conversationId, seq);
    return Number(result.changes);
  }
}
