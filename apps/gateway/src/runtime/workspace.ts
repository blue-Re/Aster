import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.next',
  '.turbo',
  '.cache',
  '.DS_Store',
]);

export class WorkspacePathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkspacePathError';
  }
}

/** 把用户/模型给的相对路径解析到工作区内，并判断是否越界（考虑符号链接） */
export function resolveWorkspacePath(
  root: string,
  inputPath?: string | null,
): { abs: string; rel: string; inside: boolean } {
  const realRoot = realpathSync(root);
  const raw = String(inputPath ?? '').trim() || '.';
  const abs = path.resolve(realRoot, raw);
  const rel = path.relative(realRoot, abs);
  let inside = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  if (inside && existsSync(abs)) {
    try {
      const real = realpathSync(abs);
      const realRel = path.relative(realRoot, real);
      inside = realRel === '' || (!realRel.startsWith('..') && !path.isAbsolute(realRel));
    } catch {
      inside = false;
    }
  } else if (inside) {
    // 新文件：最近的已存在祖先目录也不能通过符号链接跑出工作区
    let parent = path.dirname(abs);
    while (!existsSync(parent) && parent !== path.dirname(parent)) parent = path.dirname(parent);
    try {
      const realParent = realpathSync(parent);
      const parentRel = path.relative(realRoot, realParent);
      inside = parentRel === '' || (!parentRel.startsWith('..') && !path.isAbsolute(parentRel));
    } catch {
      inside = false;
    }
  }
  return { abs, rel: rel || '.', inside };
}

export function assertInsideWorkspace(root: string, inputPath?: string | null): { abs: string; rel: string } {
  const resolved = resolveWorkspacePath(root, inputPath);
  if (!resolved.inside) {
    throw new WorkspacePathError(`路径超出工作区：${inputPath ?? ''}`);
  }
  return { abs: resolved.abs, rel: resolved.rel };
}

export type WalkedEntry = { rel: string; abs: string; type: 'file' | 'dir'; size?: number };

/** 遍历工作区（不跟随符号链接，跳过常见的依赖/构建目录） */
export function walkWorkspace(
  root: string,
  options: { maxEntries?: number; maxDepth?: number } = {},
): WalkedEntry[] {
  const maxEntries = options.maxEntries ?? 4000;
  const maxDepth = options.maxDepth ?? 10;
  const out: WalkedEntry[] = [];

  const visit = (dir: string, depth: number): void => {
    if (depth > maxDepth || out.length >= maxEntries) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const entry of entries) {
      if (out.length >= maxEntries) return;
      if (entry.name === '.DS_Store') continue;
      const abs = path.join(dir, entry.name);
      const rel = path.relative(root, abs);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        out.push({ rel, abs, type: 'dir' });
        visit(abs, depth + 1);
      } else if (entry.isFile()) {
        let size: number | undefined;
        try {
          size = statSync(abs).size;
        } catch {
          size = undefined;
        }
        out.push({ rel, abs, type: 'file', size });
      }
    }
  };

  visit(root, 0);
  return out;
}

/** 极简 glob：支持 * / ** / ?；模式相对于工作区根目录 */
export function globToRegExp(pattern: string): RegExp {
  let out = '';
  const normalized = pattern.replace(/\\/g, '/').replace(/^\.\//, '');
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${out}$`);
}

export function matchGlob(pattern: string, relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/');
  return globToRegExp(pattern).test(normalized);
}

/** 读取文本文件（保护大小），返回内容 */
export function readFileText(abs: string, maxBytes = 1_000_000): string {
  const stats = statSync(abs);
  if (!stats.isFile()) throw new Error('不是文件');
  if (stats.size > maxBytes) {
    throw new Error(`文件过大（${stats.size} 字节，上限 ${maxBytes}）`);
  }
  return readFileSync(abs, 'utf8');
}

export function looksBinary(content: string): boolean {
  return content.includes('\u0000');
}

/* ------------------------------- diff -------------------------------- */

export type DiffResult = { diff: string; added: number; removed: number };

type DiffOp = { type: 'equal' | 'add' | 'del'; line: string };

function splitLines(text: string): string[] {
  if (!text) return [];
  return text.replace(/\r\n/g, '\n').split('\n');
}

/** 简单的 LCS 行 diff（大文件自动降级为整体替换） */
export function computeLineDiff(before: string, after: string, maxLines = 400): DiffResult {
  const a = splitLines(before);
  const b = splitLines(after);
  let ops: DiffOp[] = [];
  let added = 0;
  let removed = 0;

  if (a.length * b.length > 250_000) {
    ops = [
      ...a.map((line) => ({ type: 'del' as const, line })),
      ...b.map((line) => ({ type: 'add' as const, line })),
    ];
  } else {
    const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
    for (let i = a.length - 1; i >= 0; i -= 1) {
      for (let j = b.length - 1; j >= 0; j -= 1) {
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) {
        ops.push({ type: 'equal', line: a[i] });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ type: 'del', line: a[i] });
        i += 1;
      } else {
        ops.push({ type: 'add', line: b[j] });
        j += 1;
      }
    }
    while (i < a.length) ops.push({ type: 'del', line: a[i++] });
    while (j < b.length) ops.push({ type: 'add', line: b[j++] });
  }

  for (const op of ops) {
    if (op.type === 'add') added += 1;
    if (op.type === 'del') removed += 1;
  }

  const shown = ops.length > maxLines ? ops.slice(0, maxLines) : ops;
  const body = shown
    .map((op) => `${op.type === 'add' ? '+' : op.type === 'del' ? '-' : ' '}${op.line}`)
    .join('\n');
  const truncated = ops.length > maxLines ? `\n…（diff 过长，已截断 ${ops.length - maxLines} 行）` : '';
  const diff = `@@ -1,${a.length} +1,${b.length} @@\n${body}${truncated}`;
  return { diff, added, removed };
}

/* --------------------------- unified patch 应用 --------------------------- */

export type PatchFile = { path: string; before: string; after: string; created: boolean; deleted: boolean };

type Hunk = { oldStart: number; oldLines: string[]; newLines: string[] };

function parseUnifiedPatch(patch: string): Array<{ path: string; created: boolean; deleted: boolean; hunks: Hunk[] }> {
  const lines = patch.replace(/\r\n/g, '\n').split('\n');
  const files: Array<{ path: string; created: boolean; deleted: boolean; hunks: Hunk[] }> = [];
  let current: { path: string; created: boolean; deleted: boolean; hunks: Hunk[] } | null = null;
  let hunk: Hunk | null = null;

  const flushHunk = () => {
    if (hunk && current) current.hunks.push(hunk);
    hunk = null;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.startsWith('--- ')) {
      const next = lines[i + 1] ?? '';
      if (!next.startsWith('+++ ')) continue;
      flushHunk();
      const oldName = line.slice(4).trim().split('\t')[0];
      const newName = next.slice(4).trim().split('\t')[0];
      const created = oldName === '/dev/null';
      const deleted = newName === '/dev/null';
      const rawName = deleted ? oldName : newName;
      const clean = rawName.replace(/^[ab]\//, '');
      current = { path: clean, created, deleted, hunks: [] };
      files.push(current);
      i += 1; // skip +++ line
      continue;
    }
    if (line.startsWith('@@ ')) {
      flushHunk();
      const match = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      if (!match) throw new Error(`无法解析 hunk 头：${line}`);
      hunk = { oldStart: Number(match[1]), oldLines: [], newLines: [] };
      continue;
    }
    if (!hunk) continue;
    if (line.startsWith('\\')) continue; // \ No newline at end of file
    if (line.startsWith('+')) {
      hunk.newLines.push(line.slice(1));
    } else if (line.startsWith('-')) {
      hunk.oldLines.push(line.slice(1));
    } else if (line.startsWith(' ')) {
      hunk.oldLines.push(line.slice(1));
      hunk.newLines.push(line.slice(1));
    } else if (line === '') {
      // 空行按上下文行处理
      hunk.oldLines.push('');
      hunk.newLines.push('');
    } else {
      flushHunk();
    }
  }
  flushHunk();
  return files;
}

/** 应用标准 unified diff（支持多文件、创建、删除） */
export function applyUnifiedPatch(patch: string, readCurrent: (relPath: string) => string | null): PatchFile[] {
  const parsed = parseUnifiedPatch(patch);
  if (parsed.length === 0) throw new Error('补丁里没有可应用的文件变更（需要标准 unified diff 头 --- / +++）');
  const out: PatchFile[] = [];
  for (const file of parsed) {
    const original = readCurrent(file.path);
    if (original === null && !file.created) {
      throw new Error(`补丁目标不存在：${file.path}`);
    }
    const before = original ?? '';
    const lines = splitLines(before);
    let offset = 0;
    for (const hunk of file.hunks) {
      const start = Math.max(0, hunk.oldStart - 1 + offset);
      const currentSlice = lines.slice(start, start + hunk.oldLines.length);
      const matches =
        currentSlice.length === hunk.oldLines.length &&
        currentSlice.every((line, index) => line === hunk.oldLines[index]);
      if (!matches) {
        throw new Error(`补丁上下文与文件不匹配：${file.path}（hunk @@ -${hunk.oldStart}）`);
      }
      lines.splice(start, hunk.oldLines.length, ...hunk.newLines);
      offset += hunk.newLines.length - hunk.oldLines.length;
    }
    const after = file.deleted ? null : lines.join('\n');
    out.push({
      path: file.path,
      before: file.created ? '' : before,
      after: after ?? '',
      created: file.created,
      deleted: file.deleted,
    });
  }
  return out;
}

/* ------------------------------- git ---------------------------------- */

export type GitInfo = {
  isRepo: boolean;
  branch?: string;
  changedFiles?: string[];
  error?: string;
};

export async function getGitInfo(root: string): Promise<GitInfo> {
  try {
    const branch = await execFileAsync('git', ['-C', root, 'rev-parse', '--abbrev-ref', 'HEAD'], {
      timeout: 3000,
    });
    const status = await execFileAsync('git', ['-C', root, 'status', '--porcelain=v1'], { timeout: 3000 });
    const changedFiles = status.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => line.slice(2).trim())
      .slice(0, 200);
    return { isRepo: true, branch: branch.stdout.trim(), changedFiles };
  } catch (error: any) {
    return { isRepo: false, error: error?.message ?? '不是 git 仓库' };
  }
}
