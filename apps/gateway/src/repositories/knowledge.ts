import { randomUUID } from 'node:crypto';
import { inTransaction, type HarnessDb } from '@agent-harness/db';

export type KnowledgeBaseRow = {
  id: string;
  name: string;
  description: string;
  documentCount?: number;
  createdAt: string;
  updatedAt: string;
};

export type KnowledgeDocumentRow = {
  id: string;
  knowledgeBaseId: string;
  title: string;
  content: string;
  source: string;
  chunkCount?: number;
  embeddedChunks?: number;
  indexStatus: string;
  indexError: string | null;
  createdAt: string;
  updatedAt: string;
};

export type KnowledgeChunkRow = {
  id: string;
  documentId: string;
  title: string;
  content: string;
  embedding: number[] | null;
};

export type DocumentChunkInput = { content: string; tokens: number };

type RawBase = {
  id: string;
  name: string;
  description: string;
  created_at: string;
  updated_at: string;
  document_count?: number;
};

type RawDocument = {
  id: string;
  knowledge_base_id: string;
  title: string;
  content: string;
  source: string;
  created_at: string;
  updated_at: string;
  chunk_count?: number;
  embedded_count?: number;
  index_status?: string;
  index_error?: string | null;
};

function mapDocument(row: RawDocument): KnowledgeDocumentRow {
  return {
    id: row.id,
    knowledgeBaseId: row.knowledge_base_id,
    title: row.title,
    content: row.content,
    source: row.source,
    chunkCount: row.chunk_count ?? 0,
    embeddedChunks: row.embedded_count ?? 0,
    indexStatus: row.index_status ?? 'ready',
    indexError: row.index_error ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseEmbedding(raw: string | null): number[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every((value) => typeof value === 'number')) return parsed as number[];
  } catch {
    // 损坏的 embedding 按 null 处理
  }
  return null;
}

export class KnowledgeRepository {
  constructor(private readonly db: HarnessDb) {}

  listBases(): KnowledgeBaseRow[] {
    const rows = this.db
      .prepare(
        `SELECT b.*, (SELECT COUNT(*) FROM knowledge_documents d WHERE d.knowledge_base_id = b.id) AS document_count
         FROM knowledge_bases b ORDER BY b.created_at ASC`,
      )
      .all() as unknown as RawBase[];
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      documentCount: row.document_count ?? 0,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  findBase(id: string): KnowledgeBaseRow | null {
    const row = this.db.prepare('SELECT * FROM knowledge_bases WHERE id = ?').get(id) as unknown as RawBase | undefined;
    if (!row) return null;
    return { id: row.id, name: row.name, description: row.description, createdAt: row.created_at, updatedAt: row.updated_at };
  }

  createBase(input: { name: string; description?: string }): KnowledgeBaseRow {
    const id = `kb_${randomUUID()}`;
    const now = new Date().toISOString();
    this.db
      .prepare('INSERT INTO knowledge_bases (id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, input.name, input.description ?? '', now, now);
    return this.findBase(id)!;
  }

  removeBase(id: string): boolean {
    const result = this.db.prepare('DELETE FROM knowledge_bases WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  private documentSelect(): string {
    return `SELECT d.*,
        (SELECT COUNT(*) FROM knowledge_chunks c WHERE c.document_id = d.id) AS chunk_count,
        (SELECT COUNT(*) FROM knowledge_chunks c WHERE c.document_id = d.id AND c.embedding IS NOT NULL) AS embedded_count
      FROM knowledge_documents d`;
  }

  listDocuments(baseId: string): KnowledgeDocumentRow[] {
    const rows = this.db
      .prepare(`${this.documentSelect()} WHERE d.knowledge_base_id = ? ORDER BY d.created_at DESC`)
      .all(baseId) as unknown as RawDocument[];
    return rows.map(mapDocument);
  }

  findDocument(id: string): KnowledgeDocumentRow | null {
    const row = this.db.prepare(`${this.documentSelect()} WHERE d.id = ?`).get(id) as unknown as
      | RawDocument
      | undefined;
    return row ? mapDocument(row) : null;
  }

  createDocument(
    baseId: string,
    document: { title: string; content: string; source: string },
    chunks: DocumentChunkInput[],
  ): KnowledgeDocumentRow {
    const id = `doc_${randomUUID()}`;
    const now = new Date().toISOString();
    inTransaction(this.db, () => {
      this.db
        .prepare(
          "INSERT INTO knowledge_documents (id, knowledge_base_id, title, content, source, index_status, index_error, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'ready', NULL, ?, ?)",
        )
        .run(id, baseId, document.title, document.content, document.source, now, now);
      const insertChunk = this.db.prepare(
        'INSERT INTO knowledge_chunks (id, document_id, chunk_index, content, tokens, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      );
      chunks.forEach((chunk, index) => {
        insertChunk.run(`chk_${randomUUID()}`, id, index, chunk.content, chunk.tokens, now);
      });
    });
    return this.findDocument(id)!;
  }

  updateDocument(id: string, patch: { title?: string; content?: string }): void {
    const existing = this.findDocument(id);
    if (!existing) return;
    this.db
      .prepare('UPDATE knowledge_documents SET title = ?, content = ?, updated_at = ? WHERE id = ?')
      .run(patch.title ?? existing.title, patch.content ?? existing.content, new Date().toISOString(), id);
  }

  replaceDocumentChunks(documentId: string, chunks: DocumentChunkInput[]): void {
    const now = new Date().toISOString();
    inTransaction(this.db, () => {
      this.db.prepare('DELETE FROM knowledge_chunks WHERE document_id = ?').run(documentId);
      const insertChunk = this.db.prepare(
        'INSERT INTO knowledge_chunks (id, document_id, chunk_index, content, tokens, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      );
      chunks.forEach((chunk, index) => {
        insertChunk.run(`chk_${randomUUID()}`, documentId, index, chunk.content, chunk.tokens, now);
      });
    });
  }

  listChunksOfDocument(documentId: string): Array<{ id: string; chunkIndex: number; content: string }> {
    const rows = this.db
      .prepare('SELECT id, chunk_index, content FROM knowledge_chunks WHERE document_id = ? ORDER BY chunk_index ASC')
      .all(documentId) as unknown as Array<{ id: string; chunk_index: number; content: string }>;
    return rows.map((row) => ({ id: row.id, chunkIndex: row.chunk_index, content: row.content }));
  }

  setDocumentIndexStatus(id: string, status: string, error: string | null): void {
    this.db
      .prepare('UPDATE knowledge_documents SET index_status = ?, index_error = ?, updated_at = ? WHERE id = ?')
      .run(status, error, new Date().toISOString(), id);
  }

  updateChunkEmbeddings(entries: Array<{ chunkId: string; embedding: number[] | null }>): void {
    const stmt = this.db.prepare('UPDATE knowledge_chunks SET embedding = ? WHERE id = ?');
    inTransaction(this.db, () => {
      for (const entry of entries) {
        stmt.run(entry.embedding ? JSON.stringify(entry.embedding) : null, entry.chunkId);
      }
    });
  }

  removeDocument(id: string): boolean {
    const result = this.db.prepare('DELETE FROM knowledge_documents WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  listAllChunks(baseIds?: string[]): KnowledgeChunkRow[] {
    const ids = baseIds?.filter(Boolean) ?? [];
    const where = ids.length > 0 ? `WHERE d.knowledge_base_id IN (${ids.map(() => '?').join(', ')})` : '';
    const rows = this.db
      .prepare(
        `SELECT c.id, c.document_id, c.content, c.embedding, d.title
         FROM knowledge_chunks c
         JOIN knowledge_documents d ON d.id = c.document_id
         ${where}
         ORDER BY c.created_at ASC`,
      )
      .all(...ids) as unknown as Array<{
      id: string;
      document_id: string;
      content: string;
      embedding: string | null;
      title: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      documentId: row.document_id,
      title: row.title,
      content: row.content,
      embedding: parseEmbedding(row.embedding),
    }));
  }

  countChunks(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM knowledge_chunks').get() as unknown as { count: number };
    return row.count;
  }
}
