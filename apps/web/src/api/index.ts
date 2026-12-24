import { translate } from '../lib/i18n';
import type {
  Agent,
  Automation,
  AutomationRun,
  CommandInfo,
  ComputerStatus,
  Conversation,
  ConversationDetail,
  DiagnosticsOverview,
  DiscoveredModel,
  EvalCase,
  EvalRun,
  EvalSuite,
  Health,
  KnowledgeBase,
  KnowledgeDocument,
  KnowledgeEmbeddingStatus,
  KnowledgeHit,
  McpResourceInfo,
  McpServer,
  McpTestResult,
  MessageImage,
  MemoryItem,
  Model,
  PluginCatalogSummary,
  ReasoningEffort,
  ReplayResult,
  RuleItem,
  Run,
  SkillInfo,
  StoredAttachment,
  StreamEvent,
  ToolInfo,
  Workspace,
  WorkspaceTreeEntry,
} from '../types';

function apiBase(): string {
  const injected = window.desktopRuntime?.apiBaseUrl;
  if (injected) return injected.replace(/\/+$/, '');
  return (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? 'http://127.0.0.1:4000/api';
}

export function assetUrl(path: string): string {
  return `${apiBase()}${path.startsWith('/') ? path : `/${path}`}`;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${apiBase()}${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    });
  } catch {
    throw new Error(translate('api.gatewayUnavailable'));
  }
  if (!response.ok) {
    let message = translate('api.requestFailed', { status: response.status });
    try {
      const data = await response.json();
      if (data?.error) message = data.error;
    } catch {
      // 保留默认信息
    }
    throw new Error(message);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});

export type DownloadProgress = {
  loaded: number;
  total: number;
  percent: number | null;
};

export type UploadProgress = {
  phase: 'uploading' | 'processing';
  loaded: number;
  total: number;
  percent: number | null;
};

async function readTextWithProgress(
  response: Response,
  onProgress?: (progress: DownloadProgress) => void,
): Promise<string> {
  const header = Number(response.headers.get('content-length') ?? '');
  const total = Number.isFinite(header) && header > 0 ? header : 0;
  if (!response.body) {
    const text = await response.text();
    const loaded = new Blob([text]).size;
    onProgress?.({ loaded, total: total || loaded, percent: 100 });
    return text;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let loaded = 0;
  let text = '';
  onProgress?.({ loaded: 0, total, percent: total > 0 ? 0 : null });
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value) {
      loaded += value.byteLength;
      text += decoder.decode(value, { stream: true });
      onProgress?.({
        loaded,
        total,
        percent: total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : null,
      });
    }
  }
  text += decoder.decode();
  onProgress?.({ loaded, total: total || loaded, percent: 100 });
  return text;
}

async function fetchTextWithProgress(
  path: string,
  onProgress?: (progress: DownloadProgress) => void,
): Promise<string> {
  let response: Response;
  try {
    response = await fetch(`${apiBase()}${path}`, { cache: 'no-store' });
  } catch {
    throw new Error(translate('api.gatewayUnavailableShort'));
  }
  if (!response.ok) {
    let message = translate('api.exportFailed', { status: response.status });
    try {
      const data = (await response.json()) as { error?: string };
      if (data?.error) message = data.error;
    } catch {
      // 保留默认信息
    }
    throw new Error(message);
  }
  return readTextWithProgress(response, onProgress);
}

function uploadJsonWithProgress<T>(
  path: string,
  body: unknown,
  onProgress?: (progress: UploadProgress) => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${apiBase()}${path}`);
    xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.upload.onprogress = (event) => {
      onProgress?.({
        phase: 'uploading',
        loaded: event.loaded,
        total: event.lengthComputable ? event.total : 0,
        percent: event.lengthComputable && event.total > 0
          ? Math.min(100, Math.round((event.loaded / event.total) * 100))
          : null,
      });
    };
    xhr.upload.onload = () => {
      onProgress?.({ phase: 'processing', loaded: 0, total: 0, percent: null });
    };
    xhr.onerror = () => reject(new Error(translate('api.gatewayUnavailable')));
    xhr.onabort = () => reject(new DOMException('Aborted', 'AbortError'));
    xhr.onload = () => {
      let data: { error?: string } | null = null;
      try {
        data = xhr.responseText ? (JSON.parse(xhr.responseText) as { error?: string }) : null;
      } catch {
        data = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve((data ?? undefined) as T);
        return;
      }
      reject(new Error(data?.error ?? translate('api.requestFailed', { status: xhr.status })));
    };
    xhr.send(JSON.stringify(body));
  });
}

export const api = {
  health: () => request<Health>('/health'),
  diagnosticsOverview: (days?: number) =>
    request<DiagnosticsOverview>(`/diagnostics/overview${days ? `?days=${days}` : ''}`),

  // 模型
  models: async () => (await request<{ items: Model[] }>('/models')).items,
  discoverModels: () => request<{ reachable: boolean; items: DiscoveredModel[] }>('/models/discover'),
  createModel: (payload: Record<string, unknown>) => request<Model>('/models', json('POST', payload)),
  updateModel: (id: string, payload: Record<string, unknown>) => request<Model>(`/models/${id}`, json('PATCH', payload)),
  deleteModel: (id: string) => request<void>(`/models/${id}`, json('DELETE')),
  testModel: (payload: {
    providerType?: string;
    modelName?: string;
    baseUrl?: string | null;
    apiKey?: string;
    apiKeyEnv?: string | null;
    modelId?: string;
  }) =>
      request<{
        ok: boolean;
        latencyMs?: number;
        message: string;
        category?: string;
        code?: string | null;
        httpStatus?: number;
        retryable?: boolean;
      }>('/models/test', json('POST', payload)),
  discoverRemoteModels: (payload: {
    baseUrl?: string | null;
    apiKey?: string;
    apiKeyEnv?: string | null;
    modelId?: string;
  }) =>
    request<{ reachable: boolean; items: Array<{ id: string }>; message?: string }>(
      '/models/discover-remote',
      json('POST', payload),
    ),
  modelSecretIds: async () => (await request<{ items: string[] }>('/models/secrets')).items,
  setModelSecret: (modelId: string, apiKey: string) =>
    request<{ ok: boolean }>(`/models/${modelId}/secret`, json('PUT', { apiKey })),
  deleteModelSecret: (modelId: string) => request<void>(`/models/${modelId}/secret`, json('DELETE')),

  // Agent
  agents: async () => (await request<{ items: Agent[] }>('/agents')).items,
  agent: (id: string) => request<Agent>(`/agents/${id}`),
  createAgent: (payload: Record<string, unknown>) => request<Agent>('/agents', json('POST', payload)),
  updateAgent: (id: string, payload: Record<string, unknown>) => request<Agent>(`/agents/${id}`, json('PATCH', payload)),
  deleteAgent: (id: string) => request<void>(`/agents/${id}`, json('DELETE')),

  // 会话
  conversations: async (
    params: { agentId?: string; includeArchived?: boolean; limit?: number; q?: string } = {},
  ) => {
    const search = new URLSearchParams();
    if (params.agentId) search.set('agentId', params.agentId);
    if (params.includeArchived) search.set('includeArchived', 'true');
    if (params.limit) search.set('limit', String(params.limit));
    if (params.q) search.set('q', params.q);
    const query = search.toString();
    return (await request<{ items: Conversation[] }>(`/conversations${query ? `?${query}` : ''}`)).items;
  },
  createConversation: (
    agentId: string,
    options: {
      title?: string;
      modelId?: string | null;
      workspaceId?: string | null;
      contextWindowOverride?: number | null;
      reasoningEffort?: ReasoningEffort;
    } = {},
  ) =>
    request<Conversation>(
      '/conversations',
      json('POST', {
        agentId,
        ...(options.title ? { title: options.title } : {}),
        ...(options.modelId !== undefined ? { modelId: options.modelId } : {}),
        ...(options.workspaceId !== undefined ? { workspaceId: options.workspaceId } : {}),
        ...(options.contextWindowOverride !== undefined
          ? { contextWindowOverride: options.contextWindowOverride }
          : {}),
        ...(options.reasoningEffort !== undefined ? { reasoningEffort: options.reasoningEffort } : {}),
      }),
    ),
  conversation: (id: string) => request<ConversationDetail>(`/conversations/${id}`),
  updateConversation: (
    id: string,
    payload: {
      title?: string;
      archived?: boolean;
      pinned?: boolean;
      agentId?: string;
      modelId?: string | null;
      workspaceId?: string | null;
      permissionMode?: 'readonly' | 'ask' | 'auto';
      memoryMode?: 'auto' | 'off';
      knowledgeBaseIds?: string[] | null;
      contextWindowOverride?: number | null;
      reasoningEffort?: ReasoningEffort;
      allowMemoryToCloud?: boolean;
      allowKnowledgeToCloud?: boolean;
    },
  ) => request<Conversation>(`/conversations/${id}`, json('PATCH', payload)),
  compactConversation: (id: string) =>
    request<{ summarized: boolean; upToSeq: number; messageCount: number; summary: string | null }>(
      `/conversations/${id}/compact`,
      json('POST'),
    ),
  deleteConversation: (id: string) => request<void>(`/conversations/${id}`, json('DELETE')),
  clearConversation: (id: string) =>
    request<{ ok: boolean; conversation: Conversation }>(`/conversations/${id}/clear`, json('POST')),
  exportConversation: (id: string, format: 'markdown' | 'json' = 'markdown', onProgress?: (progress: DownloadProgress) => void) =>
    fetchTextWithProgress(`/conversations/${id}/export?format=${format}`, onProgress),

  // 运行
  runs: async (params: { conversationId?: string; agentId?: string; limit?: number } = {}) => {
    const search = new URLSearchParams();
    if (params.conversationId) search.set('conversationId', params.conversationId);
    if (params.agentId) search.set('agentId', params.agentId);
    if (params.limit) search.set('limit', String(params.limit));
    const query = search.toString();
    return (await request<{ items: Run[] }>(`/runs${query ? `?${query}` : ''}`)).items;
  },
  cancelRun: (runId: string) => request<{ cancelled: boolean }>(`/runs/${runId}/cancel`, json('POST')),
  decideApproval: (runId: string, approvalId: string, decision: string) =>
    request<{ ok: boolean; decision: string }>(
      `/runs/${runId}/approvals/${approvalId}`,
      json('POST', { decision }),
    ),
  answerQuestion: (runId: string, questionId: string, answer: string) =>
    request<{ ok: boolean }>(`/runs/${runId}/questions/${questionId}`, json('POST', { answer })),
  acceptRun: (runId: string) =>
    request<{ ok: boolean; accepted: number }>(`/runs/${runId}/accept`, json('POST')),
  rollbackRun: (runId: string) =>
    request<{ ok: boolean; restored: string[] }>(`/runs/${runId}/rollback`, json('POST')),
  exportRun: (runId: string, format: 'markdown' | 'json' = 'markdown', onProgress?: (progress: DownloadProgress) => void) =>
    fetchTextWithProgress(`/runs/${runId}/export?format=${format}`, onProgress),
  replayRun: (runId: string, payload: { modelId?: string | null; agentId?: string | null } = {}) =>
    request<ReplayResult>(`/runs/${runId}/replay`, json('POST', payload)),

  // 记忆
  memory: async (params: { scope?: string; q?: string; includeArchived?: boolean } = {}) => {
    const search = new URLSearchParams();
    if (params.scope) search.set('scope', params.scope);
    if (params.q) search.set('q', params.q);
    if (params.includeArchived) search.set('includeArchived', 'true');
    const query = search.toString();
    return (await request<{ items: MemoryItem[] }>(`/memory${query ? `?${query}` : ''}`)).items;
  },
  addMemory: (payload: { content: string; kind?: string; scope?: string; key?: string; confidence?: number }) =>
    request<MemoryItem>('/memory', json('POST', payload)),
  updateMemory: (id: string, payload: Record<string, unknown>) =>
    request<MemoryItem>(`/memory/${id}`, json('PATCH', payload)),
  deleteMemory: (id: string) => request<void>(`/memory/${id}`, json('DELETE')),
  exportMemories: async (onProgress?: (progress: DownloadProgress) => void) =>
    JSON.parse(await fetchTextWithProgress('/memory/export', onProgress)) as {
      exportedAt: string;
      items: MemoryItem[];
    },
  memoryDuplicates: async (scope?: string) => {
    const query = scope ? `?scope=${encodeURIComponent(scope)}` : '';
    return (
      await request<{
        items: Array<{
          similarity: number;
          a: { id: string; key: string; content: string; confidence: number };
          b: { id: string; key: string; content: string; confidence: number };
        }>;
      }>(`/memory/duplicates${query}`)
    ).items;
  },
  cleanupMemoryDuplicates: (scope?: string) =>
    request<{ ok: boolean; archived: number; groups: number }>(
      '/memory/cleanup-duplicates',
      json('POST', scope ? { scope } : {}),
    ),
  importMemories: (items: unknown[]) =>
    request<{ ok: boolean; created: number; updated: number; skipped: number }>(
      '/memory/import',
      json('POST', { items }),
    ),

  // 知识库
  knowledgeBases: async () => (await request<{ items: KnowledgeBase[] }>('/knowledge-bases')).items,
  createKnowledgeBase: (payload: { name: string; description?: string }) =>
    request<KnowledgeBase>('/knowledge-bases', json('POST', payload)),
  deleteKnowledgeBase: (id: string) => request<void>(`/knowledge-bases/${id}`, json('DELETE')),
  knowledgeDocuments: async (baseId: string) =>
    (await request<{ items: KnowledgeDocument[] }>(`/knowledge-bases/${baseId}/documents`)).items,
  createKnowledgeDocument: (baseId: string, payload: { title: string; content: string; source?: string }) =>
    request<KnowledgeDocument>(`/knowledge-bases/${baseId}/documents`, json('POST', payload)),
  deleteKnowledgeDocument: (id: string) => request<void>(`/knowledge-documents/${id}`, json('DELETE')),
  searchKnowledge: async (
    query: string,
    options: { baseId?: string; weight?: number } = {},
  ) => {
    const search = new URLSearchParams({ q: query });
    if (options.baseId) search.set('baseId', options.baseId);
    if (typeof options.weight === 'number') search.set('weight', String(options.weight));
    return request<{ items: KnowledgeHit[]; embedding?: KnowledgeEmbeddingStatus }>(
      `/knowledge/search?${search.toString()}`,
    );
  },
  updateKnowledgeDocument: (id: string, payload: { title?: string; content?: string }) =>
    request<KnowledgeDocument>(`/knowledge-documents/${id}`, json('PATCH', payload)),
  reindexKnowledgeDocument: (id: string) =>
    request<KnowledgeDocument>(`/knowledge-documents/${id}/reindex`, json('POST')),
  createKnowledgeFromUrl: (baseId: string, payload: { url: string; title?: string }) =>
    request<KnowledgeDocument>(`/knowledge-bases/${baseId}/documents/from-url`, json('POST', payload)),
  uploadKnowledgeDocument: (
    baseId: string,
    filename: string,
    base64: string,
    onProgress?: (progress: UploadProgress) => void,
  ) =>
    uploadJsonWithProgress<KnowledgeDocument>(
      `/knowledge-bases/${baseId}/documents/upload`,
      { filename, base64 },
      onProgress,
    ),
  knowledgeEmbeddingSettings: () => request<KnowledgeEmbeddingStatus>('/knowledge/settings'),
  setKnowledgeEmbeddingSettings: (payload: { modelId: string | null; weight?: number }) =>
    request<KnowledgeEmbeddingStatus>('/knowledge/settings', json('PUT', payload)),

  // 工具
  tools: async () => (await request<{ items: ToolInfo[] }>('/tools')).items,
  computerStatus: () => request<ComputerStatus>('/computer/status'),
  uploadAttachment: (
    payload: { name: string; mime: string; dataUrl: string },
    onProgress?: (progress: UploadProgress) => void,
  ) => uploadJsonWithProgress<StoredAttachment>('/attachments', payload, onProgress),
  deleteAttachment: (id: string) =>
    request<void>(`/attachments/${encodeURIComponent(id)}`, json('DELETE')),

  // 工作区
  workspaces: async () => (await request<{ items: Workspace[] }>('/workspaces')).items,
  addWorkspace: (path: string) => request<Workspace>('/workspaces', json('POST', { path })),
  deleteWorkspace: (id: string) => request<void>(`/workspaces/${id}`, json('DELETE')),
  createWorktree: (id: string, branch?: string) =>
    request<Workspace>(`/workspaces/${id}/worktree`, json('POST', branch ? { branch } : {})),
  workspaceTree: (id: string) =>
    request<{ id: string; name: string; path: string; entries: WorkspaceTreeEntry[] }>(`/workspaces/${id}/tree`),
  workspaceFile: (id: string, path: string) =>
    request<{ path: string; size: number; binary: boolean; truncated?: boolean; content: string }>(
      `/workspaces/${id}/file?path=${encodeURIComponent(path)}`,
    ),
  workspaceGit: (id: string) =>
    request<{ isRepo: boolean; branch?: string; changedFiles?: string[]; error?: string }>(`/workspaces/${id}/git`),
  fsList: (path?: string) =>
    request<{ path: string; parent: string | null; entries: Array<{ name: string; path: string }> }>(
      `/fs/list${path ? `?path=${encodeURIComponent(path)}` : ''}`,
    ),

  // 数据与备份
  backup: () =>
    request<{ file: string; name: string; size: number; createdAt: string }>('/backup', json('POST')),
  backups: async () =>
    (
      await request<{ items: Array<{ name: string; file: string; size: number; createdAt: string }> }>(
        '/backups',
      )
    ).items,
  resetAll: () => request<{ ok: boolean }>('/reset', json('POST')),
  getDataDir: () =>
    request<{ dataDir: string; bootstrapDataDir: string; settingsFile: string; restartRequired: boolean }>(
      '/settings/data-dir',
    ),
  setDataDir: (dataDir: string) =>
    request<{ dataDir: string; restartRequired: boolean }>('/settings/data-dir', json('PUT', { dataDir })),

  // 四期：MCP 服务
  mcpServers: async () => (await request<{ items: McpServer[] }>('/mcp-servers')).items,
  createMcpServer: (payload: Record<string, unknown>) => request<McpServer>('/mcp-servers', json('POST', payload)),
  updateMcpServer: (id: string, payload: Record<string, unknown>) =>
    request<McpServer>(`/mcp-servers/${id}`, json('PATCH', payload)),
  deleteMcpServer: (id: string) => request<void>(`/mcp-servers/${id}`, json('DELETE')),
  refreshMcpServer: (id: string) =>
    request<{ ok: boolean; error: string | null; server: McpServer | null }>(`/mcp-servers/${id}/refresh`, json('POST')),
  testMcpServer: (payload: Record<string, unknown>) =>
    request<McpTestResult>('/mcp-servers/test', json('POST', payload)),
  mcpResources: async (id: string) =>
    (await request<{ items: McpResourceInfo[] }>(`/mcp-servers/${id}/resources`)).items,
  readMcpResource: (id: string, uri: string) =>
    request<{ contents: Array<{ uri: string; mimeType?: string | null; text?: string; blob?: string }> }>(
      `/mcp-servers/${id}/resources/read`,
      json('POST', { uri }),
    ),

  // 四期：技能 / 自定义命令 / 规则
  skills: async (workspaceId?: string) => {
    const query = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : '';
    return request<{ items: SkillInfo[]; userDir: string }>(`/skills${query}`);
  },
  createSkill: (payload: { name: string; description?: string; content: string }) =>
    request<SkillInfo>('/skills', json('POST', payload)),
  toggleSkill: (id: string, enabled: boolean) =>
    request<{ ok: boolean; id: string; enabled: boolean }>(
      `/skills/${encodeURIComponent(id)}/toggle`,
      json('POST', { enabled }),
    ),
  deleteSkill: (id: string) => request<void>(`/skills/${encodeURIComponent(id)}`, json('DELETE')),
  commands: async (workspaceId?: string) => {
    const query = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : '';
    return (await request<{ items: CommandInfo[] }>(`/commands${query}`)).items;
  },
  saveCommand: (payload: { name: string; description?: string; argumentHint?: string; template: string }) =>
    request<CommandInfo>('/commands', json('POST', payload)),
  deleteCommand: (name: string) => request<void>(`/commands/${encodeURIComponent(name)}`, json('DELETE')),
  rules: (workspaceId?: string) => {
    const query = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : '';
    return request<{
      enabled: boolean;
      items: RuleItem[];
      totalChars: number;
      userPath: string;
      template: string;
    }>(`/rules${query}`);
  },
  saveUserRules: (content: string) =>
    request<{ ok: boolean; enabled: boolean; items: RuleItem[]; totalChars: number }>(
      '/rules/user',
      json('PUT', { content }),
    ),
  setRulesEnabled: (enabled: boolean) =>
    request<{ ok: boolean; enabled: boolean }>('/rules/settings', json('PUT', { enabled })),

  // 四期：插件导入导出 & 内置精选目录
  plugins: () =>
    request<{ catalog: PluginCatalogSummary[]; installed: { skills: number; commands: number } }>('/plugins'),
  installCatalogPlugin: (id: string) =>
    request<{ ok: boolean; pluginId: string; pluginName: string; installed: { skills: string[]; commands: string[] } }>(
      `/plugins/catalog/${encodeURIComponent(id)}/install`,
      json('POST'),
    ),
  exportPluginBundle: async () => {
    const response = await fetch(`${apiBase()}/plugins/export`);
    if (!response.ok) throw new Error(translate('api.exportFailed', { status: response.status }));
    return response.text();
  },
  importPluginBundle: (bundle: unknown) =>
    request<{ ok: boolean; name: string; installed: { skills: string[]; commands: string[] } }>(
      '/plugins/import',
      json('POST', { bundle }),
    ),

  // 四期：自动化
  automations: async () => (await request<{ items: Automation[] }>('/automations')).items,
  createAutomation: (payload: Record<string, unknown>) => request<Automation>('/automations', json('POST', payload)),
  updateAutomation: (id: string, payload: Record<string, unknown>) =>
    request<Automation>(`/automations/${id}`, json('PATCH', payload)),
  deleteAutomation: (id: string) => request<void>(`/automations/${id}`, json('DELETE')),
  runAutomation: (id: string) =>
    request<{
      ok: boolean;
      conversationId: string | null;
      runId: string | null;
      status: string;
      output: string;
      error: string | null;
      automationRun: AutomationRun | null;
      automation: Automation | null;
    }>(`/automations/${id}/run`, json('POST')),
  automationRuns: async (id: string) =>
    (await request<{ items: AutomationRun[] }>(`/automations/${id}/runs`)).items,

  // 四期：评测
  evalSuites: async () => (await request<{ items: EvalSuite[] }>('/eval-suites')).items,
  createEvalSuite: (payload: { name: string; description?: string }) =>
    request<EvalSuite>('/eval-suites', json('POST', payload)),
  updateEvalSuite: (id: string, payload: { name?: string; description?: string }) =>
    request<EvalSuite>(`/eval-suites/${id}`, json('PATCH', payload)),
  deleteEvalSuite: (id: string) => request<void>(`/eval-suites/${id}`, json('DELETE')),
  evalCases: async (suiteId: string) =>
    (await request<{ items: EvalCase[] }>(`/eval-suites/${suiteId}/cases`)).items,
  createEvalCase: (suiteId: string, payload: Record<string, unknown>) =>
    request<EvalCase>(`/eval-suites/${suiteId}/cases`, json('POST', payload)),
  updateEvalCase: (id: string, payload: Record<string, unknown>) =>
    request<EvalCase>(`/eval-cases/${id}`, json('PATCH', payload)),
  deleteEvalCase: (id: string) => request<void>(`/eval-cases/${id}`, json('DELETE')),
  runEvalSuite: (suiteId: string, payload: { modelId?: string | null } = {}) =>
    request<EvalRun>(`/eval-suites/${suiteId}/run`, json('POST', payload)),
  evalRuns: async (suiteId?: string) => {
    const query = suiteId ? `?suiteId=${encodeURIComponent(suiteId)}` : '';
    return (await request<{ items: EvalRun[] }>(`/eval-runs${query}`)).items;
  },
  evalRun: (id: string) => request<EvalRun>(`/eval-runs/${id}`),
  evalReport: async (id: string, format: 'markdown' | 'json' = 'markdown') => {
    const response = await fetch(`${apiBase()}/eval-runs/${id}/report?format=${format}`);
    if (!response.ok) throw new Error(translate('api.exportFailed', { status: response.status }));
    return response.text();
  },
};

/**
 * 通用 SSE 消费：POST 到本地网关并逐条回调事件。
 */
async function consumeSse(
  path: string,
  body: unknown,
  onEvent: (event: StreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`${apiBase()}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
  } catch {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    throw new Error(translate('api.gatewayUnavailableShort'));
  }

  if (!response.ok) {
    let message = translate('api.requestFailed', { status: response.status });
    try {
      const data = await response.json();
      if (data?.error) message = data.error;
    } catch {
      // 保留默认信息
    }
    throw new Error(message);
  }
  if (!response.body) throw new Error(translate('api.emptyResponse'));

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let boundary = buffer.indexOf('\n\n');
    while (boundary !== -1) {
      const raw = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      boundary = buffer.indexOf('\n\n');

      let data = '';
      for (const line of raw.split('\n')) {
        if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      if (!data) continue;
      try {
        onEvent(JSON.parse(data) as StreamEvent);
      } catch {
        // 忽略无法解析的事件
      }
    }
  }
}

/** 发送消息并消费 SSE 流。 */
export async function streamMessage(
  conversationId: string,
  input: string,
  onEvent: (event: StreamEvent) => void,
  signal?: AbortSignal,
  options: { planMode?: boolean; attachments?: StoredAttachment[]; images?: MessageImage[] } = {},
): Promise<void> {
  await consumeSse(
    `/conversations/${conversationId}/messages`,
    {
      input,
      ...(options.planMode ? { planMode: true } : {}),
      ...(options.attachments && options.attachments.length > 0 ? { attachments: options.attachments } : {}),
      ...(options.images && options.images.length > 0 ? { images: options.images } : {}),
    },
    onEvent,
    signal,
  );
}

/**
 * 重跑某条用户消息之后的回复：重新生成 / 编辑后重发 / 失败重试。
 * 传 input 表示编辑后重发；不传表示用原内容重新生成。
 */
export async function rerunMessage(
  conversationId: string,
  messageId: string,
  input: string | undefined,
  onEvent: (event: StreamEvent) => void,
  signal?: AbortSignal,
  options: { planMode?: boolean; attachments?: StoredAttachment[]; images?: MessageImage[] } = {},
): Promise<void> {
  await consumeSse(
    `/conversations/${conversationId}/messages/${messageId}/rerun`,
    {
      ...(input !== undefined ? { input } : {}),
      ...(options.planMode ? { planMode: true } : {}),
      ...(options.attachments && options.attachments.length > 0 ? { attachments: options.attachments } : {}),
      ...(options.images && options.images.length > 0 ? { images: options.images } : {}),
    },
    onEvent,
    signal,
  );
}
