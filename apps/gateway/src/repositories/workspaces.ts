import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type { HarnessDb } from '@agent-harness/db';

export type WorkspaceRow = {
  id: string;
  path: string;
  name: string;
  createdAt: string;
  lastUsedAt: string;
};

type RawWorkspace = {
  id: string;
  path: string;
  name: string;
  created_at: string;
  last_used_at: string;
};

function mapWorkspace(row: RawWorkspace): WorkspaceRow {
  return {
    id: row.id,
    path: row.path,
    name: row.name,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
  };
}

export class WorkspaceRepository {
  constructor(private readonly db: HarnessDb) {}

  list(): WorkspaceRow[] {
    const rows = this.db
      .prepare('SELECT * FROM workspaces ORDER BY last_used_at DESC')
      .all() as unknown as RawWorkspace[];
    return rows.map(mapWorkspace);
  }

  findById(id: string): WorkspaceRow | null {
    const row = this.db.prepare('SELECT * FROM workspaces WHERE id = ?').get(id) as unknown as
      | RawWorkspace
      | undefined;
    return row ? mapWorkspace(row) : null;
  }

  findByPath(path: string): WorkspaceRow | null {
    const row = this.db.prepare('SELECT * FROM workspaces WHERE path = ?').get(path) as unknown as
      | RawWorkspace
      | undefined;
    return row ? mapWorkspace(row) : null;
  }

  create(path: string, name?: string): WorkspaceRow {
    const existing = this.findByPath(path);
    const now = new Date().toISOString();
    if (existing) {
      this.touch(existing.id);
      return existing;
    }
    const id = `ws_${randomUUID()}`;
    this.db
      .prepare(
        'INSERT INTO workspaces (id, path, name, created_at, last_used_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(id, path, name?.trim() || basename(path) || path, now, now);
    return this.findById(id)!;
  }

  touch(id: string): void {
    this.db.prepare('UPDATE workspaces SET last_used_at = ? WHERE id = ?').run(new Date().toISOString(), id);
  }

  rename(id: string, name: string): WorkspaceRow | null {
    this.db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run(name.trim(), id);
    return this.findById(id);
  }

  remove(id: string): boolean {
    const result = this.db.prepare('DELETE FROM workspaces WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }
}
