import { randomUUID } from 'node:crypto';
import type { HarnessDb } from '@agent-harness/db';
import type { McpResourceInfo, McpToolInfo } from '../runtime/mcp/client.js';

export type McpTransport = 'stdio' | 'http';
export type McpServerStatus = 'unknown' | 'connected' | 'error' | 'disabled';

export type McpServerRow = {
  id: string;
  name: string;
  description: string;
  transport: McpTransport;
  command: string | null;
  args: string[];
  env: Record<string, string>;
  cwd: string | null;
  url: string | null;
  headers: Record<string, string>;
  enabled: boolean;
  status: McpServerStatus;
  lastError: string | null;
  serverInfo: Record<string, unknown> | null;
  tools: McpToolInfo[];
  resources: McpResourceInfo[];
  lastConnectedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

type RawMcpServer = {
  id: string;
  name: string;
  description: string;
  transport: string;
  command: string | null;
  args: string;
  env: string;
  cwd: string | null;
  url: string | null;
  headers: string;
  enabled: number;
  status: string;
  last_error: string | null;
  server_info: string | null;
  tools_cache: string;
  resources_cache: string;
  last_connected_at: string | null;
  created_at: string;
  updated_at: string;
};

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function parseRecord(raw: string | null | undefined): Record<string, string> {
  const value = parseJson<unknown>(raw, {});
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string') out[key] = item;
  }
  return out;
}

function mapRow(row: RawMcpServer): McpServerRow {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    transport: row.transport === 'http' ? 'http' : 'stdio',
    command: row.command,
    args: parseJson<string[]>(row.args, []),
    env: parseRecord(row.env),
    cwd: row.cwd,
    url: row.url,
    headers: parseRecord(row.headers),
    enabled: Boolean(row.enabled),
    status:
      row.status === 'connected' || row.status === 'error' || row.status === 'disabled'
        ? row.status
        : row.enabled
          ? 'unknown'
          : 'disabled',
    lastError: row.last_error,
    serverInfo: parseJson<Record<string, unknown> | null>(row.server_info, null),
    tools: parseJson<McpToolInfo[]>(row.tools_cache, []),
    resources: parseJson<McpResourceInfo[]>(row.resources_cache, []),
    lastConnectedAt: row.last_connected_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export type McpServerCreateInput = {
  name: string;
  description?: string;
  transport?: McpTransport;
  command?: string | null;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string | null;
  url?: string | null;
  headers?: Record<string, string>;
  enabled?: boolean;
};

export type McpServerUpdateInput = Partial<McpServerCreateInput>;

export class McpServerRepository {
  constructor(private readonly db: HarnessDb) {}

  list(): McpServerRow[] {
    const rows = this.db.prepare('SELECT * FROM mcp_servers ORDER BY created_at ASC').all() as unknown as RawMcpServer[];
    return rows.map(mapRow);
  }

  listEnabled(): McpServerRow[] {
    return this.list().filter((row) => row.enabled);
  }

  findById(id: string): McpServerRow | null {
    const row = this.db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(id) as unknown as
      | RawMcpServer
      | undefined;
    return row ? mapRow(row) : null;
  }

  create(input: McpServerCreateInput): McpServerRow {
    const id = `mcp_${randomUUID()}`;
    const now = new Date().toISOString();
    const enabled = input.enabled !== false;
    this.db
      .prepare(
        `INSERT INTO mcp_servers (id, name, description, transport, command, args, env, cwd, url, headers, enabled, status, last_error, server_info, tools_cache, resources_cache, last_connected_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, '[]', '[]', NULL, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.description ?? '',
        input.transport ?? 'stdio',
        input.command ?? null,
        JSON.stringify(input.args ?? []),
        JSON.stringify(input.env ?? {}),
        input.cwd ?? null,
        input.url ?? null,
        JSON.stringify(input.headers ?? {}),
        enabled ? 1 : 0,
        enabled ? 'unknown' : 'disabled',
        now,
        now,
      );
    return this.findById(id)!;
  }

  update(id: string, patch: McpServerUpdateInput): McpServerRow | null {
    const existing = this.findById(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    const enabled = patch.enabled ?? existing.enabled;
    const status = enabled ? (existing.status === 'disabled' ? 'unknown' : existing.status) : 'disabled';
    this.db
      .prepare(
        `UPDATE mcp_servers SET name = ?, description = ?, transport = ?, command = ?, args = ?, env = ?, cwd = ?, url = ?, headers = ?, enabled = ?, status = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        patch.name ?? existing.name,
        patch.description ?? existing.description,
        patch.transport ?? existing.transport,
        patch.command !== undefined ? patch.command : existing.command,
        JSON.stringify(patch.args ?? existing.args),
        JSON.stringify(patch.env ?? existing.env),
        patch.cwd !== undefined ? patch.cwd : existing.cwd,
        patch.url !== undefined ? patch.url : existing.url,
        JSON.stringify(patch.headers ?? existing.headers),
        enabled ? 1 : 0,
        status,
        now,
        id,
      );
    return this.findById(id);
  }

  setStatus(
    id: string,
    patch: {
      status: McpServerStatus;
      lastError?: string | null;
      serverInfo?: Record<string, unknown> | null;
      lastConnectedAt?: string | null;
    },
  ): void {
    const existing = this.findById(id);
    if (!existing) return;
    this.db
      .prepare(
        'UPDATE mcp_servers SET status = ?, last_error = ?, server_info = ?, last_connected_at = ?, updated_at = ? WHERE id = ?',
      )
      .run(
        patch.status,
        patch.lastError !== undefined ? patch.lastError : existing.lastError,
        patch.serverInfo !== undefined ? (patch.serverInfo ? JSON.stringify(patch.serverInfo) : null) : existing.serverInfo ? JSON.stringify(existing.serverInfo) : null,
        patch.lastConnectedAt !== undefined ? patch.lastConnectedAt : existing.lastConnectedAt,
        new Date().toISOString(),
        id,
      );
  }

  setCache(id: string, cache: { tools: McpToolInfo[]; resources: McpResourceInfo[] }): void {
    this.db
      .prepare('UPDATE mcp_servers SET tools_cache = ?, resources_cache = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(cache.tools), JSON.stringify(cache.resources), new Date().toISOString(), id);
  }

  remove(id: string): boolean {
    const result = this.db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }
}
