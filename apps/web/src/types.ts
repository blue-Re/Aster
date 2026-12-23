import type { ContextPlan, KnowledgeSource, MemoryEventItem, MemoryKind, StreamEvent, UsageInfo } from '@agent-harness/contracts';

export type { ContextPlan, KnowledgeSource, MemoryEventItem, MemoryKind, StreamEvent, UsageInfo };

declare global {
  interface Window {
    desktopRuntime?: {
      platform?: string;
      version?: string;
      apiBaseUrl?: string;
      /** Electron safeStorage（OS Keychain）密钥存取 */
      saveSecret?: (modelId: string, apiKey: string) => Promise<unknown>;
      deleteSecret?: (modelId: string) => Promise<unknown>;
      listSecrets?: () => Promise<string[]>;
      openPath?: (targetPath: string) => Promise<unknown>;
    };
  }
}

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
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

export type DiscoveredModel = {
  id: string;
  size?: number;
  capabilities?: string[];
  contextWindow?: number;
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

export type Workspace = {
  id: string;
  path: string;
  name: string;
  createdAt: string;
  lastUsedAt: string;
};

export type WorkspaceTreeEntry = { path: string; type: 'file' | 'dir'; size?: number };
export type FileChangeSummary = { path: string; changeType: 'create' | 'modify' | 'delete'; added: number; removed: number; diff: string };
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
