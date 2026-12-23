import type { Context } from 'koa';
import { HARNESS_VERSION } from '@agent-harness/contracts';
import { config } from '../../config/index.js';
import { getDb } from '../../db.js';

async function checkOllama(): Promise<{ reachable: boolean; baseUrl: string }> {
  try {
    const response = await fetch(`${config.ollamaBaseUrl}/api/tags`, { signal: AbortSignal.timeout(1500) });
    return { reachable: response.ok, baseUrl: config.ollamaBaseUrl };
  } catch {
    return { reachable: false, baseUrl: config.ollamaBaseUrl };
  }
}

export class HealthController {
  async get(ctx: Context) {
    const [ollama] = await Promise.all([checkOllama()]);
    const db = getDb();
    const count = (table: string): number =>
      (db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as unknown as { count: number }).count;

    ctx.body = {
      status: 'ok',
      service: 'agent-harness-gateway',
      version: HARNESS_VERSION,
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.round(process.uptime()),
      storage: {
        kind: 'sqlite',
        file: config.databaseFile,
      },
      logFile: config.logFile,
      ollama,
      counts: {
        models: count('models'),
        agents: count('agents'),
        conversations: count('conversations'),
        memories: count('memories'),
        runs: count('runs'),
        knowledgeBases: count('knowledge_bases'),
      },
    };
  }
}
