import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  WorkspacePathError,
  applyUnifiedPatch,
  assertInsideWorkspace,
  computeLineDiff,
  looksBinary,
  matchGlob,
  readFileText,
  resolveWorkspacePath,
  walkWorkspace,
} from '../workspace.js';
import type { BuiltinTool, FileChange, JsonSchema, ToolExecutionContext } from './types.js';

function requireRoot(context: ToolExecutionContext): string {
  if (!context.workspaceRoot) throw new Error('当前对话还没有选择工作区，请先在顶部选择工作区');
  return context.workspaceRoot;
}

function requireInside(root: string, input: string): { abs: string; rel: string } {
  const resolved = assertInsideWorkspace(root, input);
  return resolved;
}

function makeChange(root: string, rel: string, abs: string, before: string | null, after: string | null): FileChange {
  const { diff, added, removed } = computeLineDiff(before ?? '', after ?? '');
  return {
    path: rel,
    absPath: abs,
    changeType: before === null ? 'create' : after === null ? 'delete' : 'modify',
    before,
    after,
    diff,
    added,
    removed,
  };
}

function dirEntries(root: string, targetRel: string, depth: number): Array<{ path: string; type: 'file' | 'dir'; size?: number }> {
  const resolved = requireInside(root, targetRel || '.');
  const out: Array<{ path: string; type: 'file' | 'dir'; size?: number }> = [];
  const SKIP = new Set(['.git', 'node_modules', 'dist', 'build', 'coverage', '.next', '.turbo', '.cache']);

  const visit = (absDir: string, level: number): void => {
    if (out.length >= 400) return;
    let entries;
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : a.isDirectory() ? -1 : 1));
    for (const entry of entries) {
      if (out.length >= 400) return;
      if (entry.name === '.DS_Store') continue;
      if (entry.isSymbolicLink()) continue;
      const abs = path.join(absDir, entry.name);
      const rel = path.relative(root, abs);
      if (entry.isDirectory()) {
        if (SKIP.has(entry.name)) continue;
        out.push({ path: rel, type: 'dir' });
        if (level < depth) visit(abs, level + 1);
      } else if (entry.isFile()) {
        out.push({ path: rel, type: 'file', size: statSync(abs).size });
      }
    }
  };
  visit(resolved.abs, 1);
  return out;
}

const listDirTool: BuiltinTool = {
  name: 'list_dir',
  description: '列出工作区中某个目录的内容（相对路径）。用于了解项目结构。',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '目录相对路径，省略表示工作区根目录' },
      depth: { type: 'number', description: '递归深度 1-3，默认 1' },
    },
  },
  timeoutMs: 10_000,
  kind: 'read',
  requiresWorkspace: true,
  execute(args, context) {
    const root = requireRoot(context);
    const depth = Math.max(1, Math.min(3, Number(args.depth) || 1));
    const entries = dirEntries(root, String(args.path ?? '.'), depth);
    return { path: String(args.path ?? '.'), entries };
  },
};

const globTool: BuiltinTool = {
  name: 'glob',
  description: '按 glob 模式查找工作区里的文件路径（支持 *、**、?），例如 "src/**/*.ts"。',
  inputSchema: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'glob 模式，相对于工作区根目录 / path' },
      path: { type: 'string', description: '起始目录相对路径（可选）' },
    },
    required: ['pattern'],
  },
  timeoutMs: 15_000,
  kind: 'read',
  requiresWorkspace: true,
  execute(args, context) {
    const root = requireRoot(context);
    const base = String(args.path ?? '').trim();
    const pattern = String(args.pattern ?? '').trim();
    if (!pattern) throw new Error('pattern 不能为空');
    const resolvedBase = base ? requireInside(root, base) : null;
    const entries = walkWorkspace(root, { maxEntries: 4000 });
    const prefix = resolvedBase ? `${resolvedBase.rel}/` : '';
    const matches: string[] = [];
    for (const entry of entries) {
      if (entry.type !== 'file') continue;
      if (prefix && !entry.rel.startsWith(prefix)) continue;
      const candidate = prefix ? entry.rel.slice(prefix.length) : entry.rel;
      if (matchGlob(pattern, candidate) || matchGlob(pattern, entry.rel)) {
        matches.push(entry.rel);
        if (matches.length >= 200) break;
      }
    }
    return { matches, truncated: matches.length >= 200 };
  },
};

const grepTool: BuiltinTool = {
  name: 'grep',
  description: '在工作区文本文件中按正则搜索，返回匹配文件、行号与内容。',
  inputSchema: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: '正则表达式（不区分大小写）' },
      path: { type: 'string', description: '搜索目录（相对于工作区，可选）' },
      include: { type: 'string', description: '文件名 glob 过滤，例如 "*.ts"' },
    },
    required: ['pattern'],
  },
  timeoutMs: 20_000,
  kind: 'read',
  requiresWorkspace: true,
  execute(args, context) {
    const root = requireRoot(context);
    const patternText = String(args.pattern ?? '');
    if (!patternText) throw new Error('pattern 不能为空');
    let regex: RegExp;
    try {
      regex = new RegExp(patternText, 'i');
    } catch {
      regex = new RegExp(patternText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    }
    const base = String(args.path ?? '').trim();
    const include = String(args.include ?? '').trim();
    const entries = walkWorkspace(root, { maxEntries: 4000 });
    const matches: Array<{ path: string; line: number; text: string }> = [];
    for (const entry of entries) {
      if (entry.type !== 'file') continue;
      if (base && !(entry.rel === base || entry.rel.startsWith(`${base}/`))) continue;
      if (include && !matchGlob(include, path.basename(entry.rel))) continue;
      if (matches.length >= 100) break;
      try {
        if (statSync(entry.abs).size > 500_000) continue;
        const content = readFileSync(entry.abs, 'utf8');
        if (looksBinary(content)) continue;
        const lines = content.split('\n');
        for (let i = 0; i < lines.length; i += 1) {
          if (regex.test(lines[i])) {
            matches.push({ path: entry.rel, line: i + 1, text: lines[i].trim().slice(0, 240) });
            if (matches.length >= 100) break;
          }
        }
      } catch {
        // 无法读取的文件跳过
      }
    }
    return { matches, truncated: matches.length >= 100 };
  },
};

const readFileTool: BuiltinTool = {
  name: 'read_file',
  description: '读取工作区里的文本文件，返回带行号的内容。可用 offset / limit 分段读取大文件。',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '文件相对路径' },
      offset: { type: 'number', description: '起始行（1 开始，可选）' },
      limit: { type: 'number', description: '读取行数（默认 400，最大 2000）' },
    },
    required: ['path'],
  },
  timeoutMs: 10_000,
  kind: 'read',
  requiresWorkspace: true,
  execute(args, context) {
    const root = requireRoot(context);
    const rel = String(args.path ?? '').trim();
    if (!rel) throw new Error('path 不能为空');
    const resolved = requireInside(root, rel);
    if (!existsSync(resolved.abs)) throw new Error(`文件不存在：${resolved.rel}`);
    const text = readFileText(resolved.abs, 1_000_000);
    const lines = text.split('\n');
    const offset = Math.max(1, Math.floor(Number(args.offset) || 1));
    const limit = Math.max(1, Math.min(2000, Math.floor(Number(args.limit) || 400)));
    const slice = lines.slice(offset - 1, offset - 1 + limit);
    const numbered = slice.map((line, index) => `${offset + index}: ${line}`).join('\n');
    return {
      path: resolved.rel,
      startLine: offset,
      endLine: Math.min(lines.length, offset + slice.length - 1),
      totalLines: lines.length,
      content: numbered,
    };
  },
};

function writeChange(root: string, rel: string, abs: string, before: string | null, after: string): FileChange {
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, after, 'utf8');
  return makeChange(root, rel, abs, before, after);
}

const writeFileTool: BuiltinTool = {
  name: 'write_file',
  description: '在工作区里写入（创建或覆盖）一个文本文件。',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '文件相对路径' },
      content: { type: 'string', description: '完整文件内容' },
    },
    required: ['path', 'content'],
  },
  timeoutMs: 10_000,
  kind: 'write',
  requiresWorkspace: true,
  execute(args, context) {
    const root = requireRoot(context);
    const rel = String(args.path ?? '').trim();
    const content = String(args.content ?? '');
    if (!rel) throw new Error('path 不能为空');
    const resolved = requireInside(root, rel);
    const before = existsSync(resolved.abs) ? readFileText(resolved.abs, 5_000_000) : null;
    const change = writeChange(root, resolved.rel, resolved.abs, before, content);
    return {
      path: resolved.rel,
      changeType: change.changeType,
      added: change.added,
      removed: change.removed,
      diff: change.diff.slice(0, 6000),
      fileChanges: [change],
    };
  },
};

const editFileTool: BuiltinTool = {
  name: 'edit_file',
  description: '对工作区里的文本文件做精确字符串替换（old_text → new_text）。old_text 必须出现在文件里。',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '文件相对路径' },
      old_text: { type: 'string', description: '要被替换的原文（必须精确匹配）' },
      new_text: { type: 'string', description: '替换后的文本' },
      replace_all: { type: 'boolean', description: '是否替换全部匹配，默认 false（要求唯一匹配）' },
    },
    required: ['path', 'old_text', 'new_text'],
  },
  timeoutMs: 10_000,
  kind: 'write',
  requiresWorkspace: true,
  execute(args, context) {
    const root = requireRoot(context);
    const rel = String(args.path ?? '').trim();
    const oldText = String(args.old_text ?? '');
    const newText = String(args.new_text ?? '');
    if (!rel) throw new Error('path 不能为空');
    if (!oldText) throw new Error('old_text 不能为空');
    const resolved = requireInside(root, rel);
    if (!existsSync(resolved.abs)) throw new Error(`文件不存在：${resolved.rel}`);
    const before = readFileText(resolved.abs, 5_000_000);
    const first = before.indexOf(oldText);
    if (first === -1) throw new Error('在文件里没有找到 old_text');
    const occurrences = before.split(oldText).length - 1;
    if (occurrences > 1 && !args.replace_all) {
      throw new Error(`old_text 出现了 ${occurrences} 次，请提供更多上下文，或设置 replace_all: true`);
    }
    const after = args.replace_all ? before.split(oldText).join(newText) : before.replace(oldText, newText);
    const change = writeChange(root, resolved.rel, resolved.abs, before, after);
    return {
      path: resolved.rel,
      changeType: 'modify',
      added: change.added,
      removed: change.removed,
      diff: change.diff.slice(0, 6000),
      fileChanges: [change],
    };
  },
};

const applyPatchTool: BuiltinTool = {
  name: 'apply_patch',
  description: '应用标准 unified diff 补丁（--- / +++ / @@ 段），可以一次修改多个文件。',
  inputSchema: {
    type: 'object',
    properties: {
      patch: { type: 'string', description: '标准 unified diff 文本' },
    },
    required: ['patch'],
  },
  timeoutMs: 15_000,
  kind: 'write',
  requiresWorkspace: true,
  execute(args, context) {
    const root = requireRoot(context);
    const patchText = String(args.patch ?? '');
    if (!patchText.trim()) throw new Error('patch 不能为空');
    const parsed = applyUnifiedPatch(patchText, (rel) => {
      const resolved = resolveWorkspacePath(root, rel);
      if (!resolved.inside) throw new WorkspacePathError(`补丁路径超出工作区：${rel}`);
      if (!existsSync(resolved.abs)) return null;
      return readFileText(resolved.abs, 5_000_000);
    });
    const changes: FileChange[] = [];
    for (const file of parsed) {
      const resolved = requireInside(root, file.path);
      if (file.deleted) {
        if (existsSync(resolved.abs)) unlinkSync(resolved.abs);
        const change = makeChange(root, resolved.rel, resolved.abs, file.before, null);
        changes.push(change);
      } else {
        const before = file.created ? null : file.before;
        const change = writeChange(root, resolved.rel, resolved.abs, before, file.after);
        changes.push(change);
      }
    }
    return {
      files: changes.map((change) => ({
        path: change.path,
        changeType: change.changeType,
        added: change.added,
        removed: change.removed,
      })),
      diff: changes.map((change) => `--- ${change.path}\n${change.diff}`).join('\n').slice(0, 8000),
      fileChanges: changes,
    };
  },
};


function imageSize(buffer: Buffer): { width?: number; height?: number } {
  if (buffer.length >= 24 && buffer.readUInt32BE(0) === 0x89504e47) {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  if (buffer.length >= 10 && buffer.toString('ascii', 0, 3) === 'GIF') {
    return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) };
  }
  if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = buffer[offset + 1];
      if (marker >= 0xc0 && marker <= 0xc3) {
        return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
      }
      const length = buffer.readUInt16BE(offset + 2);
      if (length <= 0) break;
      offset += 2 + length;
    }
  }
  return {};
}

const readImageTool: BuiltinTool = {
  name: 'read_image',
  description:
    '读取工作区里的图片（png/jpg/gif/webp），返回格式、尺寸、大小等元信息；当当前模型声明了 vision 能力时，运行时还会把图片作为多模态输入附在下一轮请求里。',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '图片相对路径' },
    },
    required: ['path'],
  },
  timeoutMs: 10_000,
  kind: 'read',
  requiresWorkspace: true,
  execute(args, context) {
    const root = requireRoot(context);
    const rel = String(args.path ?? '').trim();
    if (!rel) throw new Error('path 不能为空');
    const resolved = requireInside(root, rel);
    if (!existsSync(resolved.abs)) throw new Error(`文件不存在：${resolved.rel}`);
    const stats = statSync(resolved.abs);
    if (!stats.isFile()) throw new Error('不是文件');
    if (stats.size > 3_000_000) throw new Error(`图片过大（${stats.size} 字节，上限 3MB）`);
    const ext = path.extname(resolved.rel).toLowerCase();
    const mime =
      ext === '.png'
        ? 'image/png'
        : ext === '.jpg' || ext === '.jpeg'
          ? 'image/jpeg'
          : ext === '.gif'
            ? 'image/gif'
            : ext === '.webp'
              ? 'image/webp'
              : '';
    if (!mime) throw new Error('只支持 png / jpg / jpeg / gif / webp 图片');
    const buffer = readFileSync(resolved.abs);
    const size = imageSize(buffer);
    return {
      path: resolved.rel,
      mime,
      bytes: stats.size,
      width: size.width ?? null,
      height: size.height ?? null,
      dataUrl: `data:${mime};base64,${buffer.toString('base64')}`,
    };
  },
};

export const workspaceTools: BuiltinTool[] = [
  listDirTool,
  globTool,
  grepTool,
  readFileTool,
  writeFileTool,
  editFileTool,
  applyPatchTool,
  readImageTool,
];
