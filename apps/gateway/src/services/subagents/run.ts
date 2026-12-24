import type { HarnessDb } from '@aster/db';
import type { ReasoningEffort, UsageInfo } from '@aster/contracts';
import type { AgentRow } from '../../repositories/agents.js';
import type { ModelRow } from '../../repositories/models.js';
import { RunRepository } from '../../repositories/runs.js';
import { getProvider } from '../../providers/factory.js';
import type { ProviderMessage, ToolCallPayload } from '../../providers/types.js';
import { getModelSecret } from '../../runtime/secrets/index.js';
import { executeTool, toProviderTools } from '../../runtime/tools/index.js';
import type { SkillContext } from '../../runtime/tools/types.js';

export type SubagentTaskInput = { title: string; prompt: string };

export type SubagentTaskResult = {
  title: string;
  ok: boolean;
  output: string;
  error?: string;
  subRunId: string;
  durationMs: number;
  steps: number;
  toolCalls: string[];
  usage?: UsageInfo;
};

/** 子 agent 只能使用只读工具：不会写文件、不会执行命令，也不允许递归再开子 agent */
const SUBAGENT_TOOL_WHITELIST = [
  'calculator',
  'current_time',
  'list_dir',
  'glob',
  'grep',
  'read_file',
  'read_image',
  'web_search',
  'web_fetch',
  'load_skill',
];

const MAX_SUBAGENT_TASKS = 4;
const MAX_SUBAGENT_STEPS = 6;
const SUBAGENT_RESULT_MAX_CHARS = 4000;
const SUBAGENT_PROMPT_MAX_CHARS = 8000;

function truncateForSubagent(text: string, maxChars = SUBAGENT_RESULT_MAX_CHARS): string {
  if (text.length <= maxChars) return text;
  const tail = Math.min(800, Math.floor(maxChars * 0.2));
  const head = maxChars - tail;
  return `${text.slice(0, head)}\n…[子任务结果过长，已裁剪 ${text.length - head - tail} 字符]…\n${text.slice(-tail)}`;
}

function safeParseJson(raw: string | undefined): Record<string, unknown> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function addUsage(total: UsageInfo | undefined, next: UsageInfo | undefined): UsageInfo | undefined {
  if (!next) return total;
  return {
    promptTokens: (total?.promptTokens ?? 0) + (next.promptTokens ?? 0),
    completionTokens: (total?.completionTokens ?? 0) + (next.completionTokens ?? 0),
  };
}

export type RunSubagentTasksInput = {
  db: HarnessDb;
  parentRunId: string;
  agent: AgentRow;
  model: ModelRow;
  workspaceRoot: string | null;
  dataDir: string;
  skills: SkillContext[];
  tasks: SubagentTaskInput[];
  reasoningEffort?: ReasoningEffort;
  signal?: AbortSignal;
};

/**
 * 并行运行多个子 agent 任务：
 * - 每个任务一个全新的上下文（只有系统提示 + 任务说明，不包含主对话历史）
 * - 只能使用只读工具；结果写入独立的 runs 行（conversation_id = NULL，parent_run_id = 主 run）
 * - 返回每个任务的最终结论，由主 agent 汇总
 */
export async function runSubagentTasks(input: RunSubagentTasksInput): Promise<SubagentTaskResult[]> {
  const tasks = input.tasks
    .map((task) => ({
      title: String(task.title ?? '').trim().slice(0, 120) || '子任务',
      prompt: String(task.prompt ?? '').trim().slice(0, SUBAGENT_PROMPT_MAX_CHARS),
    }))
    .filter((task) => task.prompt.length > 0)
    .slice(0, MAX_SUBAGENT_TASKS);
  if (tasks.length === 0) return [];

  const provider = getProvider({
    providerType: input.model.provider,
    modelName: input.model.modelName,
    baseUrl: input.model.baseUrl,
    apiKeyEnv: input.model.apiKeyEnv,
    apiKey: getModelSecret(input.model.id) ?? null,
  });
  const runs = new RunRepository(input.db);
  const allowedTools = SUBAGENT_TOOL_WHITELIST.filter((name) => input.agent.toolNames.includes(name));
  const providerTools = toProviderTools(allowedTools);
  const allowedSet = new Set(allowedTools);

  const systemPrompt = [
    '你是子 agent，负责完成主 agent 委派的一个独立子任务。',
    '你看不到主对话历史，只根据下面的任务说明行动；信息不足时基于已有上下文做合理假设，并在结论中明确说明。',
    '你只能使用只读工具（读文件、搜索、联网查询等）收集信息，不能修改文件，也不能执行命令。',
    '最终请输出一份简洁、结构化的结论：关键事实、依据（文件路径 / 链接）、以及未解决的问题。主 agent 会直接使用你的结论，不会再追问你。',
    input.workspaceRoot
      ? `<workspace>\n当前工作区：${input.workspaceRoot}\n文件工具使用相对工作区根目录的路径。\n</workspace>`
      : '<workspace>\n当前没有工作区，文件工具不可用，可用的只有计算、时间与联网工具。\n</workspace>',
    `<agent_role>\n${input.agent.systemPrompt.slice(0, 2000)}\n</agent_role>`,
  ].join('\n\n');

  const runOne = async (task: SubagentTaskInput): Promise<SubagentTaskResult> => {
    const startedAt = Date.now();
    const run = runs.create({
      conversationId: null,
      agentId: input.agent.id,
      modelId: input.model.id,
      input: task.prompt,
      parentRunId: input.parentRunId,
    });
    const steps: Record<string, unknown>[] = [];
    const toolCalls: string[] = [];
    let usage: UsageInfo | undefined;
    let finalText = '';

    try {
      const messages: ProviderMessage[] = [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: task.prompt },
      ];
      let finished = false;
      let streamed = '';

      for (let stepIndex = 0; stepIndex < MAX_SUBAGENT_STEPS; stepIndex += 1) {
        if (input.signal?.aborted) {
          const abortErr = new Error('运行已取消');
          abortErr.name = 'AbortError';
          throw abortErr;
        }
        let stepContent = '';
        let stepReasoning = '';
        let calls: ToolCallPayload[] = [];
        let stepUsage: UsageInfo | undefined;
        for await (const event of provider.stream(
          {
            model: input.model.modelName,
            messages,
            tools: providerTools.length > 0 ? providerTools : undefined,
            temperature: input.model.temperature,
            maxTokens: Math.min(input.model.maxOutputTokens, 4096),
            ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
          },
          input.signal,
        )) {
          if (event.type === 'reasoning') {
            stepReasoning += event.text;
          } else if (event.type === 'text') {
            stepContent += event.text;
            streamed += event.text;
          } else {
            stepContent = event.content || stepContent;
            calls = event.toolCalls;
            stepUsage = event.usage;
          }
        }
        const reasoningText = stepReasoning.trim();
        if (reasoningText) {
          steps.push({
            type: 'reasoning',
            step: stepIndex + 1,
            text: reasoningText,
            chars: reasoningText.length,
          });
        }
        if (stepUsage) usage = addUsage(usage, stepUsage);
        if (calls.length === 0) {
          finalText = stepContent.trim() || (reasoningText ? '子任务只返回了推理过程，没有生成最终结论。' : '');
          finished = true;
          break;
        }

        messages.push({ role: 'assistant', content: stepContent || null, tool_calls: calls });
        steps.push({ type: 'model', step: stepIndex + 1, status: 'tool_request', toolCount: calls.length });

        for (const call of calls) {
          const name = call.function.name;
          const args = safeParseJson(call.function.arguments);
          const toolStarted = Date.now();
          let outcome: { ok: boolean; result?: unknown; error?: string };
          if (!allowedSet.has(name)) {
            outcome = {
              ok: false,
              error: `子 agent 只能使用只读工具，已拒绝调用：${name}`,
            };
          } else {
            outcome = await executeTool(name, call.function.arguments, {
              signal: input.signal,
              workspaceRoot: input.workspaceRoot,
              dataDir: input.dataDir,
              skills: input.skills,
              runId: run.id,
              maxOutputChars: configSafeMaxOutputChars(),
            });
            if (name === 'read_image' && outcome.ok && outcome.result && typeof outcome.result === 'object') {
              const { dataUrl: _dataUrl, ...rest } = outcome.result as Record<string, unknown>;
              outcome = { ...outcome, result: rest };
            }
          }
          toolCalls.push(name);
          steps.push({
            type: 'tool',
            step: stepIndex + 1,
            callId: call.id,
            name,
            arguments: args,
            result: outcome.ok ? outcome.result : { error: outcome.error },
            status: outcome.ok ? 'completed' : 'failed',
            durationMs: Date.now() - toolStarted,
          });
          const payload = JSON.stringify(
            outcome.ok ? { ok: true, result: outcome.result } : { ok: false, error: outcome.error },
          );
          messages.push({ role: 'tool', content: truncateForSubagent(payload), tool_call_id: call.id, name });
        }
      }

      if (!finished) finalText = streamed.trim() || `子任务在 ${MAX_SUBAGENT_STEPS} 步内没有得出结论。`;
      runs.update(run.id, {
        status: 'succeeded',
        output: finalText,
        steps,
        usage: usage ?? null,
        completedAt: new Date().toISOString(),
      });
      return {
        title: task.title,
        ok: true,
        output: finalText,
        subRunId: run.id,
        durationMs: Date.now() - startedAt,
        steps: steps.length,
        toolCalls,
        ...(usage ? { usage } : {}),
      };
    } catch (error) {
      const aborted = error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
      const message = error instanceof Error ? error.message : String(error);
      runs.update(run.id, {
        status: aborted ? 'cancelled' : 'failed',
        output: finalText || null,
        error: message,
        steps,
        usage: usage ?? null,
        completedAt: new Date().toISOString(),
      });
      return {
        title: task.title,
        ok: false,
        output: finalText,
        error: message,
        subRunId: run.id,
        durationMs: Date.now() - startedAt,
        steps: steps.length,
        toolCalls,
        ...(usage ? { usage } : {}),
      };
    }
  };

  return Promise.all(tasks.map((task) => runOne(task)));
}

/** 子 agent 内单个工具结果字符上限（与主运行时保持量级一致） */
function configSafeMaxOutputChars(): number {
  return 6000;
}
