import { openDatabase, type HarnessDb } from '@agent-harness/db';
import { config } from './config/index.js';

let instance: HarnessDb | null = null;

export function getDb(): HarnessDb {
  if (!instance) {
    instance = openDatabase(config.databaseFile);
  }
  return instance;
}

export function closeDb(): void {
  if (instance) {
    try {
      instance.close();
    } catch {
      // 忽略关闭错误
    }
    instance = null;
  }
}
