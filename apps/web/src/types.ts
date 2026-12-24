import type {
  ContextPlan,
  KnowledgeSource,
  MessageImage,
  MemoryEventItem,
  MemoryKind,
  ModelCapability,
  ReasoningEffort,
  ReasoningLevel,
  StoredAttachment,
  StreamEvent,
  UsageInfo,
} from '@aster/contracts';

export type {
  ContextPlan,
  KnowledgeSource,
  MessageImage,
  MemoryEventItem,
  MemoryKind,
  ModelCapability,
  ReasoningEffort,
  ReasoningLevel,
  StoredAttachment,
  StreamEvent,
  UsageInfo,
};

export type DesktopClipboardFile = {
  name: string;
  mime: string;
  size: number;
  dataUrl: string;
};

export type DesktopClipboardReadResult = {
  files: DesktopClipboardFile[];
  skipped: Array<{
    name?: string;
    reason: 'directory' | 'too-large' | 'empty' | 'unreadable' | 'max-count';
  }>;
};

declare global {
  interface Window {
    desktopRuntime?: {
      platform?: string;
      version?: string;
      apiBaseUrl?: string;
      setLanguage?: (lang: 'zh' | 'en') => Promise<'zh' | 'en'>;
      /** Electron safeStorage（OS Keychain）密钥存取 */
      saveSecret?: (modelId: string, apiKey: string) => Promise<unknown>;
      deleteSecret?: (modelId: string) => Promise<unknown>;
      listSecrets?: () => Promise<string[]>;
      openPath?: (targetPath: string) => Promise<unknown>;
      openExternal?: (url: string) => Promise<{ ok: boolean; error?: string }>;
      readClipboardAttachments?: () => Promise<DesktopClipboardReadResult>;
      updater?: {
        getState: () => Promise<UpdateState>;
        check: () => Promise<UpdateState>;
        download: () => Promise<UpdateState>;
        install: () => Promise<{ ok: boolean; error?: string }>;
        onStatus: (listener: (state: UpdateState) => void) => () => void;
      };
      diagnostics?: {
        get: () => Promise<DiagnosticsSnapshot>;
        getTelemetry: () => Promise<{ optIn: boolean }>;
        setTelemetry: (optIn: boolean) => Promise<{ optIn: boolean }>;
        report: (event: string, data?: Record<string, unknown>) => Promise<{ ok: boolean }>;
      };
    };
  }
}

export type UpdateState = {
  status: 'idle' | 'checking' | 'available' | 'up-to-date' | 'downloading' | 'downloaded' | 'error' | 'unsupported';
  message: string;
  version: string | null;
  releaseNotes: string | null;
  releaseDate: string | null;
  progress: number | null;
  updatedAt: string | null;
  supported?: boolean;
  currentVersion?: string;
  feedConfigured?: boolean;
};

export type DiagnosticsSnapshot = {
  appVersion: string;
  electron: string;
  chrome: string;
  node: string;
  platform: string;
  arch: string;
  packaged: boolean;
  startupMs: number | null;
  uptimeSeconds: number;
  memoryMB: number;
  userDataDir: string;
  logsDir: string;
  telemetryOptIn: boolean;
};

export type Model = {
  id: string;
  name: string;
  description: string;
  provider: 'mock' | 'openai_compatible';
  modelName: string;
  baseUrl: string | null;
  apiKeyEnv: string | null;
  contextWindow: number;
  maxOutputTokens: number;
  temperature: number;
  capabilities: string[];
  reasoningEfforts: ReasoningLevel[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

export type DiscoveredModel = {
  id: string;
  size?: number;
  capabilities?: string[];
  contextWindow?: number;
  reasoningEfforts?: ReasoningLevel[];
};

export type Agent = {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  maxSteps: number;
  modelId: string;
  toolNames: string[];
  memoryScope: string;
  knowledgeBaseIds: string[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

export type Conversation = {
  id: string;
  agentId: string;
  title: string;
  summary: string | null;
  summaryUntilSeq: number;
  archived: boolean;
  pinned: boolean;
  modelId: string | null;
  workspaceId: string | null;
  permissionMode: 'readonly' | 'ask' | 'auto';
  memoryMode: 'auto' | 'off';
  knowledgeBaseIds: string[] | null;
  contextWindowOverride: number | null;
  reasoningEffort: ReasoningEffort;
  allowMemoryToCloud: boolean;
  allowKnowledgeToCloud: boolean;
  createdAt: string;
  updatedAt: string;
  agentName?: string;
  messageCount?: number;
};

export type ToolCallPayload = {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
};

export type Message = {
  id: string;
  conversationId: string;
  seq: number;
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCalls: ToolCallPayload[] | null;
  toolCallId: string | null;
  name: string | null;
  runId: string | null;
  tokens: number;
  createdAt: string;
};

export type RunStep = {
  type?: string;
  step?: number;
  status?: string;
  plan?: ContextPlan;
  compaction?: { summarized: boolean; upToSeq: number; messageCount: number };
  toolCount?: number;
  callId?: string;
  name?: string;
  arguments?: unknown;
  result?: unknown;
  durationMs?: number;
  items?: MemoryEventItem[];
  stubbed?: boolean;
  droppedGroups?: number;
  [key: string]: unknown;
};

export type Run = {
  id: string;
  conversationId: string | null;
  agentId: string | null;
  modelId: string | null;
  parentRunId?: string | null;
  status: 'running' | 'waiting_approval' | 'succeeded' | 'failed' | 'cancelled';
  input: string;
  output: string | null;
  error: string | null;
  steps: RunStep[];
  usage: UsageInfo | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
};

export type MemoryItem = {
  id: string;
  scope: string;
  key: string;
  content: string;
  kind: MemoryKind;
  confidence: number;
  source: string;
  status: 'active' | 'archived';
  useCount: number;
  lastUsedAt: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  score?: number;
};

export type KnowledgeBase = {
  id: string;
  name: string;
  description: string;
  documentCount?: number;
  createdAt: string;
  updatedAt: string;
};

export type KnowledgeDocument = {
  id: string;
  knowledgeBaseId: string;
  title: string;
  content: string;
  source: string;
  chunkCount?: number;
  embeddedChunks?: number;
  indexStatus?: string;
  indexError?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type KnowledgeHit = {
  id: string;
  documentId: string;
  title: string;
  content: string;
  score: number;
  mode?: 'bm25' | 'hybrid';
};

export type StoredMessageAttachment = StoredAttachment;

export type KnowledgeEmbeddingStatus = {
  configured: boolean;
  modelId: string | null;
  modelName: string | null;
  weight: number;
};

export type ToolInfo = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  kind?: string;
  requiresWorkspace?: boolean;
};

export type ComputerStatus = {
  supported: boolean;
  platform: string;
  backend?: 'macos' | 'windows' | 'unsupported';
  osascriptAvailable: boolean;
  screencaptureAvailable: boolean;
  powershellAvailable?: boolean;
  accessibilityTrusted: boolean | null;
  screen: {
    originX: number;
    originY: number;
    width: number;
    height: number;
    scale: number;
    pixelWidth: number;
    pixelHeight: number;
  } | null;
  activeApp: string | null;
  hint: string;
};

export type Workspace = {
  id: string;
  path: string;
  name: string;
  createdAt: string;
  lastUsedAt: string;
};

export type WorkspaceTreeEntry = { path: string; type: 'file' | 'dir'; size?: number };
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

export type Health = {
  status: string;
  version: string;
  uptimeSeconds: number;
  storage: { kind: string; file: string };
  logFile?: string | null;
  ollama: { reachable: boolean; baseUrl: string };
  counts: {
    models: number;
    agents: number;
    conversations: number;
    memories: number;
    runs: number;
    knowledgeBases: number;
  };
};

export type ConversationDetail = {
  conversation: Conversation;
  messages: Message[];
  runs: Run[];
};

/* ------------------------------------------------------------------ */
/* 四期：MCP / 技能 / 命令 / 规则 / 自动化 / 评测                          */
/* ------------------------------------------------------------------ */

export type McpToolDef = { name: string; description: string; inputSchema: Record<string, unknown> };
export type McpResourceInfo = { uri: string; name: string; description: string; mimeType: string | null };

export type McpServer = {
  id: string;
  name: string;
  description: string;
  transport: 'stdio' | 'http';
  command: string | null;
  args: string[];
  env: Record<string, string>;
  cwd: string | null;
  url: string | null;
  headers: Record<string, string>;
  enabled: boolean;
  status: 'unknown' | 'connected' | 'error' | 'disabled';
  lastError: string | null;
  serverInfo: Record<string, unknown> | null;
  tools: McpToolDef[];
  resources: McpResourceInfo[];
  lastConnectedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type McpTestResult = {
  ok: boolean;
  error?: string;
  protocolVersion?: string | null;
  serverInfo?: { name?: string; version?: string } | null;
  tools?: McpToolDef[];
  resources?: McpResourceInfo[];
  durationMs?: number;
};

export type SkillInfo = {
  id: string;
  name: string;
  description: string;
  scope: 'user' | 'project';
  source: 'aster' | 'claude';
  dir: string;
  path: string;
  enabled: boolean;
  chars: number;
  updatedAt: string;
};

export type CommandInfo = {
  name: string;
  description: string;
  argumentHint: string;
  scope: 'user' | 'project';
  path: string;
  template: string;
};

export type RuleItem = {
  id: string;
  scope: 'user' | 'project';
  name: string;
  path: string;
  content: string;
  chars: number;
  truncated: boolean;
  updatedAt: string;
};

export type AutomationScheduleKind = 'manual' | 'interval' | 'daily';

export type Automation = {
  id: string;
  name: string;
  prompt: string;
  agentId: string | null;
  modelId: string | null;
  workspaceId: string | null;
  scheduleKind: AutomationScheduleKind;
  intervalMinutes: number | null;
  dailyTime: string | null;
  permissionMode: 'readonly' | 'auto';
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastRunId: string | null;
  lastError: string | null;
  runCount: number;
  createdAt: string;
  updatedAt: string;
};

export type AutomationRun = {
  id: string;
  automationId: string;
  conversationId: string | null;
  runId: string | null;
  status: string;
  output: string | null;
  error: string | null;
  trigger: 'manual' | 'schedule';
  startedAt: string;
  completedAt: string | null;
};

export type EvalAssertionType = 'contains' | 'not_contains' | 'regex' | 'tool_used' | 'tool_not_used';
export type EvalAssertion = { type: EvalAssertionType; value: string };

export type EvalCheck = { type: string; value: string; passed: boolean; detail?: string };

export type EvalCaseResult = {
  caseId: string;
  name: string;
  input: string;
  passed: boolean;
  status: string;
  output: string;
  error: string | null;
  checks: EvalCheck[];
  tools: string[];
  runId: string | null;
  conversationId: string | null;
  durationMs: number;
  usage?: { promptTokens?: number; completionTokens?: number } | null;
};

export type EvalSuite = {
  id: string;
  name: string;
  description: string;
  caseCount: number;
  createdAt: string;
  updatedAt: string;
};

export type EvalCase = {
  id: string;
  suiteId: string;
  name: string;
  input: string;
  agentId: string | null;
  modelId: string | null;
  workspaceId: string | null;
  assertions: EvalAssertion[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

export type EvalRun = {
  id: string;
  suiteId: string;
  status: string;
  total: number;
  passed: number;
  results: EvalCaseResult[];
  summary: string | null;
  startedAt: string;
  completedAt: string | null;
};

export type ReplayResult = {
  original: { runId: string; conversationId: string | null; status: string; output: string; tools: string[]; durationMs: number | null };
  replay: { runId: string; conversationId: string; status: string; output: string; tools: string[]; durationMs: number | null };
  sameOutput: boolean;
  sameTools: boolean;
  durationMs: number;
};

export type PluginCatalogSummary = {
  id: string;
  name: string;
  description: string;
  author: string;
  version: string;
  tags: string[];
  skills: string[];
  commands: string[];
};

export type PluginBundle = {
  format: string;
  formatVersion: number;
  name: string;
  description: string;
  exportedAt: string;
  skills: Array<{ name: string; description: string; content: string }>;
  commands: Array<{ name: string; description: string; argumentHint: string; template: string }>;
};

export type DiagnosticsOverview = {
  generatedAt: string;
  runtime: {
    version: string;
    platform: string;
    arch: string;
    node: string;
    dataDir: string;
  };
  capabilities: {
    models: {
      total: number;
      enabled: number;
      toolCapable: number;
      visionCapable: number;
      embeddingCapable: number;
    };
    tools: { total: number };
    computer: ComputerStatus;
    ssh: {
      available: boolean;
      binary: string;
      version: string | null;
      platform: string;
      hostKeyPolicy: string;
      hint: string;
    };
    rules: {
      enabled: boolean;
      files: number;
      totalChars: number;
      workspaceCount: number;
    };
    knowledge: {
      bases: number;
      documents: number;
      chunks: number;
      embeddedDocuments: number;
      failedDocuments: number;
    };
    memory: { active: number; archived: number };
  };
  quality: {
    windowDays: number;
    totalRuns: number;
    succeeded: number;
    failed: number;
    cancelled: number;
    running: number;
    successRate: number | null;
    p50DurationMs: number | null;
    p95DurationMs: number | null;
    avgToolSteps: number;
    errorBreakdown: Array<{ category: string; label: string; count: number }>;
  };
};
