import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  assertInsideWorkspace,
  getGitInfo,
  readFileText,
  walkWorkspace,
} from '../workspace.js';
import type { BuiltinTool } from './types.js';

const execFileAsync = promisify(execFile);
const SKIP_TOP_LEVEL = new Set(['.git', 'node_modules', 'dist', 'build', 'coverage', '.next', '.turbo', '.cache']);

const MANIFEST_NAMES = new Set([
  'package.json',
  'pnpm-workspace.yaml',
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'bun.lockb',
  'tsconfig.json',
  'pyproject.toml',
  'requirements.txt',
  'poetry.lock',
  'uv.lock',
  'Cargo.toml',
  'Cargo.lock',
  'go.mod',
  'go.sum',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'Gemfile',
  'composer.json',
  'Makefile',
  'CMakeLists.txt',
  'Dockerfile',
  'docker-compose.yml',
  'compose.yaml',
]);

const STACK_DEPENDENCIES: Array<[string, string]> = [
  ['typescript', 'TypeScript'],
  ['react', 'React'],
  ['next', 'Next.js'],
  ['vue', 'Vue'],
  ['nuxt', 'Nuxt'],
  ['svelte', 'Svelte'],
  ['vite', 'Vite'],
  ['electron', 'Electron'],
  ['koa', 'Koa'],
  ['express', 'Express'],
  ['fastify', 'Fastify'],
  ['@nestjs/core', 'NestJS'],
  ['prisma', 'Prisma'],
  ['@prisma/client', 'Prisma'],
  ['tailwindcss', 'Tailwind CSS'],
  ['jest', 'Jest'],
  ['vitest', 'Vitest'],
  ['mocha', 'Mocha'],
  ['@playwright/test', 'Playwright'],
  ['playwright', 'Playwright'],
  ['eslint', 'ESLint'],
];

function requireRoot(context: { workspaceRoot?: string | null }): string {
  if (!context.workspaceRoot) throw new Error('当前对话还没有选择工作区，请先在顶部选择工作区');
  return context.workspaceRoot;
}

async function runGit(root: string, args: string[], timeout = 10_000): Promise<{ stdout: string; stderr: string }> {
  try {
    const result = await execFileAsync('git', ['-C', root, ...args], {
      timeout,
      maxBuffer: 4 * 1024 * 1024,
    });
    return { stdout: String(result.stdout ?? ''), stderr: String(result.stderr ?? '') };
  } catch (error: any) {
    const stderr = String(error?.stderr ?? error?.message ?? '').trim();
    if (/not a git repository/i.test(stderr)) throw new Error('当前工作区不是 Git 仓库');
    throw new Error(`Git 命令失败：${stderr.slice(0, 600) || '未知错误'}`);
  }
}

function parseAheadBehind(value: string): { ahead: number; behind: number } {
  const ahead = Number(value.match(/ahead\s+(\d+)/i)?.[1] ?? 0);
  const behind = Number(value.match(/behind\s+(\d+)/i)?.[1] ?? 0);
  return { ahead, behind };
}

function parsePorcelainStatus(stdout: string) {
  const lines = stdout.split(/\r?\n/).filter(Boolean);
  const header = lines.find((line) => line.startsWith('## ')) ?? '';
  let branch = '';
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  if (header) {
    const text = header.slice(3).trim();
    const noCommits = text.match(/^(?:No commits yet on|Initial commit on)\s+(.+)$/i);
    if (noCommits) {
      branch = noCommits[1].trim();
    } else {
      const tracking = text.match(/^(.*?)(?:\.\.\.(\S+))?(?:\s+\[([^\]]+)\])?$/);
      branch = (tracking?.[1] ?? text).trim();
      upstream = tracking?.[2] ?? null;
      if (tracking?.[3]) {
        const counts = parseAheadBehind(tracking[3]);
        ahead = counts.ahead;
        behind = counts.behind;
      }
    }
  }

  const staged: Array<{ status: string; path: string }> = [];
  const unstaged: Array<{ status: string; path: string }> = [];
  const untracked: string[] = [];
  const conflicted: Array<{ status: string; path: string }> = [];
  for (const line of lines) {
    if (line.startsWith('## ') || line.length < 3) continue;
    const code = line.slice(0, 2);
    const rawPath = line.slice(3).trim();
    const filePath = rawPath.includes(' -> ') ? rawPath.split(' -> ').pop()!.trim() : rawPath;
    if (code === '??') {
      untracked.push(filePath);
    } else if (code.includes('U') || code === 'AA' || code === 'DD') {
      conflicted.push({ status: code, path: filePath });
    } else {
      if (code[0] && code[0] !== ' ') staged.push({ status: code[0], path: filePath });
      if (code[1] && code[1] !== ' ') unstaged.push({ status: code[1], path: filePath });
    }
  }

  return {
    isRepo: true,
    branch: branch || null,
    upstream,
    ahead,
    behind,
    clean: staged.length + unstaged.length + untracked.length + conflicted.length === 0,
    staged: staged.slice(0, 200),
    unstaged: unstaged.slice(0, 200),
    untracked: untracked.slice(0, 200),
    conflicted: conflicted.slice(0, 200),
    totalChanges: staged.length + unstaged.length + untracked.length + conflicted.length,
  };
}

function summariseManifest(relPath: string, absPath: string): Record<string, unknown> | null {
  if (!relPath.endsWith('package.json') || !existsSync(absPath)) return null;
  try {
    const parsed = JSON.parse(readFileText(absPath, 300_000)) as Record<string, any>;
    const deps = {
      ...(parsed.dependencies && typeof parsed.dependencies === 'object' ? parsed.dependencies : {}),
      ...(parsed.devDependencies && typeof parsed.devDependencies === 'object' ? parsed.devDependencies : {}),
    };
    return {
      path: relPath,
      name: typeof parsed.name === 'string' ? parsed.name : null,
      version: typeof parsed.version === 'string' ? parsed.version : null,
      packageManager: typeof parsed.packageManager === 'string' ? parsed.packageManager : null,
      scripts:
        parsed.scripts && typeof parsed.scripts === 'object'
          ? Object.fromEntries(
              Object.entries(parsed.scripts)
                .filter(([, value]) => typeof value === 'string')
                .slice(0, 40),
            )
          : {},
      dependencies: Object.keys(deps).slice(0, 120),
      workspaces: Array.isArray(parsed.workspaces)
        ? parsed.workspaces.filter((item: unknown) => typeof item === 'string').slice(0, 30)
        : parsed.workspaces && typeof parsed.workspaces === 'object' && Array.isArray(parsed.workspaces.packages)
          ? parsed.workspaces.packages.filter((item: unknown) => typeof item === 'string').slice(0, 30)
          : [],
    };
  } catch {
    return { path: relPath, error: '无法解析 package.json' };
  }
}

function inferStack(manifestPaths: string[], dependencyNames: string[]): string[] {
  const out = new Set<string>();
  const deps = new Set(dependencyNames.map((item) => item.toLowerCase()));
  for (const [dependency, label] of STACK_DEPENDENCIES) {
    if (deps.has(dependency.toLowerCase())) out.add(label);
  }
  const has = (name: string) => manifestPaths.some((item) => path.basename(item) === name);
  if (has('tsconfig.json')) out.add('TypeScript');
  if (has('pyproject.toml') || has('requirements.txt')) out.add('Python');
  if (has('Cargo.toml')) out.add('Rust');
  if (has('go.mod')) out.add('Go');
  if (has('pom.xml')) out.add('Maven');
  if (has('build.gradle') || has('build.gradle.kts')) out.add('Gradle');
  if (has('Gemfile')) out.add('Ruby');
  if (has('composer.json')) out.add('PHP');
  if (has('Dockerfile') || has('docker-compose.yml') || has('compose.yaml')) out.add('Docker');
  return [...out];
}

const inspectProjectTool: BuiltinTool = {
  name: 'inspect_project',
  description:
    '检查当前工作区的项目概况：语言分布、依赖清单、package.json 脚本、技术栈、顶层目录与 Git 分支 / 变更。编码任务开始时优先调用，再决定读哪些文件、运行什么检查。',
  inputSchema: { type: 'object', properties: {} },
  timeoutMs: 15_000,
  kind: 'read',
  requiresWorkspace: true,
  async execute(_args, context) {
    const root = requireRoot(context);
    const entries = walkWorkspace(root, { maxEntries: 4000 });
    const files = entries.filter((entry) => entry.type === 'file');
    const languageCounts = new Map<string, number>();
    for (const file of files) {
      const ext = path.extname(file.rel).toLowerCase();
      if (!ext) continue;
      languageCounts.set(ext, (languageCounts.get(ext) ?? 0) + 1);
    }
    const languages = [...languageCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 12)
      .map(([extension, count]) => ({ extension, files: count }));

    const manifestEntries = entries
      .filter((entry) => entry.type === 'file' && MANIFEST_NAMES.has(path.basename(entry.rel)))
      .slice(0, 30);
    const manifests = manifestEntries.map((entry) => ({ path: entry.rel, name: path.basename(entry.rel) }));

    const packageEntries = entries
      .filter((entry) => entry.type === 'file' && path.basename(entry.rel) === 'package.json')
      .slice(0, 10);
    const packages = packageEntries
      .map((entry) => summariseManifest(entry.rel, entry.abs))
      .filter((item): item is Record<string, unknown> => item !== null);
    const dependencyNames = packages.flatMap((pkg) =>
      Array.isArray(pkg.dependencies) ? (pkg.dependencies as unknown[]).map(String) : [],
    );

    let topLevel: Array<{ name: string; type: 'file' | 'dir' }> = [];
    try {
      topLevel = readdirSync(root, { withFileTypes: true })
        .filter((entry) => !SKIP_TOP_LEVEL.has(entry.name) && entry.name !== '.DS_Store')
        .slice(0, 80)
        .map((entry) => ({ name: entry.name, type: entry.isDirectory() ? 'dir' : 'file' }));
    } catch {
      topLevel = [];
    }

    const rootPackage = packages.find((pkg) => pkg.path === 'package.json');
    const scripts =
      rootPackage && rootPackage.scripts && typeof rootPackage.scripts === 'object'
        ? rootPackage.scripts
        : {};

    return {
      root: path.basename(root),
      summary: {
        files: files.length,
        directories: entries.filter((entry) => entry.type === 'dir').length,
        truncated: entries.length >= 4000,
        languages,
      },
      topLevel,
      manifests,
      packages,
      scripts,
      stack: inferStack(manifests.map((item) => item.path), dependencyNames),
      git: await getGitInfo(root),
    };
  },
};

const gitStatusTool: BuiltinTool = {
  name: 'git_status',
  description: '读取当前工作区的 Git 分支、上游、领先 / 落后提交数，以及暂存、未暂存、未跟踪和冲突文件。只读，不修改仓库。',
  inputSchema: { type: 'object', properties: {} },
  timeoutMs: 10_000,
  kind: 'read',
  requiresWorkspace: true,
  async execute(_args, context) {
    const root = requireRoot(context);
    const result = await runGit(root, ['status', '--porcelain=v1', '-b']);
    return parsePorcelainStatus(result.stdout);
  },
};

const gitDiffTool: BuiltinTool = {
  name: 'git_diff',
  description:
    '查看当前工作区的 unified diff 与变更统计；可选 staged 查看暂存区，或用 path 限定到工作区内某个文件 / 目录。只读，不修改仓库。',
  inputSchema: {
    type: 'object',
    properties: {
      staged: { type: 'boolean', description: '是否查看已暂存改动（git diff --cached），默认 false' },
      path: { type: 'string', description: '可选，相对于工作区的文件或目录' },
    },
  },
  timeoutMs: 15_000,
  kind: 'read',
  requiresWorkspace: true,
  async execute(args, context) {
    const root = requireRoot(context);
    const staged = Boolean(args.staged);
    const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
    const resolved = rawPath ? assertInsideWorkspace(root, rawPath) : null;
    const pathArgs = resolved && resolved.rel !== '.' ? ['--', resolved.rel] : [];
    const baseArgs = staged ? ['diff', '--no-color', '--cached'] : ['diff', '--no-color'];
    const stat = await runGit(root, [...baseArgs, '--stat', ...pathArgs]);
    const full = await runGit(root, [...baseArgs, '--unified=3', ...pathArgs]);
    const maxChars = 12_000;
    const truncated = full.stdout.length > maxChars;
    const diff = truncated
      ? `${full.stdout.slice(0, maxChars)}\n…（diff 过长，已截断 ${full.stdout.length - maxChars} 字符）`
      : full.stdout;
    return {
      staged,
      path: resolved?.rel ?? null,
      stat: stat.stdout.trim(),
      diff: diff.trimEnd(),
      truncated,
      ...(diff.trim()
        ? {}
        : { note: '没有匹配的 Git diff；未跟踪文件不会出现在 git diff 中，请用 git_status 查看。' }),
    };
  },
};

export const codingTools: BuiltinTool[] = [inspectProjectTool, gitStatusTool, gitDiffTool];
