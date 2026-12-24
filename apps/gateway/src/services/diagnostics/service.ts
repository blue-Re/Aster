import type { HarnessDb } from '@agent-harness/db';
import { HARNESS_VERSION } from '@agent-harness/contracts';
import { config } from '../../config/index.js';
import { getComputerStatus } from '../../runtime/tools/computer-tools.js';
import { listTools } from '../../runtime/tools/index.js';
import { getSshCapability } from '../../runtime/tools/ssh-tool.js';
import { collectRules } from '../rules/service.js';

type RunStatsRow = {
  status: string;
  error: string | null;
  steps: string;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
};

type ErrorBreakdown = {
  category: string;
  label: string;
  count: number;
};

const ERROR_LABELS: Record<string, string> = {
  auth: '认证 / 权限',
  not_found: '模型或路径不存在',
  rate_limit: '限流 / 额度',
  timeout: '超时',
  network: '网络 / 断流',
  server: '服务端 5xx',
  invalid_request: '请求参数',
  context_length: '上下文超限',
  protocol: '响应协议异常',
  cancelled: '用户取消',
  other: '其他',
};

function number(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function percentile(values: number[], ratio: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1));
  return Math.round(sorted[index]);
}

function inferErrorCategory(row: RunStatsRow): string {
  if (!row.error) return 'other';
  try {
    const steps = JSON.parse(row.steps || '[]') as Array<Record<string, unknown>>;
    const step = [...steps].reverse().find((item) => item?.type === 'error' && typeof item.category === 'string');
    if (step?.category) return String(step.category);
  } catch {
    // 旧运行可能没有结构化步骤，继续按文本归类
  }
  const text = row.error.toLowerCase();
  if (/401|403|api key|unauthorized|forbidden|认证|权限/.test(text)) return 'auth';
  if (/404|模型不存在|base url/.test(text)) return 'not_found';
  if (/429|rate limit|quota|频繁|额度/.test(text)) return 'rate_limit';
  if (/超时|timeout|timed out/.test(text)) return 'timeout';
  if (/上下文|context length|too many tokens|token/.test(text)) return 'context_length';
  if (/json|sse|协议|响应格式|结束标记/.test(text)) return 'protocol';
  if (/5\d\d|服务暂时不可用|server error/.test(text)) return 'server';
  if (/无法连接|network|fetch failed|dns|tls|断流|interrupted/.test(text)) return 'network';
  return 'other';
}

export async function getDiagnosticsOverview(db: HarnessDb, options: { days?: number } = {}) {
  const days = Math.max(1, Math.min(90, Math.round(options.days ?? 14)));
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

  const one = (sql: string, ...params: Array<string | number>) =>
    ((db.prepare(sql).get(...params) ?? {}) as Record<string, unknown>);
  const modelStats = one(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END), 0) AS enabled,
            COALESCE(SUM(CASE WHEN enabled = 1 AND capabilities LIKE '%"tools"%' THEN 1 ELSE 0 END), 0) AS tool_capable,
            COALESCE(SUM(CASE WHEN enabled = 1 AND capabilities LIKE '%"vision"%' THEN 1 ELSE 0 END), 0) AS vision_capable,
            COALESCE(SUM(CASE WHEN enabled = 1 AND capabilities LIKE '%"embedding"%' THEN 1 ELSE 0 END), 0) AS embedding_capable
       FROM models`,
  );
  const knowledge = one(
    `SELECT
       (SELECT COUNT(*) FROM knowledge_bases) AS bases,
       (SELECT COUNT(*) FROM knowledge_documents) AS documents,
       (SELECT COUNT(*) FROM knowledge_chunks) AS chunks,
       (SELECT COUNT(*) FROM knowledge_documents WHERE index_status = 'embedded') AS embedded_documents,
       (SELECT COUNT(*) FROM knowledge_documents WHERE index_status = 'failed') AS failed_documents`,
  );
  const memory = one(
    `SELECT COALESCE(SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END), 0) AS active,
            COALESCE(SUM(CASE WHEN status = 'archived' THEN 1 ELSE 0 END), 0) AS archived
       FROM memories`,
  );
  const workspaces = one('SELECT COUNT(*) AS total FROM workspaces');
  const rules = collectRules({ dataDir: config.dataDir, db });

  const rows = db
    .prepare(
      `SELECT status, error, steps, started_at, completed_at, created_at
         FROM runs
        WHERE parent_run_id IS NULL AND created_at >= ?
        ORDER BY created_at DESC
        LIMIT 1000`,
    )
    .all(since) as unknown as RunStatsRow[];

  const durations: number[] = [];
  const errorCounts = new Map<string, number>();
  let succeeded = 0;
  let failed = 0;
  let cancelled = 0;
  let running = 0;
  let toolSteps = 0;

  for (const row of rows) {
    if (row.status === 'succeeded') succeeded += 1;
    else if (row.status === 'failed') {
      failed += 1;
      const category = inferErrorCategory(row);
      errorCounts.set(category, (errorCounts.get(category) ?? 0) + 1);
    } else if (row.status === 'cancelled') cancelled += 1;
    else running += 1;

    if (row.started_at && row.completed_at) {
      const duration = new Date(row.completed_at).getTime() - new Date(row.started_at).getTime();
      if (Number.isFinite(duration) && duration >= 0) durations.push(duration);
    }
    try {
      const steps = JSON.parse(row.steps || '[]') as Array<{ type?: string }>;
      toolSteps += steps.filter((step) => step?.type === 'tool').length;
    } catch {
      // ignore malformed legacy steps
    }
  }

  const finishedRuns = succeeded + failed + cancelled;
  const errorBreakdown: ErrorBreakdown[] = [...errorCounts.entries()]
    .map(([category, count]) => ({ category, label: ERROR_LABELS[category] ?? category, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  const [computer, ssh] = await Promise.all([getComputerStatus(), Promise.resolve(getSshCapability())]);

  return {
    generatedAt: new Date().toISOString(),
    runtime: {
      version: HARNESS_VERSION,
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      dataDir: config.dataDir,
    },
    capabilities: {
      models: {
        total: number(modelStats.total),
        enabled: number(modelStats.enabled),
        toolCapable: number(modelStats.tool_capable),
        visionCapable: number(modelStats.vision_capable),
        embeddingCapable: number(modelStats.embedding_capable),
      },
      tools: { total: listTools().length },
      computer,
      ssh,
      rules: {
        enabled: rules.enabled,
        files: rules.items.length,
        totalChars: rules.totalChars,
        workspaceCount: number(workspaces.total),
      },
      knowledge: {
        bases: number(knowledge.bases),
        documents: number(knowledge.documents),
        chunks: number(knowledge.chunks),
        embeddedDocuments: number(knowledge.embedded_documents),
        failedDocuments: number(knowledge.failed_documents),
      },
      memory: {
        active: number(memory.active),
        archived: number(memory.archived),
      },
    },
    quality: {
      windowDays: days,
      totalRuns: rows.length,
      succeeded,
      failed,
      cancelled,
      running,
      successRate: finishedRuns > 0 ? succeeded / finishedRuns : null,
      p50DurationMs: percentile(durations, 0.5),
      p95DurationMs: percentile(durations, 0.95),
      avgToolSteps: rows.length > 0 ? Number((toolSteps / rows.length).toFixed(2)) : 0,
      errorBreakdown,
    },
  };
}
