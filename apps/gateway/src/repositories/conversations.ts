import { randomUUID } from 'node:crypto';
import type { HarnessDb } from '@aster/db';
import type { ReasoningEffort } from '@aster/contracts';

export type ConversationRow = {
  id: string;
  agentId: string;
  title: string;
  summary: string | null;
  summaryUntilSeq: number;
  archived: boolean;
  pinned: boolean;
  modelId: string | null;
  workspaceId: string | null;
  permissionMode: 'readonly' | 'ask' | 'auto';
  memoryMode: 'auto' | 'off';
  knowledgeBaseIds: string[] | null;
  contextWindowOverride: number | null;
  reasoningEffort: ReasoningEffort;
  allowMemoryToCloud: boolean;
  allowKnowledgeToCloud: boolean;
  createdAt: string;
  updatedAt: string;
  // 列表查询时附带的冗余信息
  agentName?: string;
  messageCount?: number;
};

type RawConversation = {
  id: string;
  agent_id: string;
  title: string;
  summary: string | null;
  summary_until_seq: number;
  archived: number;
  pinned: number;
  model_id: string | null;
  workspace_id: string | null;
  permission_mode: string | null;
  memory_mode: string | null;
  knowledge_base_ids: string | null;
  context_window_override: number | null;
  reasoning_effort: string | null;
  allow_memory_to_cloud: number;
  allow_knowledge_to_cloud: number;
  created_at: string;
  updated_at: string;
  agent_name?: string;
  message_count?: number;
};

function parseKnowledgeBases(raw: string | null): string[] | null {
  if (raw === null || raw === undefined) return null;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    // 损坏数据按 null（跟随助手）处理
  }
  return null;
}

function parseReasoningEffort(raw: string | null): ConversationRow['reasoningEffort'] {
  return raw === 'none' || raw === 'on' || raw === 'low' || raw === 'medium' || raw === 'high'
    ? raw
    : 'auto';
}

function mapConversation(row: RawConversation): ConversationRow {
  return {
    id: row.id,
    agentId: row.agent_id,
    title: row.title,
    summary: row.summary,
    summaryUntilSeq: row.summary_until_seq,
    archived: Boolean(row.archived),
    pinned: Boolean(row.pinned),
    modelId: row.model_id ?? null,
    workspaceId: row.workspace_id ?? null,
    permissionMode:
      row.permission_mode === 'readonly' || row.permission_mode === 'auto' ? row.permission_mode : 'ask',
    memoryMode: row.memory_mode === 'off' ? 'off' : 'auto',
    knowledgeBaseIds: parseKnowledgeBases(row.knowledge_base_ids),
    contextWindowOverride:
      typeof row.context_window_override === 'number' && row.context_window_override > 0
        ? row.context_window_override
        : null,
    reasoningEffort: parseReasoningEffort(row.reasoning_effort),
    allowMemoryToCloud: row.allow_memory_to_cloud !== 0,
    allowKnowledgeToCloud: row.allow_knowledge_to_cloud !== 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.agent_name !== undefined ? { agentName: row.agent_name } : {}),
    ...(row.message_count !== undefined ? { messageCount: row.message_count } : {}),
  };
}

export class ConversationRepository {
  constructor(private readonly db: HarnessDb) {}

  list(
    options: { agentId?: string; includeArchived?: boolean; limit?: number; q?: string } = {},
  ): ConversationRow[] {
    const conditions: string[] = [];
    const params: Array<string | number> = [];
    if (options.agentId) {
      conditions.push('c.agent_id = ?');
      params.push(options.agentId);
    }
    if (!options.includeArchived) {
      conditions.push('c.archived = 0');
    }
    const keyword = options.q?.trim();
    if (keyword) {
      const escaped = keyword.replace(/[\\%_]/g, (matched) => `\\${matched}`);
      const like = `%${escaped}%`;
      conditions.push(
        `(c.title LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.content LIKE ? ESCAPE '\\'))`,
      );
      params.push(like, like);
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
    const rows = this.db
      .prepare(
        `SELECT c.*, a.name AS agent_name,
                (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
         FROM conversations c
         LEFT JOIN agents a ON a.id = c.agent_id
         ${where}
         ORDER BY c.pinned DESC, c.updated_at DESC
         LIMIT ${limit}`,
      )
      .all(...params) as unknown as RawConversation[];
    return rows.map(mapConversation);
  }

  findById(id: string): ConversationRow | null {
    const row = this.db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) as unknown as
      | RawConversation
      | undefined;
    return row ? mapConversation(row) : null;
  }

  create(
    agentId: string,
    title = '新对话',
    modelId: string | null = null,
    workspaceId: string | null = null,
  ): ConversationRow {
    const id = `conv_${randomUUID()}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        'INSERT INTO conversations (id, agent_id, title, model_id, workspace_id, summary, summary_until_seq, archived, pinned, permission_mode, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NULL, 0, 0, 0, ?, ?, ?)',
      )
      .run(id, agentId, title, modelId, workspaceId, 'ask', now, now);
    return this.findById(id)!;
  }

  update(
    id: string,
    patch: {
      title?: string;
      archived?: boolean;
      pinned?: boolean;
      agentId?: string;
      modelId?: string | null;
      workspaceId?: string | null;
      permissionMode?: 'readonly' | 'ask' | 'auto';
      memoryMode?: 'auto' | 'off';
      knowledgeBaseIds?: string[] | null;
      contextWindowOverride?: number | null;
      reasoningEffort?: ConversationRow['reasoningEffort'];
      allowMemoryToCloud?: boolean;
      allowKnowledgeToCloud?: boolean;
      summary?: string | null;
      summaryUntilSeq?: number;
    },
  ): ConversationRow | null {
    const existing = this.findById(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        'UPDATE conversations SET title = ?, archived = ?, pinned = ?, agent_id = ?, model_id = ?, workspace_id = ?, permission_mode = ?, memory_mode = ?, knowledge_base_ids = ?, context_window_override = ?, reasoning_effort = ?, allow_memory_to_cloud = ?, allow_knowledge_to_cloud = ?, summary = ?, summary_until_seq = ?, updated_at = ? WHERE id = ?',
      )
      .run(
        patch.title ?? existing.title,
        (patch.archived ?? existing.archived) ? 1 : 0,
        (patch.pinned ?? existing.pinned) ? 1 : 0,
        patch.agentId ?? existing.agentId,
        patch.modelId !== undefined ? patch.modelId : existing.modelId,
        patch.workspaceId !== undefined ? patch.workspaceId : existing.workspaceId,
        patch.permissionMode ?? existing.permissionMode,
        patch.memoryMode ?? existing.memoryMode,
        patch.knowledgeBaseIds !== undefined
          ? patch.knowledgeBaseIds === null
            ? null
            : JSON.stringify(patch.knowledgeBaseIds)
          : existing.knowledgeBaseIds === null
            ? null
            : JSON.stringify(existing.knowledgeBaseIds),
        patch.contextWindowOverride !== undefined ? patch.contextWindowOverride : existing.contextWindowOverride,
        patch.reasoningEffort ?? existing.reasoningEffort,
        (patch.allowMemoryToCloud ?? existing.allowMemoryToCloud) ? 1 : 0,
        (patch.allowKnowledgeToCloud ?? existing.allowKnowledgeToCloud) ? 1 : 0,
        patch.summary !== undefined ? patch.summary : existing.summary,
        patch.summaryUntilSeq ?? existing.summaryUntilSeq,
        now,
        id,
      );
    return this.findById(id);
  }

  touch(id: string): void {
    this.db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), id);
  }

  remove(id: string): boolean {
    // 手动清理依赖行（runs 的 conversation_id 是 SET NULL，不会随会话级联删除）
    this.db.prepare('DELETE FROM file_changes WHERE conversation_id = ?').run(id);
    this.db
      .prepare('DELETE FROM approvals WHERE run_id IN (SELECT id FROM runs WHERE conversation_id = ?)')
      .run(id);
    this.db.prepare('DELETE FROM runs WHERE conversation_id = ?').run(id);
    this.db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(id);
    const result = this.db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  /** 清空会话历史（消息、运行记录、审批与摘要）；保留会话本身和配置 */
  clearHistory(id: string): boolean {
    const existing = this.findById(id);
    if (!existing) return false;
    this.db.prepare('DELETE FROM approvals WHERE run_id IN (SELECT id FROM runs WHERE conversation_id = ?)').run(id);
    this.db.prepare('DELETE FROM file_changes WHERE conversation_id = ?').run(id);
    this.db.prepare('DELETE FROM runs WHERE conversation_id = ?').run(id);
    this.db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(id);
    this.db
      .prepare('UPDATE conversations SET summary = NULL, summary_until_seq = 0, updated_at = ? WHERE id = ?')
      .run(new Date().toISOString(), id);
    return true;
  }

  countByAgent(agentId: string): number {
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM conversations WHERE agent_id = ?').get(agentId) as unknown as { count: number };
    return row.count;
  }
}
