import { randomUUID } from 'node:crypto';
import type { HarnessDb } from '@agent-harness/db';
import type { MemoryKind, MemoryStatus } from '@agent-harness/contracts';

export type MemoryRow = {
  id: string;
  scope: string;
  key: string;
  content: string;
  kind: MemoryKind;
  confidence: number;
  source: string;
  status: MemoryStatus;
  useCount: number;
  lastUsedAt: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

type RawMemory = {
  id: string;
  scope: string;
  key: string;
  content: string;
  kind: string;
  confidence: number;
  source: string;
  status: string;
  use_count: number;
  last_used_at: string | null;
  metadata: string;
  created_at: string;
  updated_at: string;
};

function mapMemory(row: RawMemory): MemoryRow {
  let metadata: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.metadata);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) metadata = parsed;
  } catch {
    metadata = {};
  }
  return {
    id: row.id,
    scope: row.scope,
    key: row.key,
    content: row.content,
    kind: row.kind as MemoryKind,
    confidence: row.confidence,
    source: row.source,
    status: row.status === 'archived' ? 'archived' : 'active',
    useCount: row.use_count,
    lastUsedAt: row.last_used_at,
    metadata,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseEmbedding(raw: unknown): number[] | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0 && parsed.every((item) => typeof item === 'number')
      ? (parsed as number[])
      : null;
  } catch {
    return null;
  }
}

export class MemoryRepository {
  constructor(private readonly db: HarnessDb) {}

  list(options: { scope?: string; includeArchived?: boolean } = {}): MemoryRow[] {
    const conditions: string[] = [];
    const params: string[] = [];
    if (options.scope) {
      conditions.push('scope = ?');
      params.push(options.scope);
    }
    if (!options.includeArchived) conditions.push("status = 'active'");
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM memories ${where} ORDER BY updated_at DESC`)
      .all(...params) as unknown as RawMemory[];
    return rows.map(mapMemory);
  }

  findById(id: string): MemoryRow | null {
    const row = this.db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as unknown as RawMemory | undefined;
    return row ? mapMemory(row) : null;
  }

  findByKey(scope: string, key: string): MemoryRow | null {
    const row = this.db
      .prepare('SELECT * FROM memories WHERE scope = ? AND key = ?')
      .get(scope, key) as unknown as RawMemory | undefined;
    return row ? mapMemory(row) : null;
  }

  create(input: {
    scope: string;
    key: string;
    content: string;
    kind: MemoryKind;
    confidence: number;
    source: string;
    metadata?: Record<string, unknown>;
  }): MemoryRow {
    const id = `mem_${randomUUID()}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO memories (id, scope, key, content, kind, confidence, source, status, use_count, last_used_at, metadata, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 0, NULL, ?, ?, ?)`,
      )
      .run(
        id,
        input.scope,
        input.key,
        input.content,
        input.kind,
        input.confidence,
        input.source,
        JSON.stringify(input.metadata ?? {}),
        now,
        now,
      );
    return this.findById(id)!;
  }

  update(
    id: string,
    patch: {
      key?: string;
      content?: string;
      kind?: MemoryKind;
      confidence?: number;
      status?: MemoryStatus;
      metadata?: Record<string, unknown>;
    },
  ): MemoryRow | null {
    const existing = this.findById(id);
    if (!existing) return null;
    this.db
      .prepare(
        'UPDATE memories SET key = ?, content = ?, kind = ?, confidence = ?, status = ?, metadata = ?, updated_at = ? WHERE id = ?',
      )
      .run(
        patch.key ?? existing.key,
        patch.content ?? existing.content,
        patch.kind ?? existing.kind,
        patch.confidence ?? existing.confidence,
        patch.status ?? existing.status,
        JSON.stringify(patch.metadata ?? existing.metadata),
        new Date().toISOString(),
        id,
      );
    if (patch.content !== undefined && patch.content !== existing.content) {
      this.clearEmbedding(id);
    }
    return this.findById(id);
  }

  remove(id: string): boolean {
    const result = this.db.prepare('DELETE FROM memories WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  getEmbeddingMap(ids: string[]): Map<string, number[]> {
    const result = new Map<string, number[]>();
    if (ids.length === 0) return result;
    const statement = this.db.prepare('SELECT embedding FROM memories WHERE id = ?');
    for (const id of ids) {
      const row = statement.get(id) as unknown as { embedding: string | null } | undefined;
      const embedding = parseEmbedding(row?.embedding);
      if (embedding) result.set(id, embedding);
    }
    return result;
  }

  updateEmbeddings(entries: Array<{ id: string; embedding: number[] | null }>): void {
    if (entries.length === 0) return;
    const statement = this.db.prepare('UPDATE memories SET embedding = ? WHERE id = ?');
    for (const entry of entries) {
      statement.run(entry.embedding ? JSON.stringify(entry.embedding) : null, entry.id);
    }
  }

  clearEmbedding(id: string): void {
    this.db.prepare('UPDATE memories SET embedding = NULL WHERE id = ?').run(id);
  }

  touch(ids: string[]): void {
    if (ids.length === 0) return;
    const now = new Date().toISOString();
    const statement = this.db.prepare(
      'UPDATE memories SET use_count = use_count + 1, last_used_at = ? WHERE id = ?',
    );
    for (const id of ids) statement.run(now, id);
  }
}
