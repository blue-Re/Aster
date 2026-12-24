import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, statSync } from 'node:fs';
import type { HarnessDb } from '@aster/db';
import { storedAttachmentSchema } from '@aster/contracts';
import type {
  ContextPlan,
  MemoryEventItem,
  MessageImage,
  StoredAttachment,
  StreamEvent,
  UsageInfo,
} from '@aster/contracts';
import { config } from '../../config/index.js';
import { getProvider } from '../../providers/factory.js';
import type { ChatProvider, ProviderMessage, ProviderTool, ToolCallPayload } from '../../providers/types.js';
import { AgentRepository, type AgentRow } from '../../repositories/agents.js';
import { ConversationRepository, type ConversationRow } from '../../repositories/conversations.js';
import { MessageRepository, type MessageRow } from '../../repositories/messages.js';
import { ModelRepository, type ModelRow } from '../../repositories/models.js';
import { RunRepository } from '../../repositories/runs.js';
import { ApprovalRepository } from '../../repositories/approvals.js';
import { FileChangeRepository } from '../../repositories/file-changes.js';
import { WorkspaceRepository } from '../../repositories/workspaces.js';
import { HttpError, ProviderError, errorMessage, isAbortError } from '../../runtime/errors.js';
import { logger } from '../../runtime/logger/index.js';
import {
  evaluateMcpToolPolicy,
  evaluateToolPolicy,
  executeTool,
  summarizeToolCall,
  toProviderTools,
  type ToolPermissionMode,
} from '../../runtime/tools/index.js';
import type { SkillContext, ToolOutcome } from '../../runtime/tools/types.js';
import { waitForInteraction } from '../../runtime/interactions.js';
import { readFileText, resolveWorkspacePath } from '../../runtime/workspace.js';
import { KnowledgeService } from '../knowledge/service.js';
import { McpManager, type McpToolBinding } from '../mcp/manager.js';
import { extractMemoriesWithModel, mergeMemoryOps } from '../memory/extract.js';
import { extractByRules, type MemoryOp } from '../memory/rules.js';
import { MemoryService } from '../memory/service.js';
import { buildEngineeringBaselineBlock, collectRules, shouldInjectEngineeringBaseline } from '../rules/service.js';
import { buildSkillsBlock, listSkills } from '../skills/service.js';
import { runSubagentTasks, type SubagentTaskInput } from '../subagents/run.js';
import {
  AttachmentService,
  buildAttachmentContext,
  type ResolvedAttachment,
} from '../attachments/index.js';
import { isVisionImageMime } from '../attachments/extract.js';
import {
  assembleContext,
  fitMessagesToBudget,
  type AssembleResult,
  type HistoryMessage,
} from '../context/assembler.js';
import { buildTranscript, summarizeHistory } from '../context/summarize.js';
import { activeRuns } from './registry.js';
import { getModelSecret } from '../../runtime/secrets/index.js';

const TOOL_RESULT_MAX_CHARS = 8000;
const MEMORY_BLOCK_MAX_TOKENS = 800;
const KNOWLEDGE_BLOCK_MAX_TOKENS = 1000;
const MEMORY_RECALL_LIMIT = 8;
const KNOWLEDGE_RECALL_LIMIT = 5;

export function truncateToolResult(text: string, maxChars = config.toolResultMaxChars): string {
  if (text.length <= maxChars) return text;
  const tail = Math.min(1500, Math.floor(maxChars * 0.2));
  const head = maxChars - tail;
  return `${text.slice(0, head)}\n…[结果过长，已裁剪 ${text.length - head - tail} 字符]…\n${text.slice(-tail)}`;
}

/** 判断模型端点是不是"云端"（非本机 / 非局域网）；mock 视为本地 */
function isCloudEndpoint(baseUrl: string | null | undefined, provider: string): boolean {
  if (provider === 'mock') return false;
  if (!baseUrl) return false;
  try {
    const host = new URL(baseUrl).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (host === 'localhost' || host.endsWith('.localhost') || host === '::1' || host === '0.0.0.0') return false;
    if (host.endsWith('.local')) return false;
    if (/^(127\.|10\.|192\.168\.|169\.254\.)/.test(host)) return false;
    const match = host.match(/^172\.(\d+)\./);
    if (match && Number(match[1]) >= 16 && Number(match[1]) <= 31) return false;
    const cgnat = host.match(/^100\.(\d+)\./);
    if (cgnat && Number(cgnat[1]) >= 64 && Number(cgnat[1]) <= 127) return false;
    if (/^f[cd][0-9a-f]{2}:/i.test(host) || /^fe80:/i.test(host)) return false;
    return true;
  } catch {
    return true;
  }
}

function abortError(): Error {
  const error = new Error('运行已取消');
  error.name = 'AbortError';
  return error;
}

function normalizeTodos(raw: unknown): Array<{ content: string; status: 'pending' | 'in_progress' | 'done' }> {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, 50)
    .map((item): { content: string; status: 'pending' | 'in_progress' | 'done' } => {
      const record = (item ?? {}) as Record<string, unknown>;
      const content = String(record.content ?? '').trim();
      const status = record.status === 'in_progress' || record.status === 'done' ? record.status : 'pending';
      return { content, status };
    })
    .filter((item) => item.content)
    .map((item) => ({ ...item, content: item.content.slice(0, 300) }));
}

function safeParseJson(raw: string | undefined): unknown {
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function toHistoryMessage(row: MessageRow): HistoryMessage {
  return {
    seq: row.seq,
    role: row.role as HistoryMessage['role'],
    content: row.content,
    toolCalls: row.toolCalls,
    toolCallId: row.toolCallId,
    name: row.name,
  };
}

export type RunTurnParams = {
  conversationId: string;
  input: string;
  emit: (event: StreamEvent) => void;
  /** 外部取消（用户点停止 / 客户端断开） */
  signal?: AbortSignal;
  /** 重跑已有用户消息（重新生成 / 编辑重发 / 重试）：不重复插入用户消息 */
  reuseUserMessageId?: string;
  /** 计划模式：只输出计划，不调用工具 */
  planMode?: boolean;
  /** 当前用户消息附带的通用附件（已上传到本地附件目录） */
  attachments?: StoredAttachment[];
  /** 旧版图片附件协议，继续兼容已有客户端与历史重跑 */
  images?: MessageImage[];
};

/**
 * Agent 运行时：一次"用户消息 → 模型回复"的完整执行。
 * - 装配上下文（预算 + 召回 + 必要时压缩历史）
 * - 流式调用模型，循环执行工具调用（并行、参数校验、结果裁剪）
 * - 持久化消息与运行轨迹，处理取消与失败
 * - 运行结束后异步提炼记忆
 */
export class AgentRuntime {
  private readonly db: HarnessDb;
  private readonly agents: AgentRepository;
  private readonly conversations: ConversationRepository;
  private readonly messages: MessageRepository;
  private readonly models: ModelRepository;
  private readonly runs: RunRepository;
  private readonly memoryService: MemoryService;
  private readonly knowledgeService: KnowledgeService;
  private readonly fileChanges: FileChangeRepository;
  private readonly approvals: ApprovalRepository;
  private readonly workspaces: WorkspaceRepository;
  private readonly attachments = new AttachmentService();

  constructor(db: HarnessDb) {
    this.db = db;
    this.agents = new AgentRepository(db);
    this.conversations = new ConversationRepository(db);
    this.messages = new MessageRepository(db);
    this.models = new ModelRepository(db);
    this.runs = new RunRepository(db);
    this.memoryService = new MemoryService(db);
    this.knowledgeService = new KnowledgeService(db);
    this.fileChanges = new FileChangeRepository(db);
    this.approvals = new ApprovalRepository(db);
    this.workspaces = new WorkspaceRepository(db);
  }

  async runTurn(params: RunTurnParams): Promise<void> {
    const { conversationId, input, emit } = params;
    const conversation = this.conversations.findById(conversationId);
    if (!conversation) throw new HttpError(404, '会话不存在');
    const agent = this.agents.findById(conversation.agentId);
    if (!agent) throw new HttpError(404, '会话关联的 Agent 不存在');
    // 会话可以覆盖模型（对话内切换）；未覆盖时跟随 Agent 的默认模型
    const model = this.models.findById(conversation.modelId ?? agent.modelId);
    if (!model) throw new HttpError(404, conversation.modelId ? '会话指定的模型不存在' : 'Agent 关联的模型不存在');

    const workspace = conversation.workspaceId ? this.workspaces.findById(conversation.workspaceId) : null;
    const workspaceRoot = workspace?.path ?? null;
    const permissionMode: ToolPermissionMode = conversation.permissionMode ?? 'ask';
    const planMode = Boolean(params.planMode);
    const memoryEnabled = config.memoryExtraction !== 'off' && conversation.memoryMode !== 'off';
    const cloudModel = isCloudEndpoint(model.baseUrl, model.provider);
    const allowMemory = !cloudModel || conversation.allowMemoryToCloud;
    const allowKnowledge = !cloudModel || conversation.allowKnowledgeToCloud;
    const memoryScopes = Array.from(
      new Set(
        [
          agent.memoryScope || 'default',
          'default',
          conversation.workspaceId ? `workspace:${conversation.workspaceId}` : '',
          `agent:${agent.id}`,
        ].filter(Boolean),
      ),
    );
    const mountedKnowledgeBaseIds =
      conversation.knowledgeBaseIds ??
      (agent.knowledgeBaseIds && agent.knowledgeBaseIds.length > 0 ? agent.knowledgeBaseIds : undefined);

    const run = this.runs.create({
      conversationId,
      agentId: agent.id,
      modelId: model.id,
      input,
    });

    const abort = new AbortController();
    activeRuns.set(run.id, abort);
    const onExternalAbort = () => abort.abort();
    params.signal?.addEventListener('abort', onExternalAbort, { once: true });
    const signal = abort.signal;

    const steps: Record<string, unknown>[] = [];
    let streamedText = '';
    let usage: UsageInfo | undefined;
    let runFinished = false;

    try {
      // 1. 用户消息入库 + 自动标题（重跑时复用已有的用户消息，不重复插入）
      let userMessage: MessageRow;
      if (params.reuseUserMessageId) {
        const existing = this.messages.findById(params.reuseUserMessageId);
        if (!existing || existing.conversationId !== conversationId || existing.role !== 'user') {
          throw new HttpError(400, '要重跑的用户消息不存在');
        }
        this.messages.updateRunId(existing.id, run.id);
        userMessage = { ...existing, runId: run.id };
      } else {
        userMessage = this.messages.append({
          conversationId,
          seq: this.messages.nextSeq(conversationId),
          role: 'user',
          content: input,
          runId: run.id,
        });
        if (!conversation.title.trim() || conversation.title === '新对话') {
          const title =
            input
              .replace(/(?:^|\s)@[^\s@]+/g, ' ')
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 30) || input.replace(/\s+/g, ' ').trim().slice(0, 30);
          if (title) this.conversations.update(conversationId, { title });
        }
      }
      emit({ type: 'run_started', runId: run.id, conversationId, userMessageId: userMessage.id });

      // 附件在发送前已上传到本地附件目录；旧版内联图片仍在这里兼容落盘。
      const storedAttachments = this.attachments.resolveForTurn(
        params.attachments ?? [],
        params.images ?? [],
      );
      if (storedAttachments.length > 0) {
        steps.push({
          type: 'attachments',
          items: storedAttachments.map((item) => item.meta),
        });
      }

      // 2. 召回记忆与知识（记忆不只依赖当前句子的字面关键词）
      const priorUserContext = this.messages
        .listByConversation(conversationId)
        .filter((message) => message.id !== userMessage.id && message.role === 'user')
        .slice(-3)
        .map((message) => message.content.replace(/\s+/g, ' ').trim().slice(0, 500));
      const recentMemoryContext = [conversation.summary?.slice(0, 600) ?? '', ...priorUserContext]
        .filter(Boolean)
        .join('\n');
      const memoryHits = allowMemory
        ? await this.memoryService.recall(input, memoryScopes, MEMORY_RECALL_LIMIT, {
            recentContext: recentMemoryContext,
          })
        : [];
      const knowledgeHits = allowKnowledge
        ? await this.knowledgeService.search(input, mountedKnowledgeBaseIds, KNOWLEDGE_RECALL_LIMIT)
        : [];
      const memoryBlock = this.memoryService.buildContextBlock(memoryHits, MEMORY_BLOCK_MAX_TOKENS);
      const knowledgeBlock = this.knowledgeService.buildContextBlock(knowledgeHits, KNOWLEDGE_BLOCK_MAX_TOKENS);

      // 3. 装配上下文；超出预算时先压缩早期历史
      const capabilities = model.capabilities ?? [];
      // 四期：规则（AGENTS.md 等）自动注入；技能目录按需加载；已启用 MCP 服务端的工具直接可用
      const rules = collectRules({ dataDir: config.dataDir, workspaceRoot, db: this.db });
      const allSkills = listSkills({ dataDir: config.dataDir, workspaceRoot, db: this.db });
      const skillCatalog: SkillContext[] = allSkills
        .filter((skill) => skill.enabled)
        .map((skill) => ({
          id: skill.id,
          name: skill.name,
          description: skill.description,
          body: skill.body,
          dir: skill.dir,
        }));
      const skillsBlock = planMode ? '' : buildSkillsBlock(allSkills);
      const mcpManager = new McpManager(this.db);
      const mcpBindings: Map<string, McpToolBinding> = planMode ? new Map() : mcpManager.toolBindings();
      const builtinProviderTools = planMode
        ? []
        : capabilities.includes('tools')
          ? toProviderTools(agent.toolNames)
          : [];
      const mcpProviderTools: ProviderTool[] =
        planMode || !capabilities.includes('tools')
          ? []
          : [...mcpBindings.values()].map((binding) => ({
              type: 'function' as const,
              function: {
                name: binding.exposedName,
                description: `[MCP · ${binding.serverName}] ${binding.description}`,
                parameters: binding.inputSchema as Record<string, unknown>,
              },
            }));
      const tools: ProviderTool[] = [...builtinProviderTools, ...mcpProviderTools];
      const provider = getProvider({
        providerType: model.provider,
        modelName: model.modelName,
        baseUrl: model.baseUrl,
        apiKeyEnv: model.apiKeyEnv,
        apiKey: getModelSecret(model.id) ?? null,
      });

      const contextWindowTokens = conversation.contextWindowOverride ?? model.contextWindow;
      const currentAttachmentContext = await buildAttachmentContext(
        storedAttachments,
        capabilities.includes('vision'),
        Math.floor(contextWindowTokens * 0.55),
      );
      const previousAttachments = this.recentConversationAttachments(conversationId, userMessage.id);
      const historyAttachmentContext = previousAttachments.length > 0
        ? await buildAttachmentContext(
            previousAttachments,
            false,
            Math.floor(contextWindowTokens * 0.2),
            'history',
          )
        : '';
      const extraContext = [
        this.buildExtraContext(input, workspaceRoot, permissionMode, planMode),
        historyAttachmentContext,
        currentAttachmentContext,
      ]
        .filter(Boolean)
        .join('\n\n');
      const engineeringTask = shouldInjectEngineeringBaseline({
        agentId: agent.id,
        agentName: agent.name,
        agentDescription: agent.description,
        toolNames: agent.toolNames,
        userInput: input,
      });
      const engineeringBaseline = rules.enabled && engineeringTask ? buildEngineeringBaselineBlock() : '';
      const systemPrompt = [agent.systemPrompt, rules.block, engineeringBaseline, skillsBlock, extraContext]
        .filter(Boolean)
        .join('\n\n');
      let assembled = this.assemble(conversationId, systemPrompt, model, memoryBlock.block, knowledgeBlock.block, tools);
      let compaction: { summarized: boolean; upToSeq: number; messageCount: number } | undefined;

      if (assembled.needsCompaction) {
        emit({ type: 'context_compacting' });
        compaction = await this.compactHistory(
          conversationId,
          assembled.compactUpToSeq,
          provider,
          model,
          signal,
        );
        assembled = this.assemble(conversationId, systemPrompt, model, memoryBlock.block, knowledgeBlock.block, tools);
      }

      const plan: ContextPlan = {
        ...assembled.plan,
        memoryHits: memoryHits.length,
        knowledgeHits: knowledgeHits.length,
        compacted: assembled.plan.compacted || Boolean(compaction?.summarized),
      };
      const knowledgeSources = knowledgeHits.slice(0, KNOWLEDGE_RECALL_LIMIT).map((hit, index) => ({
        index: index + 1,
        chunkId: hit.id,
        documentId: hit.documentId,
        title: hit.title,
        snippet: hit.content.slice(0, 400),
        score: hit.score,
      }));
      emit({ type: 'context', plan, knowledgeSources, ...(compaction ? { compaction } : {}) });
      steps.push({ type: 'context', plan, knowledgeSources, ...(compaction ? { compaction } : {}) });
      if (planMode) steps.push({ type: 'plan_mode' });

      // 4. 工具循环
      const messages = [...assembled.messages];
      const visionImages: ResolvedAttachment[] = capabilities.includes('vision')
        ? storedAttachments.filter((item) => isVisionImageMime(item.meta.mime))
        : [];
      if (visionImages.length > 0) {
        let latestUserIndex = -1;
        for (let i = messages.length - 1; i >= 0; i -= 1) {
          if (messages[i]?.role === 'user') {
            latestUserIndex = i;
            break;
          }
        }
        if (latestUserIndex >= 0) {
          const original = messages[latestUserIndex];
          const originalText = typeof original.content === 'string' ? original.content : input;
          messages[latestUserIndex] = {
            role: 'user',
            content: [
              { type: 'text', text: originalText },
              ...visionImages.map((image) => ({
                type: 'image_url' as const,
                image_url: { url: this.attachments.toDataUrl(image) },
              })),
            ],
          };
        }
      }
      const inputBudget = assembled.plan.inputBudget;
      const reasoningEffort =
        capabilities.includes('reasoning') &&
        conversation.reasoningEffort &&
        conversation.reasoningEffort !== 'auto' &&
        (model.reasoningEfforts ?? []).includes(conversation.reasoningEffort)
          ? conversation.reasoningEffort
          : undefined;
      let finalText = '';
      let finished = false;

      for (let stepIndex = 0; stepIndex < agent.maxSteps; stepIndex += 1) {
        let stepContent = '';
        let stepReasoning = '';
        let toolCalls: ToolCallPayload[] = [];
        let stepUsage: UsageInfo | undefined;
        let stepFinishReason: string | undefined;

        for await (const event of provider.stream(
          {
            model: model.modelName,
            messages,
            tools: tools.length > 0 ? tools : undefined,
            temperature: model.temperature,
            maxTokens: model.maxOutputTokens,
            ...(reasoningEffort ? { reasoningEffort } : {}),
          },
          signal,
        )) {
          if (event.type === 'reasoning') {
            stepReasoning += event.text;
            emit({ type: 'reasoning_delta', text: event.text });
          } else if (event.type === 'text') {
            stepContent += event.text;
            streamedText += event.text;
            emit({ type: 'message_delta', text: event.text });
          } else {
            stepContent = event.content || stepContent;
            toolCalls = event.toolCalls;
            stepUsage = event.usage;
            stepFinishReason = event.finishReason;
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

        if (stepUsage && (stepUsage.promptTokens !== undefined || stepUsage.completionTokens !== undefined)) {
          usage = stepUsage;
          emit({ type: 'usage', ...stepUsage });
        }

        if (toolCalls.length === 0) {
          if (!stepContent.trim() && reasoningText) {
            throw new Error(
              stepFinishReason === 'length'
                ? '模型在推理阶段用完了输出预算，未生成最终回答。请提高最大输出 token，或降低推理强度 / 关闭推理。'
                : '模型只返回了推理过程，未生成最终回答。',
            );
          }
          finalText = stepContent;
          finished = true;
          break;
        }

        // assistant 的 tool_calls 消息入库并进入上下文
        messages.push({ role: 'assistant', content: stepContent || null, tool_calls: toolCalls });
        this.messages.append({
          conversationId,
          seq: this.messages.nextSeq(conversationId),
          role: 'assistant',
          content: stepContent,
          toolCalls,
          runId: run.id,
        });
        steps.push({ type: 'model', step: stepIndex + 1, status: 'tool_request', toolCount: toolCalls.length });

        const parsedCalls = toolCalls.map((call) => ({
          call,
          args: (safeParseJson(call.function.arguments) ?? {}) as Record<string, unknown>,
        }));
        for (const { call, args } of parsedCalls) {
          emit({ type: 'tool_call', callId: call.id, name: call.function.name, arguments: args });
        }

        // 逐个执行工具：先过权限策略（审批 / 拒绝），再执行，并记录文件改动
        for (const { call, args } of parsedCalls) {
          const name = call.function.name;
          const startedAt = Date.now();
          let outcome: ToolOutcome;

          if (name === 'ask_user_question') {
            const question = String(args.question ?? '').slice(0, 4000);
            const options = Array.isArray(args.options) ? args.options.slice(0, 10).map((item) => String(item)) : undefined;
            const questionId = `q_${randomUUID()}`;
            steps.push({
              type: 'question',
              step: stepIndex + 1,
              callId: call.id,
              questionId,
              question,
              ...(options && options.length > 0 ? { options } : {}),
            });
            emit({
              type: 'question',
              questionId,
              question,
              ...(options && options.length > 0 ? { options } : {}),
            });
            const answer = await waitForInteraction<string>(`question:${questionId}`, signal);
            steps.push({ type: 'question_answer', step: stepIndex + 1, callId: call.id, questionId, answer });
            outcome = { ok: true, result: { answer } };
          } else if (name === 'todo_write') {
            const todos = normalizeTodos(args.todos);
            steps.push({ type: 'todo', step: stepIndex + 1, items: todos });
            emit({ type: 'todo', items: todos });
            outcome = { ok: true, result: { todos } };
          } else if (name === 'run_subagent') {
            const rawTasks = Array.isArray(args.tasks) ? args.tasks : [];
            const subTasks: SubagentTaskInput[] = rawTasks
              .slice(0, 4)
              .map((item) => {
                const record = (item ?? {}) as Record<string, unknown>;
                return {
                  title: String(record.title ?? '子任务').trim().slice(0, 120) || '子任务',
                  prompt: String(record.prompt ?? '').trim().slice(0, 8000),
                };
              })
              .filter((task) => task.prompt.length > 0);
            if (subTasks.length === 0) {
              outcome = {
                ok: false,
                error: 'run_subagent 需要至少一个包含 prompt 的子任务（tasks: [{ title, prompt }]）',
              };
            } else {
              const subResults = await runSubagentTasks({
                db: this.db,
                parentRunId: run.id,
                agent,
                model,
                workspaceRoot,
                dataDir: config.dataDir,
                skills: skillCatalog,
                tasks: subTasks,
                ...(reasoningEffort ? { reasoningEffort } : {}),
                signal,
              });
              const summaries = subResults.map((item) => ({
                title: item.title,
                ok: item.ok,
                output: item.output,
                ...(item.error ? { error: item.error } : {}),
                subRunId: item.subRunId,
                durationMs: item.durationMs,
                steps: item.steps,
                toolCalls: item.toolCalls,
              }));
              steps.push({ type: 'subagent', step: stepIndex + 1, callId: call.id, tasks: summaries });
              emit({
                type: 'subagent',
                callId: call.id,
                tasks: summaries.map((item) => ({
                  title: item.title,
                  ok: item.ok,
                  output: item.output,
                  ...(item.error ? { error: item.error } : {}),
                  subRunId: item.subRunId,
                  durationMs: item.durationMs,
                  steps: item.steps,
                })),
              });
              const anyOk = summaries.some((item) => item.ok);
              outcome = {
                ok: anyOk,
                result: { tasks: summaries },
                ...(anyOk ? {} : { error: '所有子任务都执行失败' }),
              };
            }
          } else {
            const mcpBinding = mcpBindings.get(name);
            const policy = mcpBinding
              ? evaluateMcpToolPolicy(name, args, {
                  mode: permissionMode,
                  serverName: mcpBinding.serverName,
                  toolName: mcpBinding.toolName,
                })
              : evaluateToolPolicy(name, args, { mode: permissionMode, workspaceRoot });
            let action = policy.action;

            const runTool = async (): Promise<ToolOutcome> => {
              if (mcpBinding) {
                const mcpOutcome = await mcpManager.callTool(
                  mcpBinding.serverId,
                  mcpBinding.toolName,
                  args,
                  { signal },
                );
                if (mcpOutcome.ok) return { ok: true, result: mcpOutcome.result };
                return { ok: false, error: mcpOutcome.error ?? 'MCP 工具调用失败' };
              }
              return executeTool(name, call.function.arguments, {
                signal,
                workspaceRoot,
                conversationId,
                runId: run.id,
                dataDir: config.dataDir,
                skills: skillCatalog,
                onOutput: (chunk) =>
                  emit({ type: 'tool_output', callId: call.id, stream: chunk.stream, text: chunk.text }),
              });
            };

            // 持久化的"总是允许"规则（不影响 high risk 的 run_command：危险命令每次都要确认）
            if (action === 'ask') {
              for (const key of this.approvalRuleKeys(name, conversationId, conversation.workspaceId)) {
                if (this.approvals.findRule(key)) {
                  const oneOffHighRisk = policy.risk === 'high' && (name === 'run_command' || name === 'computer' || name === 'ssh_exec');
                  if (!oneOffHighRisk) action = 'allow';
                  break;
                }
              }
            }

            if (action === 'deny') {
              outcome = { ok: false, error: policy.reason ?? '权限策略拒绝了这次工具调用' };
            } else if (action === 'ask') {
              const approvalId = `apr_${randomUUID()}`;
              this.approvals.create({
                id: approvalId,
                runId: run.id,
                callId: call.id,
                toolName: name,
                arguments: args,
                summary: policy.summary,
                risk: policy.risk,
              });
              this.runs.update(run.id, { status: 'waiting_approval' });
              emit({
                type: 'approval_request',
                approvalId,
                callId: call.id,
                tool: name,
                arguments: args,
                summary: policy.summary,
                risk: policy.risk,
                ...(policy.reason ? { reason: policy.reason } : {}),
              });

              let decision: string;
              try {
                decision = await waitForInteraction<string>(`approval:${approvalId}`, signal);
              } catch (error) {
                this.approvals.cancelPendingForRun(run.id);
                throw error;
              }
              this.approvals.decide(approvalId, decision);
              this.runs.update(run.id, { status: 'running' });
              emit({ type: 'approval_result', approvalId, callId: call.id, decision });

              const allowed = decision !== 'deny';
              steps.push({
                type: 'approval',
                step: stepIndex + 1,
                callId: call.id,
                approvalId,
                name,
                arguments: args,
                summary: policy.summary,
                risk: policy.risk,
                decision,
                status: allowed ? 'allowed' : 'denied',
              });

              if (!allowed) {
                outcome = { ok: false, error: '用户拒绝了这次操作。请尊重用户的决定，不要重复尝试同样的操作。' };
              } else {
                if (decision === 'allow_session') {
                  this.approvals.addRule({
                    key: `session:${conversationId}:${name}`,
                    scope: 'session',
                    toolName: name,
                    conversationId,
                  });
                } else if (decision === 'allow_workspace' && conversation.workspaceId) {
                  this.approvals.addRule({
                    key: `workspace:${conversation.workspaceId}:${name}`,
                    scope: 'workspace',
                    toolName: name,
                    workspaceId: conversation.workspaceId,
                  });
                } else if (decision === 'allow_global') {
                  this.approvals.addRule({ key: `global:${name}`, scope: 'global', toolName: name });
                }
                outcome = await runTool();
              }
            } else {
              outcome = await runTool();
            }
          }

          let imageDataUrl: string | undefined;
          let imageMessageLabel = '';
          const returnsImage =
            name === 'read_image' || (name === 'computer' && String(args.action ?? '') === 'screenshot');
          if (returnsImage && outcome.ok && outcome.result && typeof outcome.result === 'object') {
            const rawResult = outcome.result as Record<string, unknown>;
            if (typeof rawResult.dataUrl === 'string') {
              imageDataUrl = rawResult.dataUrl;
              const { dataUrl: _dataUrl, ...rest } = rawResult;
              const fromComputer = name === 'computer';
              imageMessageLabel = fromComputer
                ? `computer 截取的当前屏幕（${String(rawResult.file ?? 'screenshot')}）`
                : `read_image 读取的图片（${String(args.path ?? '')}）`;
              outcome = {
                ...outcome,
                result: {
                  ...rest,
                  note: capabilities.includes('vision')
                    ? fromComputer
                      ? '截图将作为多模态输入附在下一轮消息里'
                      : '图片将作为多模态输入附在下一轮消息里'
                    : fromComputer
                      ? '当前模型未声明 vision 能力，无法查看截图；只返回截图元信息'
                      : '当前模型未声明 vision 能力，只返回图片元信息',
                },
              };
            }
          }

          const durationMs = Date.now() - startedAt;
          if (outcome.fileChanges && outcome.fileChanges.length > 0) {
            this.fileChanges.record(run.id, conversationId, outcome.fileChanges);
          }
          const changeSummaries = (outcome.fileChanges ?? []).map((change) => ({
            path: change.path,
            changeType: change.changeType,
            added: change.added,
            removed: change.removed,
            diff: change.diff,
          }));
          emit({
            type: 'tool_result',
            callId: call.id,
            name,
            ok: outcome.ok,
            result: outcome.ok ? outcome.result : outcome.error,
            durationMs,
            ...(changeSummaries.length > 0 ? { fileChanges: changeSummaries } : {}),
          });
          steps.push({
            type: 'tool',
            step: stepIndex + 1,
            callId: call.id,
            name,
            arguments: args,
            result: outcome.ok ? outcome.result : { error: outcome.error },
            status: outcome.ok ? 'completed' : 'failed',
            durationMs,
            ...(changeSummaries.length > 0 ? { fileChanges: changeSummaries } : {}),
          });

          const resultPayload = JSON.stringify(
            outcome.ok ? { ok: true, result: outcome.result } : { ok: false, error: outcome.error },
          );
          const resultText = truncateToolResult(resultPayload);
          messages.push({ role: 'tool', content: resultText, tool_call_id: call.id, name });
          this.messages.append({
            conversationId,
            seq: this.messages.nextSeq(conversationId),
            role: 'tool',
            content: resultText,
            toolCallId: call.id,
            name,
            runId: run.id,
          });

          if (imageDataUrl && capabilities.includes('vision')) {
            messages.push({
              role: 'user',
              content: [
                { type: 'text', text: `这是 ${imageMessageLabel}：` },
                { type: 'image_url', image_url: { url: imageDataUrl } },
              ],
            });
          }

          if (signal.aborted) throw abortError();
        }

        // 工具循环中途的预算保护
        const fitted = fitMessagesToBudget(messages, inputBudget);
        if (fitted.stubbed || fitted.droppedGroups > 0) {
          messages.length = 0;
          messages.push(...fitted.messages);
          steps.push({ type: 'context_trim', stubbed: fitted.stubbed, droppedGroups: fitted.droppedGroups });
        }
      }

      if (!finished) {
        finalText = streamedText.trim() || '已达到最大步骤数，但没有生成最终回答。';
      }

      // 5. 最终回答入库
      this.messages.append({
        conversationId,
        seq: this.messages.nextSeq(conversationId),
        role: 'assistant',
        content: finalText,
        runId: run.id,
      });

      // 6. 记忆提炼（失败不影响回答交付；被取消时跳过）
      let memoryItems: MemoryEventItem[] = [];
      if (memoryEnabled && finalText.trim()) {
        memoryItems = await this.extractMemories(
          provider,
          model,
          input,
          finalText,
          agent.memoryScope,
          signal,
          conversationId,
          { userMessageSeq: userMessage.seq, includeExisting: allowMemory },
        );
        if (memoryItems.length > 0) {
          steps.push({ type: 'memory', items: memoryItems });
          emit({ type: 'memory', items: memoryItems });
        }
      }
      if (memoryHits.length > 0) {
        this.memoryService.markUsed(memoryHits.map((hit) => hit.id));
      }

      this.runs.update(run.id, {
        status: 'succeeded',
        output: finalText,
        steps,
        usage: usage ?? null,
        completedAt: new Date().toISOString(),
      });
      this.conversations.touch(conversationId);
      runFinished = true;
      emit({ type: 'done', runId: run.id, status: 'succeeded', output: finalText, usage });
    } catch (error) {
      if (isAbortError(error) && !runFinished) {
        // 用户取消：保存已生成的部分内容
        if (streamedText.trim()) {
          this.messages.append({
            conversationId,
            seq: this.messages.nextSeq(conversationId),
            role: 'assistant',
            content: `${streamedText.trim()}\n\n（已停止生成）`,
            runId: run.id,
          });
        }
        this.runs.update(run.id, {
          status: 'cancelled',
          output: streamedText || null,
          steps,
          usage: usage ?? null,
          completedAt: new Date().toISOString(),
        });
        emit({ type: 'done', runId: run.id, status: 'cancelled', output: streamedText, usage });
      } else {
        const message = errorMessage(error);
        const providerError = error instanceof ProviderError ? error : null;
        if (providerError) {
          steps.push({
            type: 'error',
            category: providerError.category,
            code: providerError.code,
            httpStatus: providerError.status,
            retryable: providerError.retryable,
          });
        }
        logger.error({ err: error, runId: run.id }, 'Agent run failed');
        this.runs.update(run.id, {
          status: 'failed',
          error: message,
          steps,
          usage: usage ?? null,
          completedAt: new Date().toISOString(),
        });
        emit({
          type: 'error',
          message,
          ...(providerError
            ? {
                category: providerError.category,
                code: providerError.code,
                ...(providerError.status !== undefined ? { httpStatus: providerError.status } : {}),
                retryable: providerError.retryable,
              }
            : {}),
        });
        emit({ type: 'done', runId: run.id, status: 'failed', output: streamedText, usage });
      }
    } finally {
      activeRuns.delete(run.id);
      this.approvals.cancelPendingForRun(run.id);
      params.signal?.removeEventListener('abort', onExternalAbort);
    }
  }

  private assemble(
    conversationId: string,
    systemPrompt: string,
    model: ModelRow,
    memoryBlock: string,
    knowledgeBlock: string,
    tools: ProviderTool[],
  ): AssembleResult {
    const conversation = this.conversations.findById(conversationId)!;
    const history = this.messages
      .listByConversation(conversationId)
      .filter((message) => message.role !== 'system')
      .map(toHistoryMessage);
    return assembleContext({
      systemPrompt,
      memoryBlock,
      knowledgeBlock,
      summary: conversation.summary,
      summaryUntilSeq: conversation.summaryUntilSeq,
      history,
      tools,
      windowTokens: conversation.contextWindowOverride ?? model.contextWindow,
      maxOutputTokens: model.maxOutputTokens,
    });
  }

  /** 读取最近几条用户消息的附件，供后续追问继续引用；避免图片重复进入视觉输入。 */
  private recentConversationAttachments(
    conversationId: string,
    currentUserMessageId: string,
  ): ResolvedAttachment[] {
    const userMessages = this.messages
      .listByConversation(conversationId)
      .filter((message) => message.role === 'user' && message.id !== currentUserMessageId && message.runId);
    const recent: ResolvedAttachment[] = [];
    const seen = new Set<string>();

    for (let index = userMessages.length - 1; index >= 0 && recent.length < 6; index -= 1) {
      const run = this.runs.findById(userMessages[index].runId!);
      const step = run?.steps.find((item) => (item as { type?: string })?.type === 'attachments') as
        | { items?: unknown }
        | undefined;
      if (!step || !Array.isArray(step.items)) continue;
      const section: ResolvedAttachment[] = [];
      for (const raw of step.items) {
        if (recent.length + section.length >= 6) break;
        const parsed = storedAttachmentSchema.safeParse(raw);
        if (!parsed.success || seen.has(parsed.data.id)) continue;
        const resolved = this.attachments.readDescriptor(parsed.data);
        if (!resolved) continue;
        seen.add(parsed.data.id);
        section.push(resolved);
      }
      recent.unshift(...section);
    }
    return recent.slice(-6);
  }

  private approvalRuleKeys(toolName: string, conversationId: string, workspaceId: string | null): string[] {
    const keys = [`session:${conversationId}:${toolName}`];
    if (workspaceId) keys.push(`workspace:${workspaceId}:${toolName}`);
    keys.push(`global:${toolName}`);
    return keys;
  }

  /** 工作区说明 + @ 引用 + 计划模式的系统提示附加块 */
  private buildExtraContext(
    input: string,
    workspaceRoot: string | null,
    permissionMode: ToolPermissionMode,
    planMode: boolean,
  ): string {
    const sections: string[] = [];
    if (workspaceRoot) {
      const modeLabel =
        permissionMode === 'readonly'
          ? '只读（不能写文件、不能执行命令）'
          : permissionMode === 'auto'
            ? '自动（工作区内写文件/命令自动允许；危险命令仍需用户确认）'
            : '每步询问（写文件与执行命令前会请用户确认）';
      sections.push(
        `<workspace_context>\n当前工作区：${workspaceRoot}\n权限模式：${modeLabel}\n文件工具使用相对工作区根目录的路径；修改文件前先用 read_file / grep 了解现状，修改后尽量运行命令验证。\n</workspace_context>`,
      );
    } else {
      sections.push(
        '<workspace_context>\n当前对话还没有选择工作区。文件与命令工具暂不可用；如果需要操作文件，请先让用户在顶部选择工作区。\n</workspace_context>',
      );
    }

    const refs = this.buildReferencesBlock(input, workspaceRoot);
    if (refs) sections.push(refs);
    if (planMode) {
      sections.push(
        '<plan_mode>\n当前处于「计划模式」：只输出清晰的执行计划（步骤、涉及文件、验证方式），不要调用任何工具，也不要假装已经执行。\n</plan_mode>',
      );
    }
    return sections.join('\n\n');
  }

  /** 解析消息里的 @path 与 @conv:<id> 引用，注入为上下文 */
  private buildReferencesBlock(input: string, workspaceRoot: string | null): string {
    const tokens = [...input.matchAll(/(?:^|\s)@([^\s@]+)/g)].map((match) => match[1]).slice(0, 8);
    if (tokens.length === 0) return '';
    const fileSections: string[] = [];
    const convSections: string[] = [];
    const kbSections: string[] = [];
    const memorySections: string[] = [];
    for (const token of tokens) {
      if (token.startsWith('kb:')) {
        const digest = this.knowledgeService.getBaseDigest(token.slice(3));
        if (digest) kbSections.push(`【知识库】\n${digest}`);
        continue;
      }
      if (token.startsWith('memory:')) {
        let keyword = token.slice('memory:'.length);
        try {
          keyword = decodeURIComponent(keyword);
        } catch {
          // 保留原文
        }
        if (keyword) {
          const hits = this.memoryService.search(keyword, ['default', 'agent:any'], 5);
          const scopedHits = hits.length > 0 ? hits : this.memoryService.search(keyword, ['default'], 5);
          if (scopedHits.length > 0) {
            memorySections.push(`【记忆：${keyword}】\n${scopedHits.map((hit) => `- ${hit.content}`).join('\n')}`);
          }
        }
        continue;
      }
      if (token.startsWith('conv:')) {
        const conversation = this.conversations.findById(token.slice(5));
        if (!conversation) continue;
        const messages = this.messages
          .listByConversation(conversation.id)
          .filter((message) => message.role === 'user' || message.role === 'assistant')
          .slice(-8);
        const transcript = messages
          .map((message) => `${message.role === 'user' ? '用户' : '助手'}：${message.content.slice(0, 800)}`)
          .join('\n');
        convSections.push(`【会话：${conversation.title}】\n${transcript}`);
        continue;
      }
      if (!workspaceRoot) continue;
      const resolved = resolveWorkspacePath(workspaceRoot, token);
      if (!resolved.inside || !existsSync(resolved.abs)) continue;
      try {
        const stats = statSync(resolved.abs);
        if (stats.isDirectory()) {
          const names = readdirSync(resolved.abs, { withFileTypes: true })
            .filter((entry) => !entry.name.startsWith('.') && entry.name !== 'node_modules' && entry.name !== '.git')
            .slice(0, 60)
            .map((entry) => `${entry.isDirectory() ? '[dir] ' : ''}${entry.name}`);
          fileSections.push(`【目录：${resolved.rel}】\n${names.join('\n')}`);
          continue;
        }
        if (!stats.isFile()) continue;
        const text = readFileText(resolved.abs, 30_000).slice(0, 6000);
        fileSections.push(`【文件：${resolved.rel}】\n${text}`);
      } catch {
        // 跳过无法读取的引用
      }
    }
    const allSections = [...fileSections, ...kbSections, ...memorySections, ...convSections];
    if (allSections.length === 0) return '';
    return `<referenced_context>\n用户在消息中引用了以下内容（@ 引用）：\n${allSections.join('\n\n')}\n</referenced_context>`;
  }

  /** 手动压缩：把当前对话里的历史消息压成滚动摘要 */
  async compactConversation(
    conversationId: string,
  ): Promise<{ summarized: boolean; upToSeq: number; messageCount: number; summary: string | null }> {
    const conversation = this.conversations.findById(conversationId);
    if (!conversation) throw new HttpError(404, '会话不存在');
    const agent = this.agents.findById(conversation.agentId);
    if (!agent) throw new HttpError(404, '会话关联的 Agent 不存在');
    const model = this.models.findById(conversation.modelId ?? agent.modelId);
    if (!model) throw new HttpError(404, '关联的模型不存在');
    const messages = this.messages.listByConversation(conversationId);
    const lastSeq = messages.reduce((max, message) => Math.max(max, message.seq), 0);
    if (lastSeq <= conversation.summaryUntilSeq) {
      return { summarized: false, upToSeq: conversation.summaryUntilSeq, messageCount: 0, summary: conversation.summary };
    }
    const provider = getProvider({
      providerType: model.provider,
      modelName: model.modelName,
      baseUrl: model.baseUrl,
      apiKeyEnv: model.apiKeyEnv,
      apiKey: getModelSecret(model.id) ?? null,
    });
    const result = await this.compactHistory(conversationId, lastSeq, provider, model, new AbortController().signal);
    const fresh = this.conversations.findById(conversationId);
    return { ...result, summary: fresh?.summary ?? null };
  }

  private async compactHistory(
    conversationId: string,
    compactUpToSeq: number,
    provider: ChatProvider,
    model: ModelRow,
    signal: AbortSignal,
  ): Promise<{ summarized: boolean; upToSeq: number; messageCount: number }> {
    const conversation = this.conversations.findById(conversationId)!;
    const all = this.messages
      .listByConversation(conversationId)
      .filter((message) => message.role !== 'system');
    const toSummarize = all.filter(
      (message) => message.seq > conversation.summaryUntilSeq && message.seq <= compactUpToSeq,
    );
    if (toSummarize.length === 0) {
      return { summarized: false, upToSeq: compactUpToSeq, messageCount: 0 };
    }

    try {
      const transcript = buildTranscript(toSummarize.map(toHistoryMessage));
      const summary = await summarizeHistory(
        provider,
        model.modelName,
        conversation.summary,
        transcript,
        AbortSignal.any([signal, AbortSignal.timeout(config.internalModelTimeoutMs)]),
      );
      this.conversations.update(conversationId, { summary, summaryUntilSeq: compactUpToSeq });
      return { summarized: true, upToSeq: compactUpToSeq, messageCount: toSummarize.length };
    } catch (error) {
      if (signal.aborted) throw error; // 用户取消：向上抛出
      logger.warn({ err: error }, 'History compaction failed; continuing with truncated history');
      return { summarized: false, upToSeq: compactUpToSeq, messageCount: toSummarize.length };
    }
  }

  private async extractMemories(
    provider: ChatProvider,
    model: ModelRow,
    userInput: string,
    assistantOutput: string,
    scope: string,
    signal: AbortSignal,
    conversationId: string,
    options: { userMessageSeq: number; includeExisting: boolean },
  ): Promise<MemoryEventItem[]> {
    try {
      // 云端模型不允许读取本地记忆时，不要把已有记忆内容发给它做去重。
      const existing = options.includeExisting
        ? this.memoryService
            .list(scope)
            .slice(0, 30)
            .map((memory) => ({ key: memory.key, content: memory.content, kind: memory.kind }))
        : [];

      // 给提炼模型少量最近上下文，便于理解“按刚才的风格”“那个项目”等指代。
      const recentConversation = this.messages
        .listByConversation(conversationId)
        .filter(
          (message) =>
            message.seq < options.userMessageSeq &&
            (message.role === 'user' || message.role === 'assistant'),
        )
        .slice(-6)
        .map(
          (message) =>
            `${message.role === 'user' ? '用户' : '助手'}：${message.content.replace(/\s+/g, ' ').trim().slice(0, 600)}`,
        )
        .filter((line) => !line.endsWith('：'))
        .join('\n');

      let modelOps: MemoryOp[] | null = null;
      if (model.provider !== 'mock') {
        modelOps = await extractMemoriesWithModel(provider, model.modelName, {
          userText: userInput,
          assistantText: assistantOutput,
          recentConversation,
          existing,
          signal: AbortSignal.any([signal, AbortSignal.timeout(config.internalModelTimeoutMs)]),
        });
      }

      // 模型负责自然表达与上下文细节，规则负责直接事实；合并时过滤示例照抄、一次性命令、低置信与敏感内容。
      const existingKeys = new Set(existing.map((memory) => memory.key));
      const ops = mergeMemoryOps(userInput, modelOps, extractByRules(userInput), existingKeys);
      if (ops.length === 0) return [];
      return this.memoryService.applyOps(scope, ops, 'conversation', { conversationId });
    } catch (error) {
      logger.warn({ err: error }, 'Memory extraction failed');
      return [];
    }
  }
}
