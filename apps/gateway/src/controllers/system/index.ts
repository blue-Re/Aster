import type { Context } from 'koa';
import { mkdirSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { dataDirSchema } from '@agent-harness/contracts';
import { resetDatabase } from '@agent-harness/db';
import { config, saveDataDirSetting } from '../../config/index.js';
import { getDb } from '../../db.js';
import { errorMessage } from '../../runtime/errors.js';
import { clearModelSecrets } from '../../runtime/secrets/index.js';

function backupStamp(): string {
  const now = new Date();
  const pad = (value: number, size = 2): string => String(value).padStart(size, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(
    now.getMinutes(),
  )}${pad(now.getSeconds())}-${pad(now.getMilliseconds(), 3)}`;
}

export class SystemController {
  /** POST /api/backup：VACUUM INTO 到 dataDir/backups/ */
  async backup(ctx: Context) {
    const dir = join(config.dataDir, 'backups');
    mkdirSync(dir, { recursive: true });
    const name = `harness-backup-${backupStamp()}.db`;
    const file = join(dir, name);
    try {
      const escaped = file.replace(/'/g, "''");
      getDb().exec(`VACUUM INTO '${escaped}'`);
      const stats = statSync(file);
      ctx.body = { file, name, size: stats.size, createdAt: stats.mtime.toISOString() };
    } catch (error) {
      ctx.throw(500, `备份失败：${errorMessage(error)}`);
    }
  }

  /** GET /api/backups：列出已有备份 */
  async backups(ctx: Context) {
    const dir = join(config.dataDir, 'backups');
    let names: string[] = [];
    try {
      names = readdirSync(dir).filter((name) => name.endsWith('.db'));
    } catch {
      names = [];
    }
    const items = names
      .map((name) => {
        try {
          const stats = statSync(join(dir, name));
          return { name, file: join(dir, name), size: stats.size, createdAt: stats.mtime.toISOString() };
        } catch {
          return null;
        }
      })
      .filter((item): item is { name: string; file: string; size: number; createdAt: string } => Boolean(item))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    ctx.body = { items };
  }

  /** POST /api/reset：清空业务数据并重新写入种子（不可恢复） */
  async reset(ctx: Context) {
    resetDatabase(getDb());
    clearModelSecrets();
    ctx.body = { ok: true };
  }

  /** GET /api/settings/data-dir */
  async getDataDir(ctx: Context) {
    ctx.body = {
      dataDir: config.dataDir,
      bootstrapDataDir: config.bootstrapDataDir,
      settingsFile: config.settingsFile,
      restartRequired: true,
    };
  }

  /** PUT /api/settings/data-dir：写入 settings.json，重启后生效 */
  async setDataDir(ctx: Context) {
    const parsed = dataDirSchema.safeParse(ctx.request.body);
    if (!parsed.success) ctx.throw(400, parsed.error.message);
    const next = parsed.data.dataDir.trim();
    if (!next.startsWith('/')) ctx.throw(400, '数据目录必须是绝对路径');
    try {
      mkdirSync(next, { recursive: true });
      saveDataDirSetting(next);
    } catch (error) {
      ctx.throw(400, `无法使用该目录：${errorMessage(error)}`);
    }
    ctx.body = { dataDir: next, restartRequired: true };
  }
}
