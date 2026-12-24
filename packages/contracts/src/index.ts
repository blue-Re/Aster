import { z } from 'zod';

// ---------------------------------------------------------------------------
// 基础枚举
// ---------------------------------------------------------------------------

export const providerTypeSchema = z.enum(['mock', 'openai_compatible']);
export type ProviderType = z.infer<typeof providerTypeSchema>;

export const permissionModeSchema = z.enum(['readonly', 'ask', 'auto']);
export type PermissionMode = z.infer<typeof permissionModeSchema>;

/**
 * 模型支持的单个推理档位。
 * - none：关闭推理
 * - on：仅支持开关的模型（例如 Ollama thinking.values = [false, true]）
 * - low / medium / high：模型声明的分级推理强度
 */
export const reasoningLevelSchema = z.enum(['none', 'on', 'low', 'medium', 'high']);
export type ReasoningLevel = z.infer<typeof reasoningLevelSchema>;

/** 对话级推理强度：auto 跟随模型默认，其他值按模型声明的档位透传 */
export const reasoningEffortSchema = z.enum(['auto', 'none', 'on', 'low', 'medium', 'high']);
export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>;

export const approvalDecisionSchema = z.enum(['allow', 'allow_session', 'allow_workspace', 'allow_global', 'deny']);
export type ApprovalDecision = z.infer<typeof approvalDecisionSchema>;

export const questionAnswerSchema = z.object({ answer: z.string().min(1).max(10_000) });
export const approvalDecisionInputSchema = z.object({ decision: approvalDecisionSchema });

export const createWorkspaceSchema = z.object({
  path: z.string().min(1).max(2000),
  name: z.string().min(1).max(120).optional(),
});
export type CreateWorkspaceInput = z.infer<typeof createWorkspaceSchema>;

export const modelCapabilitySchema = z.enum(['tools', 'vision', 'reasoning', 'embedding']);
export type ModelCapability = z.infer<typeof modelCapabilitySchema>;

export const memoryKindSchema = z.enum([
  'preference',
  'identity',
  'work_context',
  'instruction',
  'fact',
  'note',
]);
export type MemoryKind = z.infer<typeof memoryKindSchema>;

export const memoryStatusSchema = z.enum(['active', 'archived']);
export type MemoryStatus = z.infer<typeof memoryStatusSchema>;

// ---------------------------------------------------------------------------
// 模型配置
// ---------------------------------------------------------------------------

export const createModelSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(500).optional().default(''),
  providerType: providerTypeSchema.optional().default('openai_compatible'),
  modelName: z.string().min(1).max(200),
  baseUrl: z.string().url().nullable().optional(),
  apiKeyEnv: z.string().max(120).nullable().optional(),
  contextWindow: z.number().int().min(1024).max(2_000_000).optional().default(16384),
  maxOutputTokens: z.number().int().min(128).max(200_000).optional().default(2048),
  temperature: z.number().min(0).max(2).optional().default(0.3),
  /** 模型能力标签：工具调用 / 视觉 / 推理 */
  capabilities: z.array(modelCapabilitySchema).max(8).optional().default(['tools']),
  /** 模型实际支持的推理档位；未提供时按能力标签推导默认值 */
  reasoningEfforts: z.array(reasoningLevelSchema).max(5).optional(),
});
export type CreateModelInput = z.infer<typeof createModelSchema>;

export const updateModelSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(500).optional(),
  providerType: providerTypeSchema.optional(),
  modelName: z.string().min(1).max(200).optional(),
  baseUrl: z.string().url().nullable().optional(),
  apiKeyEnv: z.string().max(120).nullable().optional(),
  contextWindow: z.number().int().min(1024).max(2_000_000).optional(),
  maxOutputTokens: z.number().int().min(128).max(200_000).optional(),
  temperature: z.number().min(0).max(2).optional(),
  enabled: z.boolean().optional(),
  capabilities: z.array(modelCapabilitySchema).max(8).optional(),
  reasoningEfforts: z.array(reasoningLevelSchema).max(5).optional(),
});
export type UpdateModelInput = z.infer<typeof updateModelSchema>;

// ---------------------------------------------------------------------------
// Agent（运行配置）
// ---------------------------------------------------------------------------

export const createAgentSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(500).optional().default(''),
  systemPrompt: z
    .string()
    .max(50_000)
    .optional()
    .default('你是一个专业、简洁、善于使用工具与上下文的助手。'),
  modelId: z.string().min(1),
  maxSteps: z.number().int().min(1).max(50).optional().default(8),
  toolNames: z.array(z.string().min(1).max(64)).max(32).optional().default([]),
  memoryScope: z.string().min(1).max(120).optional().default('default'),
  /** 挂载的知识库 id 列表；空数组表示全部 */
  knowledgeBaseIds: z.array(z.string().min(1)).max(50).optional().default([]),
});
export type CreateAgentInput = z.infer<typeof createAgentSchema>;

export const updateAgentSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(500).optional(),
  systemPrompt: z.string().max(50_000).optional(),
  modelId: z.string().min(1).optional(),
  maxSteps: z.number().int().min(1).max(50).optional(),
  toolNames: z.array(z.string().min(1).max(64)).max(32).optional(),
  memoryScope: z.string().min(1).max(120).optional(),
  knowledgeBaseIds: z.array(z.string().min(1)).max(50).optional(),
  enabled: z.boolean().optional(),
});
export type UpdateAgentInput = z.infer<typeof updateAgentSchema>;

// ---------------------------------------------------------------------------
// 会话与消息
// ---------------------------------------------------------------------------

export const createConversationSchema = z.object({
  agentId: z.string().min(1),
  title: z.string().min(1).max(200).optional(),
  /** 可选的模型覆盖：不填则跟随 Agent 的默认模型 */
  modelId: z.string().min(1).nullable().optional(),
  workspaceId: z.string().min(1).nullable().optional(),
  /** 创建时即可指定上下文窗口覆盖（例如 1M），null 表示跟随模型配置 */
  contextWindowOverride: z.number().int().min(1024).max(2_000_000).nullable().optional(),
  /** 创建时即可指定推理强度 */
  reasoningEffort: reasoningEffortSchema.optional(),
});
export type CreateConversationInput = z.infer<typeof createConversationSchema>;

export const updateConversationSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  archived: z.boolean().optional(),
  pinned: z.boolean().optional(),
  /** 切换会话使用的助手（/agent 命令） */
  agentId: z.string().min(1).optional(),
  /** 可选的模型覆盖：null 表示恢复跟随 Agent */
  modelId: z.string().min(1).nullable().optional(),
  workspaceId: z.string().min(1).nullable().optional(),
  permissionMode: permissionModeSchema.optional(),
  /** 单对话的自动记忆开关：auto 默认 / off 不提炼也不写入 */
  memoryMode: z.enum(['auto', 'off']).optional(),
  /** 知识库挂载覆盖：null 跟随助手；[] 不挂载；[id...] 只挂载这些 */
  knowledgeBaseIds: z.array(z.string().min(1)).max(50).nullable().optional(),
  /** 覆盖模型上下文窗口（null 表示使用模型配置） */
  contextWindowOverride: z.number().int().min(1024).max(2_000_000).nullable().optional(),
  /** 对话级推理强度；auto 表示不传 reasoning_effort，由模型自行决定 */
  reasoningEffort: reasoningEffortSchema.optional(),
  /** 云端模型是否可读取本地记忆 / 知识库 */
  allowMemoryToCloud: z.boolean().optional(),
  allowKnowledgeToCloud: z.boolean().optional(),
});
export type UpdateConversationInput = z.infer<typeof updateConversationSchema>;

/** 输入框中粘贴的图片附件（通过 SSE 请求体传给当前轮模型，并落盘保存供历史展示） */
export const messageImageSchema = z.object({
  name: z.string().trim().min(1).max(200),
  mime: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
  dataUrl: z
    .string()
    .min(32)
    .max(6_000_000)
    .refine((value) => /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(value), {
      message: '图片附件必须是有效的 base64 data URL',
    }),
  size: z.number().int().min(1).max(4_000_000),
});
export type MessageImage = z.infer<typeof messageImageSchema>;

const attachmentIdSchema = z.string().regex(/^attachment-[0-9a-f-]{36}$/i, {
  message: '附件 ID 格式不正确',
});
const attachmentMimeSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i, {
    message: '附件 MIME 类型格式不正确',
  });

/** 已上传到本地网关的通用附件（图片、文档、压缩包及其他文件） */
export const storedAttachmentSchema = z.object({
  id: attachmentIdSchema,
  name: z.string().trim().min(1).max(300),
  mime: attachmentMimeSchema,
  size: z.number().int().min(1).max(20_000_000),
  url: z.string().min(1).max(500),
});
export type StoredAttachment = z.infer<typeof storedAttachmentSchema>;

/** POST /api/attachments：前端读取本地/剪贴板文件后上传到本机网关 */
export const attachmentUploadSchema = z.object({
  name: z.string().trim().min(1).max(300),
  mime: attachmentMimeSchema,
  dataUrl: z
    .string()
    .min(20)
    .max(30_000_000)
    .refine((value) => /^data:[^,]{1,220};base64,[A-Za-z0-9+/=\r\n]+$/i.test(value), {
      message: '附件内容必须是有效的 base64 data URL',
    }),
});
export type AttachmentUploadInput = z.infer<typeof attachmentUploadSchema>;

export const sendMessageSchema = z.object({
  input: z.string().min(1).max(100_000),
  /** 计划模式：只输出计划，不调用工具 */
  planMode: z.boolean().optional(),
  /** 当前消息附带的通用附件（最多 8 个，每条消息总计不超过 40MB） */
  attachments: z.array(storedAttachmentSchema).max(8).optional(),
  /** 当前消息附带的图片（最多 4 张；仅声明 vision 能力的模型会收到图片内容） */
  images: z.array(messageImageSchema).max(4).optional(),
});
export type SendMessageInput = z.infer<typeof sendMessageSchema>;

/** 重跑某条用户消息之后的回复（重新生成 / 编辑后重发 / 失败重试） */
export const rerunMessageSchema = z.object({
  input: z.string().min(1).max(100_000).optional(),
  planMode: z.boolean().optional(),
  attachments: z.array(storedAttachmentSchema).max(8).optional(),
  images: z.array(messageImageSchema).max(4).optional(),
});
export type RerunMessageInput = z.infer<typeof rerunMessageSchema>;

/** 模型连接测试 / 远端模型发现 / 密钥设置 */
export const modelProbeSchema = z.object({
  providerType: providerTypeSchema.optional(),
  modelName: z.string().min(1).max(200).optional(),
  baseUrl: z.string().url().nullable().optional(),
  apiKey: z.string().max(4000).optional(),
  apiKeyEnv: z.string().max(120).nullable().optional(),
  modelId: z.string().min(1).optional(),
});
export type ModelProbeInput = z.infer<typeof modelProbeSchema>;

export const modelSecretSchema = z.object({
  apiKey: z.string().min(1).max(4000),
});
export type ModelSecretInput = z.infer<typeof modelSecretSchema>;

export const dataDirSchema = z.object({
  dataDir: z.string().min(1).max(1000),
});
export type DataDirInput = z.infer<typeof dataDirSchema>;

// ---------------------------------------------------------------------------
// 记忆
// ---------------------------------------------------------------------------

export const createMemorySchema = z.object({
  scope: z.string().min(1).max(120).optional().default('default'),
  key: z.string().min(1).max(200).optional(),
  content: z.string().min(1).max(20_000),
  kind: memoryKindSchema.optional().default('fact'),
  confidence: z.number().min(0).max(1).optional().default(1),
});
export type CreateMemoryInput = z.infer<typeof createMemorySchema>;

export const importMemoryItemSchema = z.object({
  scope: z.string().min(1).max(120).optional().default('default'),
  key: z.string().min(1).max(200),
  content: z.string().min(1).max(20_000),
  kind: memoryKindSchema.optional().default('fact'),
  confidence: z.number().min(0).max(1).optional().default(0.8),
});
export const importMemoriesSchema = z.object({ items: z.array(importMemoryItemSchema).max(2000) });

export const updateMemorySchema = z.object({
  key: z.string().min(1).max(200).optional(),
  content: z.string().min(1).max(20_000).optional(),
  kind: memoryKindSchema.optional(),
  confidence: z.number().min(0).max(1).optional(),
  status: memoryStatusSchema.optional(),
});
export type UpdateMemoryInput = z.infer<typeof updateMemorySchema>;

// ---------------------------------------------------------------------------
// 知识库
// ---------------------------------------------------------------------------

export const createKnowledgeBaseSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(500).optional().default(''),
});
export type CreateKnowledgeBaseInput = z.infer<typeof createKnowledgeBaseSchema>;

export const createKnowledgeDocumentSchema = z.object({
  title: z.string().min(1).max(200),
  content: z.string().min(1).max(500_000),
  source: z.string().max(500).optional().default('manual'),
});
export type CreateKnowledgeDocumentInput = z.infer<typeof createKnowledgeDocumentSchema>;

export const updateKnowledgeDocumentSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  content: z.string().min(1).max(500_000).optional(),
});

export const knowledgeFromUrlSchema = z.object({
  url: z.string().url(),
  title: z.string().min(1).max(200).optional(),
});

export const knowledgeUploadSchema = z.object({
  filename: z.string().min(1).max(300),
  base64: z.string().min(1),
});

export const knowledgeEmbeddingSettingsSchema = z.object({
  modelId: z.string().min(1).nullable(),
  weight: z.number().min(0).max(1).optional(),
});

// ---------------------------------------------------------------------------
// 四期：MCP / 技能 / 命令 / 规则
// ---------------------------------------------------------------------------

export const mcpTransportSchema = z.enum(['stdio', 'http']);
export type McpTransport = z.infer<typeof mcpTransportSchema>;

export const createMcpServerSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(500).optional().default(''),
  transport: mcpTransportSchema.optional().default('stdio'),
  command: z.string().max(500).nullable().optional(),
  args: z.array(z.string().max(1000)).max(50).optional().default([]),
  env: z.record(z.string(), z.string()).optional().default({}),
  cwd: z.string().max(1000).nullable().optional(),
  url: z.string().url().nullable().optional(),
  headers: z.record(z.string(), z.string()).optional().default({}),
  enabled: z.boolean().optional().default(true),
});
export type CreateMcpServerInput = z.infer<typeof createMcpServerSchema>;

export const updateMcpServerSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(500).optional(),
  transport: mcpTransportSchema.optional(),
  command: z.string().max(500).nullable().optional(),
  args: z.array(z.string().max(1000)).max(50).optional(),
  env: z.record(z.string(), z.string()).optional(),
  cwd: z.string().max(1000).nullable().optional(),
  url: z.string().url().nullable().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  enabled: z.boolean().optional(),
});
export type UpdateMcpServerInput = z.infer<typeof updateMcpServerSchema>;

export const mcpTestSchema = z.object({
  transport: mcpTransportSchema.optional().default('stdio'),
  command: z.string().max(500).nullable().optional(),
  args: z.array(z.string().max(1000)).max(50).optional().default([]),
  env: z.record(z.string(), z.string()).optional().default({}),
  cwd: z.string().max(1000).nullable().optional(),
  url: z.string().url().nullable().optional(),
  headers: z.record(z.string(), z.string()).optional().default({}),
});

export const skillNameSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/, '名称只能包含字母、数字、点、下划线和短横线');

export const createSkillSchema = z.object({
  name: skillNameSchema,
  description: z.string().max(500).optional().default(''),
  content: z.string().min(1).max(50_000),
});
export type CreateSkillInput = z.infer<typeof createSkillSchema>;

export const toggleSkillSchema = z.object({ enabled: z.boolean() });

export const saveCommandSchema = z.object({
  name: skillNameSchema,
  description: z.string().max(300).optional().default(''),
  argumentHint: z.string().max(200).optional().default(''),
  template: z.string().min(1).max(20_000),
});
export type SaveCommandInput = z.infer<typeof saveCommandSchema>;

export const saveRulesSchema = z.object({ content: z.string().max(50_000) });
export const rulesSettingsSchema = z.object({ enabled: z.boolean() });

// ---------------------------------------------------------------------------
// 四期：自动化 / 评测 / 回放
// ---------------------------------------------------------------------------

export const automationScheduleKindSchema = z.enum(['manual', 'interval', 'daily']);
export type AutomationScheduleKind = z.infer<typeof automationScheduleKindSchema>;

export const automationTimeSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, '时间格式应为 HH:MM');

export const createAutomationSchema = z.object({
  name: z.string().min(1).max(120),
  prompt: z.string().min(1).max(50_000),
  agentId: z.string().min(1).nullable().optional(),
  modelId: z.string().min(1).nullable().optional(),
  workspaceId: z.string().min(1).nullable().optional(),
  scheduleKind: automationScheduleKindSchema.optional().default('manual'),
  intervalMinutes: z.number().int().min(1).max(10_080).nullable().optional(),
  dailyTime: automationTimeSchema.nullable().optional(),
  permissionMode: z.enum(['readonly', 'auto']).optional().default('readonly'),
  enabled: z.boolean().optional().default(true),
});
export type CreateAutomationInput = z.infer<typeof createAutomationSchema>;

export const updateAutomationSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  prompt: z.string().min(1).max(50_000).optional(),
  agentId: z.string().min(1).nullable().optional(),
  modelId: z.string().min(1).nullable().optional(),
  workspaceId: z.string().min(1).nullable().optional(),
  scheduleKind: automationScheduleKindSchema.optional(),
  intervalMinutes: z.number().int().min(1).max(10_080).nullable().optional(),
  dailyTime: automationTimeSchema.nullable().optional(),
  permissionMode: z.enum(['readonly', 'auto']).optional(),
  enabled: z.boolean().optional(),
});
export type UpdateAutomationInput = z.infer<typeof updateAutomationSchema>;

export const evalAssertionSchema = z.object({
  type: z.enum(['contains', 'not_contains', 'regex', 'tool_used', 'tool_not_used']),
  value: z.string().min(1).max(2000),
});
export type EvalAssertion = z.infer<typeof evalAssertionSchema>;

export const createEvalSuiteSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(500).optional().default(''),
});
export type CreateEvalSuiteInput = z.infer<typeof createEvalSuiteSchema>;

export const updateEvalSuiteSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(500).optional(),
});

export const createEvalCaseSchema = z.object({
  name: z.string().min(1).max(120),
  input: z.string().min(1).max(20_000),
  agentId: z.string().min(1).nullable().optional(),
  modelId: z.string().min(1).nullable().optional(),
  workspaceId: z.string().min(1).nullable().optional(),
  assertions: z.array(evalAssertionSchema).max(20).optional().default([]),
  enabled: z.boolean().optional().default(true),
});
export type CreateEvalCaseInput = z.infer<typeof createEvalCaseSchema>;

export const updateEvalCaseSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  input: z.string().min(1).max(20_000).optional(),
  agentId: z.string().min(1).nullable().optional(),
  modelId: z.string().min(1).nullable().optional(),
  workspaceId: z.string().min(1).nullable().optional(),
  assertions: z.array(evalAssertionSchema).max(20).optional(),
  enabled: z.boolean().optional(),
});
export type UpdateEvalCaseInput = z.infer<typeof updateEvalCaseSchema>;

export const runEvalSchema = z
  .object({ modelId: z.string().min(1).nullable().optional() })
  .optional();

export const replayRunSchema = z
  .object({
    modelId: z.string().min(1).nullable().optional(),
    agentId: z.string().min(1).nullable().optional(),
  })
  .optional();

// ---------------------------------------------------------------------------
// 流式事件（SSE）
// ---------------------------------------------------------------------------

export type ContextPlan = {
  windowTokens: number;
  inputBudget: number;
  outputReserve: number;
  systemTokens: number;
  memoryTokens: number;
  knowledgeTokens: number;
  toolTokens: number;
  historyTokens: number;
  totalTokens: number;
  percentage: number;
  memoryHits: number;
  knowledgeHits: number;
  messageCount: number;
  compacted: boolean;
  measured: boolean;
};

export type UsageInfo = {
  promptTokens?: number;
  completionTokens?: number;
};

export type KnowledgeSource = {
  index: number;
  chunkId: string;
  documentId: string;
  title: string;
  snippet: string;
  score: number;
};

export type FileChangeSummary = {
  path: string;
  changeType: 'create' | 'modify' | 'delete';
  added: number;
  removed: number;
  diff: string;
  resolution?: 'pending' | 'accepted' | 'rolled_back';
  resolvedAt?: string | null;
};

export type TodoItem = { content: string; status: 'pending' | 'in_progress' | 'done' };

export type MemoryEventItem = {
  action: 'created' | 'updated' | 'archived' | 'skipped';
  key: string;
  content: string;
  kind: string;
  confidence: number;
  reason?: string;
};

export type StreamEvent =
  | { type: 'run_started'; runId: string; conversationId: string; userMessageId: string }
  | { type: 'context_compacting' }
  | {
      type: 'context';
      plan: ContextPlan;
      compaction?: { summarized: boolean; upToSeq: number; messageCount: number };
      knowledgeSources?: KnowledgeSource[];
    }
  | { type: 'reasoning_delta'; text: string }
  | { type: 'message_delta'; text: string }
  | { type: 'tool_call'; callId: string; name: string; arguments: unknown }
  | { type: 'tool_output'; callId: string; stream: 'stdout' | 'stderr'; text: string }
  | {
      type: 'tool_result';
      callId: string;
      name: string;
      ok: boolean;
      result: unknown;
      durationMs: number;
      fileChanges?: FileChangeSummary[];
    }
  | {
      type: 'approval_request';
      approvalId: string;
      callId: string;
      tool: string;
      arguments: unknown;
      summary: string;
      risk: 'low' | 'medium' | 'high';
      reason?: string;
    }
  | { type: 'approval_result'; approvalId: string; callId: string; decision: string }
  | { type: 'question'; questionId: string; question: string; options?: string[] }
  | {
      type: 'todo';
      items: Array<{ content: string; status: 'pending' | 'in_progress' | 'done' }>;
    }
  | { type: 'memory'; items: MemoryEventItem[] }
  | {
      type: 'subagent';
      callId: string;
      tasks: Array<{
        title: string;
        ok: boolean;
        output: string;
        error?: string;
        subRunId?: string;
        durationMs?: number;
        steps?: number;
      }>;
    }
  | { type: 'usage'; promptTokens?: number; completionTokens?: number }
  | {
      type: 'done';
      runId: string;
      status: 'succeeded' | 'cancelled' | 'failed';
      output: string;
      usage?: UsageInfo;
    }
  | {
      type: 'error';
      message: string;
      category?: string;
      code?: string | null;
      httpStatus?: number;
      retryable?: boolean;
    };

// ---------------------------------------------------------------------------
// 通用
// ---------------------------------------------------------------------------

export type ApiErrorShape = { error: string; details?: unknown };

export const ASTER_VERSION = '1.0.0';
