import { randomUUID } from 'node:crypto';
import type { HarnessDb } from '@aster/db';

export type FileChangeType = 'create' | 'modify' | 'delete';
export type FileChangeResolution = 'pending' | 'accepted' | 'rolled_back';

export type NewFileChange = {
  path: string;
  absPath: string;
  changeType: FileChangeType;
  before: string | null;
  after: string | null;
  diff: string;
  added: number;
  removed: number;
};

export type FileChangeRow = NewFileChange & {
  id: string;
  runId: string;
  conversationId: string;
  resolution: FileChangeResolution;
  resolvedAt: string | null;
  createdAt: string;
};

type RawFileChange = {
  id: string;
  run_id: string;
  conversation_id: string;
  path: string;
  abs_path: string;
  change_type: string;
  before_content: string | null;
  after_content: string | null;
  diff: string;
  added: number;
  removed: number;
  resolution: string | null;
  resolved_at: string | null;
  created_at: string;
};

function mapChange(row: RawFileChange): FileChangeRow {
  return {
    id: row.id,
    runId: row.run_id,
    conversationId: row.conversation_id,
    resolution:
      row.resolution === 'accepted' || row.resolution === 'rolled_back'
        ? row.resolution
        : 'pending',
    resolvedAt: row.resolved_at,
    path: row.path,
    absPath: row.abs_path,
    changeType: row.change_type as FileChangeType,
    before: row.before_content,
    after: row.after_content,
    diff: row.diff,
    added: row.added,
    removed: row.removed,
    createdAt: row.created_at,
  };
}

export class FileChangeRepository {
  constructor(private readonly db: HarnessDb) {}

  record(runId: string, conversationId: string, changes: NewFileChange[]): void {
    if (changes.length === 0) return;
    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      `INSERT INTO file_changes
        (id, run_id, conversation_id, path, abs_path, change_type, before_content, after_content, diff, added, removed, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const change of changes) {
      stmt.run(
        `fc_${randomUUID()}`,
        runId,
        conversationId,
        change.path,
        change.absPath,
        change.changeType,
        change.before,
        change.after,
        change.diff,
        change.added,
        change.removed,
        now,
      );
    }
  }

  listByRun(runId: string): FileChangeRow[] {
    const rows = this.db
      .prepare('SELECT * FROM file_changes WHERE run_id = ? ORDER BY created_at ASC')
      .all(runId) as unknown as RawFileChange[];
    return rows.map(mapChange);
  }

  listByConversation(conversationId: string, limit = 50): FileChangeRow[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM file_changes WHERE conversation_id = ? ORDER BY created_at DESC LIMIT ?',
      )
      .all(conversationId, limit) as unknown as RawFileChange[];
    return rows.map(mapChange);
  }

  resolveRun(runId: string, resolution: Exclude<FileChangeResolution, 'pending'>): number {
    const now = new Date().toISOString();
    const result = this.db
      .prepare('UPDATE file_changes SET resolution = ?, resolved_at = ? WHERE run_id = ?')
      .run(resolution, now, runId);
    return Number(result.changes ?? 0);
  }
}
