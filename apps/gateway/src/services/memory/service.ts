import type { HarnessDb } from '@agent-harness/db';
import type { CreateMemoryInput, MemoryEventItem, MemoryKind, UpdateMemoryInput } from '@agent-harness/contracts';
import { MemoryRepository, type MemoryRow } from '../../repositories/memories.js';
import { bm25Rank } from '../../retrieval/bm25.js';
import { jaccardSimilarity, tokenSet } from '../../retrieval/tokenize.js';
import { HttpError } from '../../runtime/errors.js';
import { estimateTokens, truncateToTokens } from '../../runtime/tokenizer.js';
import type { MemoryOp } from './rules.js';

export type MemorySearchHit = MemoryRow & { score: number };

const KIND_LABELS: Record<MemoryKind, string> = {
  preference: '偏好',
  identity: '身份',
  work_context: '工作上下文',
  instruction: '长期要求',
  fact: '事实',
  note: '笔记',
};

function shortHash(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) {
    hash = (((hash << 5) + hash) ^ text.charCodeAt(i)) >>> 0;
  }
  return hash.toString(36);
}

const NEAR_DUPLICATE_THRESHOLD = 0.78;

export class MemoryService {
  private readonly repo: MemoryRepository;

  constructor(db: HarnessDb) {
    this.repo = new MemoryRepository(db);
  }

  list(scope?: string, options: { includeArchived?: boolean } = {}): MemoryRow[] {
    return this.repo.list({ scope, includeArchived: options.includeArchived });
  }

  create(input: CreateMemoryInput): MemoryRow {
    const key = input.key?.trim() || `${input.kind ?? 'fact'}_${shortHash(input.content)}`;
    const existing = this.repo.findByKey(input.scope ?? 'default', key);
    if (existing) {
      throw new HttpError(409, `相同 key 的记忆已存在：${key}`);
    }
    return this.repo.create({
      scope: input.scope ?? 'default',
      key,
      content: input.content,
      kind: input.kind ?? 'fact',
      confidence: input.confidence ?? 1,
      source: 'manual',
      metadata: { source: 'manual' },
    });
  }

  update(id: string, patch: UpdateMemoryInput): MemoryRow {
    const existing = this.repo.findById(id);
    if (!existing) throw new HttpError(404, '记忆不存在');
    if (patch.key && patch.key !== existing.key) {
      const conflict = this.repo.findByKey(existing.scope, patch.key);
      if (conflict && conflict.id !== id) throw new HttpError(409, `相同 key 的记忆已存在：${patch.key}`);
    }
    return this.repo.update(id, patch)!;
  }

  remove(id: string): void {
    const removed = this.repo.remove(id);
    if (!removed) throw new HttpError(404, '记忆不存在');
  }

  /**
   * BM25 召回 + 新鲜度/使用频率加成。
   * 中文场景依赖 bigram 分词（见 retrieval/tokenize.ts）。
   */
  search(query: string, scope: string | string[], limit = 6): MemorySearchHit[] {
    const scopes = (Array.isArray(scope) ? scope : [scope]).filter(Boolean);
    const activeMap = new Map<string, MemoryRow>();
    for (const item of scopes.flatMap((item) => this.repo.list({ scope: item }))) {
      activeMap.set(item.id, item);
    }
    const actives = [...activeMap.values()];
    if (actives.length === 0) return [];
    if (!query.trim()) return [];

    const docs = actives.map((memory) => ({ id: memory.id, text: `${memory.key} ${memory.content}` }));
    const ranked = bm25Rank(docs, query, limit * 2);
    if (ranked.length === 0) return [];

    const byId = new Map(actives.map((memory) => [memory.id, memory]));
    const now = Date.now();
    const hits: MemorySearchHit[] = [];
    for (const hit of ranked) {
      const memory = byId.get(hit.id);
      if (!memory) continue;
      const ageDays = Math.max(0, (now - Date.parse(memory.updatedAt)) / 86_400_000);
      const recency = 1 + 0.15 * Math.exp(-ageDays / 30);
      const usage = 1 + 0.1 * Math.log(1 + memory.useCount);
      hits.push({ ...memory, score: hit.score * recency * usage });
    }
    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, limit);
  }

  /**
   * 应用提炼出的记忆操作：upsert（新建/更新）、archive（归档）。
   * 带近重复检测与置信度保护，避免记忆被低质量内容污染。
   */
  applyOps(
    scope: string,
    ops: MemoryOp[],
    source: string,
    context: { conversationId?: string } = {},
  ): MemoryEventItem[] {
    const extraMeta = context.conversationId ? { conversationId: context.conversationId } : {};
    const results: MemoryEventItem[] = [];

    for (const op of ops) {
      if (op.action === 'archive') {
        const existing = this.repo.findByKey(scope, op.key);
        if (existing && existing.status === 'active') {
          this.repo.update(existing.id, { status: 'archived', metadata: { ...existing.metadata, archivedBy: source, archivedAt: new Date().toISOString() } });
          results.push({
            action: 'archived',
            key: op.key,
            content: existing.content,
            kind: existing.kind,
            confidence: existing.confidence,
            reason: op.reason,
          });
        }
        continue;
      }

      const existing = this.repo.findByKey(scope, op.key);
      if (existing) {
        if (existing.status === 'active' && existing.content === op.content) {
          results.push({ action: 'skipped', key: op.key, content: op.content, kind: op.kind, confidence: op.confidence, reason: '内容未变化' });
          continue;
        }
        // 手工记忆置信度为 1，自动提炼不覆盖更高置信度的内容
        if (existing.status === 'active' && existing.source === 'manual' && existing.confidence > op.confidence + 0.1) {
          results.push({ action: 'skipped', key: op.key, content: op.content, kind: op.kind, confidence: op.confidence, reason: '存在置信度更高的手工记忆' });
          continue;
        }
        this.repo.update(existing.id, {
          content: op.content,
          kind: op.kind,
          confidence: op.confidence,
          status: 'active',
          metadata: { ...extraMeta, source, reason: op.reason, capturedAt: new Date().toISOString() },
        });
        results.push({ action: 'updated', key: op.key, content: op.content, kind: op.kind, confidence: op.confidence, reason: op.reason });
        continue;
      }

      // 近重复检测：与同 scope 的现有记忆内容高度相似则跳过
      const candidateTokens = tokenSet(op.content);
      const duplicate = this.repo
        .list({ scope })
        .find((memory) => jaccardSimilarity(candidateTokens, tokenSet(memory.content)) >= NEAR_DUPLICATE_THRESHOLD);
      if (duplicate) {
        results.push({
          action: 'skipped',
          key: op.key,
          content: op.content,
          kind: op.kind,
          confidence: op.confidence,
          reason: `与现有记忆 ${duplicate.key} 内容相近`,
        });
        continue;
      }

      this.repo.create({
        scope,
        key: op.key,
        content: op.content,
        kind: op.kind,
        confidence: op.confidence,
        source,
        metadata: { ...extraMeta, source, reason: op.reason, capturedAt: new Date().toISOString() },
      });
      results.push({ action: 'created', key: op.key, content: op.content, kind: op.kind, confidence: op.confidence, reason: op.reason });
    }

    return results;
  }

  /** 找出近重复的 active 记忆对（Jaccard ≥ 阈值） */
  findDuplicates(scope?: string): Array<{ a: MemoryRow; b: MemoryRow; similarity: number }> {
    const actives = this.repo.list({ scope: scope || undefined });
    const pairs: Array<{ a: MemoryRow; b: MemoryRow; similarity: number }> = [];
    for (let i = 0; i < actives.length; i += 1) {
      const tokensA = tokenSet(actives[i].content);
      for (let j = i + 1; j < actives.length; j += 1) {
        const similarity = jaccardSimilarity(tokensA, tokenSet(actives[j].content));
        if (similarity >= NEAR_DUPLICATE_THRESHOLD) pairs.push({ a: actives[i], b: actives[j], similarity });
      }
    }
    return pairs;
  }

  /** 一键清理重复：每组保留置信度最高（其次最新）的一条，其余归档 */
  cleanupDuplicates(scope?: string): { archived: number; groups: number } {
    const actives = this.repo.list({ scope: scope || undefined });
    const parent = new Map<string, string>();
    const find = (id: string): string => {
      let current = id;
      while (parent.get(current) && parent.get(current) !== current) current = parent.get(current)!;
      return current;
    };
    const union = (a: string, b: string): void => {
      const rootA = find(a);
      const rootB = find(b);
      if (rootA !== rootB) parent.set(rootB, rootA);
    };
    for (const item of actives) parent.set(item.id, item.id);
    for (const pair of this.findDuplicates(scope)) union(pair.a.id, pair.b.id);
    const groups = new Map<string, MemoryRow[]>();
    for (const item of actives) {
      const root = find(item.id);
      if (!groups.has(root)) groups.set(root, []);
      groups.get(root)!.push(item);
    }
    let archived = 0;
    let groupCount = 0;
    for (const members of groups.values()) {
      if (members.length < 2) continue;
      groupCount += 1;
      members.sort((a, b) => b.confidence - a.confidence || b.updatedAt.localeCompare(a.updatedAt));
      for (const item of members.slice(1)) {
        this.repo.update(item.id, {
          status: 'archived',
          metadata: { ...item.metadata, dedupedAt: new Date().toISOString(), dedupedAgainst: members[0].key },
        });
        archived += 1;
      }
    }
    return { archived, groups: groupCount };
  }

  /** 生成注入系统提示词的记忆块，按 token 预算截断 */
  buildContextBlock(hits: MemorySearchHit[], maxTokens = 800): { block: string; usedTokens: number } {
    if (hits.length === 0) return { block: '', usedTokens: 0 };
    const lines: string[] = [];
    let used = 0;
    for (const hit of hits) {
      const line = `- [${KIND_LABELS[hit.kind] ?? '记忆'}] ${hit.content}`;
      const lineTokens = estimateTokens(line) + 1;
      if (used + lineTokens > maxTokens) {
        const remaining = maxTokens - used;
        if (remaining > 20) {
          lines.push(truncateToTokens(line, remaining));
          used += remaining;
        }
        break;
      }
      lines.push(line);
      used += lineTokens;
    }
    return { block: lines.join('\n'), usedTokens: used };
  }

  markUsed(ids: string[]): void {
    this.repo.touch(ids);
  }
}
