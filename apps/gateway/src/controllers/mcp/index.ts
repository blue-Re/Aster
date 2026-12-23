import type { Context } from 'koa';
import { createMcpServerSchema, mcpTestSchema, updateMcpServerSchema } from '@agent-harness/contracts';
import { getDb } from '../../db.js';
import { McpServerRepository, type McpServerRow } from '../../repositories/mcp.js';
import { McpManager } from '../../services/mcp/manager.js';
import type { McpClientOptions } from '../../runtime/mcp/client.js';
import { errorMessage } from '../../runtime/errors.js';

function transportError(input: { transport: 'stdio' | 'http'; command?: string | null; url?: string | null }): string | null {
  if (input.transport === 'http') {
    if (!input.url || !input.url.trim()) return 'HTTP 类型的 MCP 服务需要填写 URL';
    return null;
  }
  if (!input.command || !input.command.trim()) return 'stdio 类型的 MCP 服务需要填写启动命令';
  return null;
}

export class McpController {
  private readonly repo = new McpServerRepository(getDb());
  private readonly manager = new McpManager(getDb());

  async list(ctx: Context) {
    ctx.body = { items: this.repo.list() };
  }

  async get(ctx: Context) {
    const server = this.repo.findById(ctx.params.id);
    if (!server) ctx.throw(404, 'MCP 服务不存在');
    ctx.body = server;
  }

  async create(ctx: Context) {
    const parsed = createMcpServerSchema.safeParse(ctx.request.body);
    if (!parsed.success) ctx.throw(400, parsed.error.message);
    const invalid = transportError(parsed.data);
    if (invalid) ctx.throw(400, invalid);
    const created = this.repo.create(parsed.data);
    if (created.enabled) await this.manager.refresh(created.id);
    ctx.status = 201;
    ctx.body = this.repo.findById(created.id);
  }

  async update(ctx: Context) {
    const existing = this.repo.findById(ctx.params.id);
    if (!existing) ctx.throw(404, 'MCP 服务不存在');
    const parsed = updateMcpServerSchema.safeParse(ctx.request.body);
    if (!parsed.success) ctx.throw(400, parsed.error.message);
    const merged = {
      transport: parsed.data.transport ?? existing.transport,
      command: parsed.data.command !== undefined ? parsed.data.command : existing.command,
      url: parsed.data.url !== undefined ? parsed.data.url : existing.url,
    };
    const invalid = transportError(merged);
    if (invalid) ctx.throw(400, invalid);
    const updated = this.repo.update(existing.id, parsed.data);
    if (!updated) ctx.throw(404, 'MCP 服务不存在');
    // 配置或启停状态变化：断开旧连接；启用状态下重新连接并刷新工具缓存
    this.manager.disconnect(existing.id);
    if (updated.enabled) await this.manager.refresh(updated.id);
    else this.repo.setStatus(updated.id, { status: 'disabled', lastError: null });
    ctx.body = this.repo.findById(updated.id);
  }

  async remove(ctx: Context) {
    const existing = this.repo.findById(ctx.params.id);
    if (!existing) ctx.throw(404, 'MCP 服务不存在');
    this.manager.disconnect(existing.id);
    this.repo.remove(existing.id);
    ctx.status = 204;
  }

  /** POST /api/mcp-servers/:id/refresh —— 重新连接并刷新工具 / 资源缓存 */
  async refresh(ctx: Context) {
    const existing = this.repo.findById(ctx.params.id);
    if (!existing) ctx.throw(404, 'MCP 服务不存在');
    const result = await this.manager.refresh(existing.id);
    if (result.error && !result.server) ctx.throw(400, result.error);
    ctx.body = { ok: result.ok, error: result.error ?? null, server: result.server };
  }

  /** POST /api/mcp-servers/test —— 用未保存的配置测试连通性 */
  async test(ctx: Context) {
    const parsed = mcpTestSchema.safeParse(ctx.request.body ?? {});
    if (!parsed.success) ctx.throw(400, parsed.error.message);
    const invalid = transportError(parsed.data);
    if (invalid) ctx.throw(400, invalid);
    const options: McpClientOptions =
      parsed.data.transport === 'http'
        ? { transport: 'http', url: parsed.data.url!, headers: parsed.data.headers ?? {} }
        : {
            transport: 'stdio',
            command: parsed.data.command!.trim(),
            args: parsed.data.args ?? [],
            env: parsed.data.env ?? {},
            cwd: parsed.data.cwd ?? null,
          };
    ctx.body = await this.manager.testConfig(options);
  }

  /** GET /api/mcp-servers/:id/resources?refresh=1 —— 列出资源 */
  async resources(ctx: Context) {
    const existing = this.repo.findById(ctx.params.id);
    if (!existing) ctx.throw(404, 'MCP 服务不存在');
    try {
      const refresh = ctx.query.refresh === '1' || ctx.query.refresh === 'true';
      ctx.body = { items: await this.manager.listResources(existing.id, refresh) };
    } catch (error) {
      ctx.throw(400, errorMessage(error));
    }
  }

  /** POST /api/mcp-servers/:id/resources/read —— 读取资源内容 { uri } */
  async readResource(ctx: Context) {
    const existing = this.repo.findById(ctx.params.id);
    if (!existing) ctx.throw(404, 'MCP 服务不存在');
    const body = (ctx.request.body ?? {}) as Record<string, unknown>;
    const uri = typeof body.uri === 'string' ? body.uri.trim() : '';
    if (!uri) ctx.throw(400, '缺少资源 uri');
    try {
      const contents = await this.manager.readResource(existing.id, uri);
      ctx.body = {
        contents: contents.map((item) => ({
          ...item,
          ...(typeof item.text === 'string' && item.text.length > 200_000
            ? { text: `${item.text.slice(0, 200_000)}\n…[内容过长，已截断]` }
            : {}),
        })),
      };
    } catch (error) {
      ctx.throw(400, errorMessage(error));
    }
  }
}

export function summarizeMcpServer(row: McpServerRow): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    transport: row.transport,
    status: row.status,
    enabled: row.enabled,
    toolCount: row.tools.length,
    resourceCount: row.resources.length,
  };
}
