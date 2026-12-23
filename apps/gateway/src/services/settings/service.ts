import type { HarnessDb } from '@agent-harness/db';

/** 简单的 key-value 应用设置（保存在本地 SQLite） */
export class SettingsService {
  constructor(private readonly db: HarnessDb) {}

  get(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as unknown as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  set(key: string, value: string): void {
    this.db
      .prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(key, value);
  }

  delete(key: string): void {
    this.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  }

  getEmbeddingModelId(): string | null {
    const value = this.get('embedding_model_id');
    return value && value.trim() ? value : null;
  }

  getHybridWeight(): number {
    const raw = this.get('hybrid_weight');
    if (raw === null || raw === '') return 0.5;
    const numeric = Number(raw);
    return Number.isFinite(numeric) && numeric >= 0 && numeric <= 1 ? numeric : 0.5;
  }
}
