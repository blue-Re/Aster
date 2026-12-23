import type { Context } from 'koa';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs';
import path, { basename } from 'node:path';
import { promisify } from 'node:util';
import { config } from '../../config/index.js';
import { createWorkspaceSchema } from '@agent-harness/contracts';
import { getDb } from '../../db.js';
import { WorkspaceRepository } from '../../repositories/workspaces.js';
import {
  SKIP_DIRS,
  getGitInfo,
  looksBinary,
  readFileText,
  resolveWorkspacePath,
  walkWorkspace,
} from '../../runtime/workspace.js';

const execFileAsync = promisify(execFile);

export class WorkspaceController {
  private readonly repository = new WorkspaceRepository(getDb());

  async list(ctx: Context) {
    ctx.body = { items: this.repository.list() };
  }

  async create(ctx: Context) {
    const parsed = createWorkspaceSchema.safeParse(ctx.request.body ?? {});
    if (!parsed.success) ctx.throw(400, parsed.error.message);
    let real: string;
    try {
      real = realpathSync(parsed.data.path.trim());
    } catch {
      ctx.throw(400, '目录不存在');
      return;
    }
    if (!statSync(real).isDirectory()) ctx.throw(400, '选择的不是目录');
    ctx.status = 201;
    ctx.body = this.repository.create(real, parsed.data.name);
  }

  async remove(ctx: Context) {
    if (!this.repository.remove(ctx.params.id)) ctx.throw(404, '工作区不存在');
    ctx.status = 204;
  }

  /** POST /api/workspaces/:id/worktree —— 为 git 仓库创建一个 worktree 并登记为工作区 */
  async worktree(ctx: Context) {
    const workspace = this.repository.findById(ctx.params.id);
    if (!workspace) ctx.throw(404, '工作区不存在');
    const body = (ctx.request.body ?? {}) as { branch?: string };
    const raw = String(body.branch ?? '').trim();
    const branch = (raw || `harness/${Date.now().toString(36)}`)
      .replace(/[^a-zA-Z0-9._/-]/g, '-')
      .replace(/^[-/.]+/, '');
    if (!branch) ctx.throw(400, '分支名称不合法');
    const dir = path.join(config.dataDir, 'worktrees');
    mkdirSync(dir, { recursive: true });
    const safeRepo = basename(workspace.path).replace(/[^a-zA-Z0-9._-]/g, '_') || 'repo';
    const safeBranch = branch.replace(/[^a-zA-Z0-9._-]/g, '_');
    const target = path.join(dir, `${safeRepo}-${safeBranch}-${Date.now().toString(36)}`);
    try {
      await execFileAsync('git', ['-C', workspace.path, 'worktree', 'add', '-b', branch, target, 'HEAD'], {
        timeout: 15_000,
      });
    } catch (error: any) {
      ctx.throw(400, `创建 worktree 失败：${String(error?.stderr || error?.message || error).slice(0, 300)}`);
      return;
    }
    const created = this.repository.create(target, `${workspace.name} · ${branch}`);
    ctx.status = 201;
    ctx.body = created;
  }

  /** 文件树（最多 1500 项） */
  async tree(ctx: Context) {
    const workspace = this.repository.findById(ctx.params.id);
    if (!workspace) ctx.throw(404, '工作区不存在');
    if (!existsSync(workspace.path)) ctx.throw(404, '工作区目录已不存在');
    const entries = walkWorkspace(workspace.path, { maxEntries: 1500, maxDepth: 6 }).map((entry) => ({
      path: entry.rel,
      type: entry.type,
      size: entry.size,
    }));
    ctx.body = { id: workspace.id, name: workspace.name, path: workspace.path, entries };
  }

  /** 文件预览（文本，最多 60KB） */
  async file(ctx: Context) {
    const workspace = this.repository.findById(ctx.params.id);
    if (!workspace) ctx.throw(404, '工作区不存在');
    const rel = typeof ctx.query.path === 'string' ? ctx.query.path : '';
    if (!rel.trim()) ctx.throw(400, 'path 不能为空');
    const resolved = resolveWorkspacePath(workspace.path, rel);
    if (!resolved.inside) ctx.throw(400, '路径超出工作区');
    if (!existsSync(resolved.abs)) ctx.throw(404, '文件不存在');
    const stats = statSync(resolved.abs);
    if (!stats.isFile()) ctx.throw(400, '不是文件');
    if (stats.size > 400_000) {
      ctx.body = { path: resolved.rel, size: stats.size, binary: true, content: '', truncated: true };
      return;
    }
    const raw = readFileText(resolved.abs, 450_000);
    const binary = looksBinary(raw);
    ctx.body = {
      path: resolved.rel,
      size: stats.size,
      binary,
      truncated: raw.length > 60_000,
      content: binary ? '' : raw.slice(0, 60_000),
    };
  }

  async git(ctx: Context) {
    const workspace = this.repository.findById(ctx.params.id);
    if (!workspace) ctx.throw(404, '工作区不存在');
    ctx.body = await getGitInfo(workspace.path);
  }

  /** 目录浏览器：给"选择工作区"弹窗用（本机 127.0.0.1 网关） */
  async fsList(ctx: Context) {
    const raw = typeof ctx.query.path === 'string' ? ctx.query.path.trim() : '';
    const dir = raw ? path.resolve(raw) : process.env.HOME || '/';
    let real: string;
    try {
      real = realpathSync(dir);
    } catch {
      ctx.throw(400, '目录不存在');
      return;
    }
    if (!statSync(real).isDirectory()) ctx.throw(400, '不是目录');
    let names: string[] = [];
    try {
      names = readdirSync(real, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !SKIP_DIRS.has(entry.name))
        .map((entry) => entry.name)
        .sort((a, b) => a.localeCompare(b))
        .slice(0, 200);
    } catch {
      names = [];
    }
    const parent = path.dirname(real);
    ctx.body = {
      path: real,
      parent: parent === real ? null : parent,
      entries: names.map((name) => ({ name, path: path.join(real, name) })),
    };
  }
}
