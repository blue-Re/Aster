import type { HarnessDb } from '@agent-harness/db';
import { HttpError, errorMessage } from '../../runtime/errors.js';
import { AgentRepository } from '../../repositories/agents.js';
import { ConversationRepository } from '../../repositories/conversations.js';
import { ModelRepository } from '../../repositories/models.js';
import { RunRepository, type RunRow } from '../../repositories/runs.js';
import {
  EvalRepository,
  type EvalAssertion,
  type EvalCaseResult,
  type EvalCaseRow,
  type EvalCheck,
  type EvalRunRow,
  type EvalSuiteRow,
} from '../../repositories/evals.js';
import { AgentRuntime } from '../agent-run/runtime.js';

export const EVAL_CASE_TIMEOUT_MS = 120_000;

export function evaluateAssertion(
  assertion: EvalAssertion,
  context: { output: string; tools: string[] },
): EvalCheck {
  const value = assertion.value;
  switch (assertion.type) {
    case 'contains': {
      const passed = context.output.includes(value);
      return { type: assertion.type, value, passed, ...(passed ? {} : { detail: '输出中不包含期望文本' }) };
    }
    case 'not_contains': {
      const passed = !context.output.includes(value);
      return { type: assertion.type, value, passed, ...(passed ? {} : { detail: '输出中出现了禁止文本' }) };
    }
    case 'regex': {
      try {
        const passed = new RegExp(value, 'i').test(context.output);
        return { type: assertion.type, value, passed, ...(passed ? {} : { detail: '输出未匹配正则' }) };
      } catch {
        return { type: assertion.type, value, passed: false, detail: '无效的正则表达式' };
      }
    }
    case 'tool_used': {
      const passed = context.tools.includes(value);
      return { type: assertion.type, value, passed, ...(passed ? {} : { detail: `未调用工具 ${value}` }) };
    }
    case 'tool_not_used': {
      const passed = !context.tools.includes(value);
      return { type: assertion.type, value, passed, ...(passed ? {} : { detail: `不应调用工具 ${value}` }) };
    }
    default:
      return { type: String((assertion as { type?: string }).type ?? 'unknown'), value, passed: false, detail: '未知断言类型' };
  }
}

function toolNamesFromRun(run: RunRow): string[] {
  const steps = Array.isArray(run.steps) ? (run.steps as Array<Record<string, unknown>>) : [];
  return steps
    .filter((step) => step.type === 'tool' && typeof step.name === 'string')
    .map((step) => String(step.name));
}

export type RunEvalOptions = { modelId?: string | null };

/** 运行一个评测套件：逐条执行用例、计算断言、落库结果 */
export async function runEvalSuite(
  db: HarnessDb,
  suiteId: string,
  options: RunEvalOptions = {},
): Promise<EvalRunRow> {
  const repo = new EvalRepository(db);
  const suite = repo.findSuite(suiteId);
  if (!suite) throw new HttpError(404, '评测套件不存在');
  const cases = repo.listCases(suiteId).filter((item) => item.enabled);
  const run = repo.createRun(suiteId, cases.length);

  const agents = new AgentRepository(db);
  const models = new ModelRepository(db);
  const conversations = new ConversationRepository(db);
  const runs = new RunRepository(db);
  const results: EvalCaseResult[] = [];

  const evaluateCase = async (testCase: EvalCaseRow): Promise<EvalCaseResult> => {
    const startedAt = Date.now();
    const base: EvalCaseResult = {
      caseId: testCase.id,
      name: testCase.name,
      input: testCase.input,
      passed: false,
      status: 'failed',
      output: '',
      error: null,
      checks: [],
      tools: [],
      runId: null,
      conversationId: null,
      durationMs: 0,
    };
    try {
      const agent =
        (testCase.agentId ? agents.findById(testCase.agentId) : null) ??
        agents.list().find((item) => item.enabled) ??
        agents.list()[0];
      if (!agent) throw new Error('没有可用的助手');
      const modelId = options.modelId ?? testCase.modelId ?? null;
      if (modelId && !models.findById(modelId)) throw new Error('用例指定的模型不存在');
      if (testCase.workspaceId && testCase.workspaceId.trim() === '') throw new Error('工作区 id 无效');

      const conversation = conversations.create(
        agent.id,
        `[评测] ${testCase.name}`.slice(0, 80),
        modelId,
        testCase.workspaceId ?? null,
      );
      conversations.update(conversation.id, { permissionMode: 'auto', memoryMode: 'off' });

      await new AgentRuntime(db).runTurn({
        conversationId: conversation.id,
        input: testCase.input,
        emit: () => undefined,
        signal: AbortSignal.timeout(EVAL_CASE_TIMEOUT_MS),
      });

      const latest = runs.list({ conversationId: conversation.id, limit: 1 })[0];
      const status = latest?.status ?? 'failed';
      const output = latest?.output ?? '';
      const tools = latest ? toolNamesFromRun(latest) : [];
      const checks = testCase.assertions.map((assertion) => evaluateAssertion(assertion, { output, tools }));
      const passed = status === 'succeeded' && checks.every((check) => check.passed);
      return {
        ...base,
        passed,
        status,
        output: output.slice(0, 20_000),
        error: latest?.error ?? null,
        checks,
        tools,
        runId: latest?.id ?? null,
        conversationId: conversation.id,
        durationMs: Date.now() - startedAt,
        usage: latest?.usage ?? null,
      };
    } catch (error) {
      return {
        ...base,
        error: errorMessage(error),
        durationMs: Date.now() - startedAt,
      };
    }
  };

  // 顺序执行，避免多个用例同时抢同一个本地模型
  for (const testCase of cases) results.push(await evaluateCase(testCase));

  const passedCount = results.filter((item) => item.passed).length;
  const failed = results.filter((item) => !item.passed);
  const summary =
    cases.length === 0
      ? '没有启用的用例'
      : failed.length === 0
        ? `${passedCount}/${cases.length} 全部通过`
        : `${passedCount}/${cases.length} 通过；未通过：${failed.map((item) => item.name).join('、')}`;

  return repo.finishRun(run.id, { status: 'completed', passed: passedCount, results, summary })!;
}

export type RunReplayOptions = { modelId?: string | null; agentId?: string | null };

export type ReplaySummary = {
  runId: string;
  conversationId: string | null;
  status: string;
  output: string;
  tools: string[];
  durationMs: number | null;
  usage: RunRow['usage'];
};

export type ReplayResult = {
  original: ReplaySummary;
  replay: ReplaySummary & { conversationId: string };
  sameOutput: boolean;
  sameTools: boolean;
  durationMs: number;
};

function summarizeRun(run: RunRow): ReplaySummary {
  const durationMs =
    run.startedAt && run.completedAt
      ? Math.max(0, new Date(run.completedAt).getTime() - new Date(run.startedAt).getTime())
      : null;
  return {
    runId: run.id,
    conversationId: run.conversationId,
    status: run.status,
    output: run.output ?? '',
    tools: toolNamesFromRun(run),
    durationMs,
    usage: run.usage,
  };
}

/**
 * 回放一条历史 run：用相同的输入（可选覆盖模型 / 助手）在新会话里重新执行一次，
 * 返回原运行与回放运行的对比（输出是否一致、工具调用是否一致）。
 */
export async function replayRun(
  db: HarnessDb,
  runId: string,
  overrides: RunReplayOptions = {},
): Promise<ReplayResult> {
  const runs = new RunRepository(db);
  const original = runs.findById(runId);
  if (!original) throw new HttpError(404, '运行记录不存在');
  const conversations = new ConversationRepository(db);
  const originalConversation = original.conversationId ? conversations.findById(original.conversationId) : null;
  const agents = new AgentRepository(db);
  const agentId = overrides.agentId ?? original.agentId ?? originalConversation?.agentId ?? null;
  const agent = agentId ? agents.findById(agentId) : null;
  if (!agent) throw new HttpError(400, '找不到原运行对应的助手，无法回放');
  const modelId = overrides.modelId !== undefined ? overrides.modelId : original.modelId;
  if (modelId && !new ModelRepository(db).findById(modelId)) throw new HttpError(400, '回放指定的模型不存在');

  const started = Date.now();
  const conversation = conversations.create(
    agent.id,
    `回放：${original.input.replace(/\s+/g, ' ').trim().slice(0, 40)}`,
    modelId ?? null,
    originalConversation?.workspaceId ?? null,
  );
  conversations.update(conversation.id, {
    permissionMode: originalConversation?.permissionMode ?? 'ask',
    memoryMode: 'off',
  });

  let replay: RunRow | null = null;
  let failure: string | null = null;
  try {
    await new AgentRuntime(db).runTurn({
      conversationId: conversation.id,
      input: original.input,
      emit: () => undefined,
      signal: AbortSignal.timeout(EVAL_CASE_TIMEOUT_MS),
    });
    replay = runs.list({ conversationId: conversation.id, limit: 1 })[0] ?? null;
  } catch (error) {
    failure = errorMessage(error);
  }
  if (!replay) {
    throw new HttpError(500, failure ?? '回放没有产生运行记录');
  }

  const originalSummary = summarizeRun(original);
  const replaySummary = summarizeRun(replay);
  return {
    original: originalSummary,
    replay: { ...replaySummary, conversationId: conversation.id },
    sameOutput: originalSummary.output.trim() === replaySummary.output.trim(),
    sameTools: JSON.stringify(originalSummary.tools) === JSON.stringify(replaySummary.tools),
    durationMs: Date.now() - started,
  };
}

/** 生成评测报告（Markdown） */
export function buildEvalReportMarkdown(suite: EvalSuiteRow, run: EvalRunRow): string {
  const lines: string[] = [
    `# 评测报告 · ${suite.name}`,
    '',
    `- 套件：${suite.name}（${suite.id}）`,
    `- 运行：${run.id}`,
    `- 状态：${run.status}`,
    `- 通过：${run.passed} / ${run.total}`,
    `- 开始：${run.startedAt}`,
    `- 结束：${run.completedAt ?? '—'}`,
    `- 摘要：${run.summary ?? '—'}`,
    '',
  ];
  for (const result of run.results) {
    lines.push(`## ${result.passed ? '✅ 通过' : '❌ 未通过'} · ${result.name}`, '');
    lines.push('**输入**', '', '```', result.input, '```', '');
    if (result.checks.length > 0) {
      lines.push('**断言**', '');
      for (const check of result.checks) {
        lines.push(`- ${check.passed ? '✅' : '❌'} \`${check.type}\`：\`${check.value}\`${check.detail ? `（${check.detail}）` : ''}`);
      }
      lines.push('');
    }
    lines.push(`**运行状态**：${result.status} · 耗时 ${result.durationMs} ms${result.tools.length ? ` · 工具：${result.tools.join('、')}` : ''}`, '');
    if (result.error) lines.push(`**错误**：${result.error}`, '');
    lines.push('**输出**', '', '```', result.output.slice(0, 4000) || '（无输出）', '```', '');
    if (result.conversationId) lines.push(`会话：\`${result.conversationId}\`${result.runId ? ` · run：\`${result.runId}\`` : ''}`, '');
    lines.push('---', '');
  }
  if (run.results.length === 0) lines.push('（没有可执行的用例）', '');
  lines.push('_断言类型：contains / not_contains / regex / tool_used / tool_not_used。_', '');
  return lines.join('\n');
}
