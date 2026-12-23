import type { HarnessDb } from '@agent-harness/db';
import {
  McpClient,
  McpConnectionError,
  mcpContentToText,
  type McpClientOptions,
  type McpInitResult,
  type McpResourceContent,
  type McpResourceInfo,
  type McpToolInfo,
} from '../../runtime/mcp/client.js';
import { McpServerRepository, type McpServerRow } from '../../repositories/mcp.js';
import type { JsonSchema } from '../../runtime/tools/types.js';

type LiveConnection = {
  fingerprint: string;
  client: McpClient;
  init: McpInitResult;
};

/** 活跃连接池：serverId → 连接（进程重启 / 配置变更后自动重建） */
const liveConnections = new Map<string, LiveConnection>();

export type McpToolBinding = {
  /** 暴露给模型的函数名（mcp__<server>__<tool>） */
  exposedName: string;
  serverId: string;
  serverName: string;
  toolName: string;
  description: string;
  inputSchema: JsonSchema;
};

export type McpRefreshResult = {
  ok: boolean;
  error?: string;
  server: McpServerRow | null;
};

export type McpConfigTestResult = {
  ok: boolean;
  error?: string;
  protocolVersion?: string | null;
  serverInfo?: { name?: string; version?: string } | null;
  capabilities?: Record<string, unknown>;
  tools?: McpToolInfo[];
  resources?: McpResourceInfo[];
  durationMs?: number;
};

export type McpToolCallOutcome = {
  ok: boolean;
  result?: unknown;
  error?: string;
};

function fingerprintOf(row: McpServerRow): string {
  return JSON.stringify({
    transport: row.transport,
    command: row.command,
    args: row.args,
    env: row.env,
    cwd: row.cwd,
    url: row.url,
    headers: row.headers,
  });
}

function clientOptionsOf(row: McpServerRow): McpClientOptions {
  if (row.transport === 'http') {
    if (!row.url) throw new McpConnectionError('HTTP 类型的 MCP 服务需要填写 URL');
    return { transport: 'http', url: row.url, headers: row.headers };
  }
  if (!row.command || !row.command.trim()) {
    throw new McpConnectionError('stdio 类型的 MCP 服务需要填写启动命令');
  }
  return {
    transport: 'stdio',
    command: row.command,
    args: row.args,
    env: row.env,
    cwd: row.cwd,
  };
}

export function slugifyMcpName(raw: string, fallback = 'server'): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return slug || fallback;
}

/** 把 MCP 工具名映射成 OpenAI 风格的函数名（仅字母数字下划线短横线，最长 64） */
export function exposedMcpToolName(serverSlug: string, toolName: string): string {
  const prefix = `mcp__${serverSlug}__`;
  const safeTool = toolName.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${prefix}${safeTool}`.slice(0, 64);
}

export class McpManager {
  private readonly repo: McpServerRepository;

  constructor(private readonly db: HarnessDb) {
    this.repo = new McpServerRepository(db);
  }

  private async ensureConnected(row: McpServerRow): Promise<LiveConnection> {
    const fingerprint = fingerprintOf(row);
    const existing = liveConnections.get(row.id);
    if (existing && existing.fingerprint === fingerprint) return existing;
    if (existing) {
      existing.client.close();
      liveConnections.delete(row.id);
    }
    const client = new McpClient(clientOptionsOf(row));
    const init = await client.connect();
    const connection: LiveConnection = { fingerprint, client, init };
    liveConnections.set(row.id, connection);
    return connection;
  }

  disconnect(serverId: string): void {
    const existing = liveConnections.get(serverId);
    if (!existing) return;
    existing.client.close();
    liveConnections.delete(serverId);
  }

  closeAll(): void {
    for (const [, connection] of liveConnections) connection.client.close();
    liveConnections.clear();
  }

  /** 用未保存的配置做一次连通性测试（不落库、不占用连接池） */
  async testConfig(options: McpClientOptions): Promise<McpConfigTestResult> {
    const startedAt = Date.now();
    const client = new McpClient(options);
    try {
      const init = await client.connect();
      const tools = await client.listTools().catch(() => [] as McpToolInfo[]);
      const resources = await client.listResources().catch(() => [] as McpResourceInfo[]);
      return {
        ok: true,
        protocolVersion: init.protocolVersion,
        serverInfo: init.serverInfo,
        capabilities: init.capabilities,
        tools,
        resources,
        durationMs: Date.now() - startedAt,
      };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        durationMs: Date.now() - startedAt,
      };
    } finally {
      client.close();
    }
  }

  /** 连接服务端并刷新工具 / 资源缓存与状态 */
  async refresh(serverId: string): Promise<McpRefreshResult> {
    const row = this.repo.findById(serverId);
    if (!row) return { ok: false, error: 'MCP 服务不存在', server: null };
    if (!row.enabled) {
      this.disconnect(serverId);
      this.repo.setStatus(serverId, { status: 'disabled', lastError: null });
      return { ok: false, error: '该 MCP 服务已停用', server: this.repo.findById(serverId) };
    }
    try {
      const connection = await this.ensureConnected(row);
      const tools = await connection.client.listTools().catch((error: unknown) => {
        // 没有 tools 能力的服务（只提供 resources）会返回 Method not found，视为空列表
        if (error instanceof McpConnectionError && /Method not found|-32601/i.test(error.message)) return [];
        throw error;
      });
      const resources = await connection.client.listResources().catch(() => [] as McpResourceInfo[]);
      this.repo.setCache(serverId, { tools, resources });
      this.repo.setStatus(serverId, {
        status: 'connected',
        lastError: null,
        serverInfo: {
          protocolVersion: connection.init.protocolVersion,
          serverInfo: connection.init.serverInfo,
          capabilities: connection.init.capabilities,
        },
        lastConnectedAt: new Date().toISOString(),
      });
      return { ok: true, server: this.repo.findById(serverId) };
    } catch (error) {
      this.disconnect(serverId);
      const message = error instanceof Error ? error.message : String(error);
      this.repo.setStatus(serverId, { status: 'error', lastError: message });
      return { ok: false, error: message, server: this.repo.findById(serverId) };
    }
  }

  async listResources(serverId: string, refresh = false): Promise<McpResourceInfo[]> {
    const row = this.repo.findById(serverId);
    if (!row) throw new McpConnectionError('MCP 服务不存在');
    if (!row.enabled) throw new McpConnectionError('该 MCP 服务已停用');
    if (!refresh && row.status === 'connected' && row.resources.length > 0) return row.resources;
    const connection = await this.ensureConnected(row);
    const resources = await connection.client.listResources();
    this.repo.setCache(serverId, { tools: row.tools, resources });
    return resources;
  }

  async readResource(serverId: string, uri: string): Promise<McpResourceContent[]> {
    const row = this.repo.findById(serverId);
    if (!row) throw new McpConnectionError('MCP 服务不存在');
    if (!row.enabled) throw new McpConnectionError('该 MCP 服务已停用');
    const connection = await this.ensureConnected(row);
    return connection.client.readResource(uri);
  }

  async callTool(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
    options: { signal?: AbortSignal } = {},
  ): Promise<McpToolCallOutcome> {
    const row = this.repo.findById(serverId);
    if (!row) return { ok: false, error: 'MCP 服务不存在' };
    if (!row.enabled) return { ok: false, error: `MCP 服务「${row.name}」已停用` };
    try {
      const connection = await this.ensureConnected(row);
      const response = await connection.client.callTool(toolName, args, { signal: options.signal });
      const text = mcpContentToText(response.content);
      if (response.isError) {
        return { ok: false, error: text || `MCP 工具 ${toolName} 返回了错误` };
      }
      const result: Record<string, unknown> = { server: row.name, tool: toolName, text };
      if (response.structuredContent !== undefined) result.structuredContent = response.structuredContent;
      return { ok: true, result };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!(error instanceof Error && error.name === 'AbortError')) {
        this.repo.setStatus(serverId, { status: 'error', lastError: message });
      }
      return { ok: false, error: message };
    }
  }

  /**
   * 为运行时构建「暴露函数名 → MCP 工具」绑定表。
   * 启用服务端的全部工具都会对模型可见（无论 Agent 的 toolNames 是否列出）。
   */
  toolBindings(): Map<string, McpToolBinding> {
    const bindings = new Map<string, McpToolBinding>();
    const usedSlugs = new Set<string>();
    for (const row of this.repo.listEnabled()) {
      let slug = slugifyMcpName(row.name);
      if (usedSlugs.has(slug)) {
        const shortId = row.id.replace(/^mcp_/, '').slice(0, 6).replace(/[^a-zA-Z0-9]/g, '');
        slug = `${slug}_${shortId || 'srv'}`;
      }
      usedSlugs.add(slug);
      for (const tool of row.tools) {
        let exposed = exposedMcpToolName(slug, tool.name);
        if (bindings.has(exposed)) {
          // 同一服务内不同工具清洗后重名：追加序号
          let index = 2;
          while (bindings.has(exposed)) {
            const suffix = `_${index}`;
            exposed = `${exposedMcpToolName(slug, tool.name).slice(0, 64 - suffix.length)}${suffix}`;
            index += 1;
          }
        }
        bindings.set(exposed, {
          exposedName: exposed,
          serverId: row.id,
          serverName: row.name,
          toolName: tool.name,
          description: tool.description || `${row.name} 提供的 MCP 工具 ${tool.name}`,
          inputSchema: tool.inputSchema,
        });
      }
    }
    return bindings;
  }
}
