import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { parseFrontmatter } from '../skills/frontmatter.js';
import { projectConfigDir } from '../../runtime/project-config.js';

export type CommandScope = 'user' | 'project';

export type CommandInfo = {
  name: string;
  description: string;
  argumentHint: string;
  scope: CommandScope;
  path: string;
  template: string;
};

const COMMAND_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const MAX_COMMAND_FILE_CHARS = 50_000;

function commandRoots(dataDir: string, workspaceRoot?: string | null): Array<{ scope: CommandScope; dir: string }> {
  const roots: Array<{ scope: CommandScope; dir: string }> = [
    { scope: 'user', dir: join(dataDir, 'commands') },
  ];
  if (workspaceRoot) {
    const projectCommands = projectConfigDir(workspaceRoot, 'commands');
    if (projectCommands) roots.push({ scope: 'project', dir: projectCommands });
  }
  return roots;
}

/** 读取目录下的 *.md 自定义命令（文件名即命令名） */
export function listCommands(options: { dataDir: string; workspaceRoot?: string | null }): CommandInfo[] {
  const byName = new Map<string, CommandInfo>();
  for (const root of commandRoots(options.dataDir, options.workspaceRoot)) {
    if (!existsSync(root.dir)) continue;
    let files: string[];
    try {
      files = readdirSync(root.dir).filter((name) => name.toLowerCase().endsWith('.md')).sort();
    } catch {
      continue;
    }
    for (const file of files) {
      const name = file.slice(0, -3);
      if (!COMMAND_NAME.test(name)) continue;
      try {
        const raw = readFileSync(join(root.dir, file), 'utf8').slice(0, MAX_COMMAND_FILE_CHARS);
        const { meta, body } = parseFrontmatter(raw);
        if (!body.trim()) continue;
        // 项目级命令覆盖同名用户级命令
        byName.set(name, {
          name,
          description: (meta.description ?? '').slice(0, 300),
          argumentHint: (meta['argument-hint'] ?? meta.argument_hint ?? '').slice(0, 200),
          scope: root.scope,
          path: join(root.dir, file),
          template: body,
        });
      } catch {
        // 单个命令读取失败不影响其它命令
      }
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** 解析命令参数：支持用引号包裹含空格的参数 */
export function splitCommandArgs(raw: string): string[] {
  const args: string[] = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(raw)) !== null) {
    args.push(match[1] ?? match[2] ?? match[3] ?? '');
  }
  return args;
}

/**
 * 展开自定义命令模板：
 * - `$ARGUMENTS` → 原始参数串
 * - `$1` … `$9` → 第 N 个位置参数（支持引号）
 */
export function expandCommandTemplate(template: string, rawArguments: string): string {
  const raw = rawArguments.trim();
  const args = splitCommandArgs(raw);
  return template
    .replace(/\$ARGUMENTS\b/g, raw)
    .replace(/\$([1-9])\b/g, (_all, digit: string) => args[Number(digit) - 1] ?? '');
}

function serializeCommand(input: {
  description?: string;
  argumentHint?: string;
  template: string;
}): string {
  const lines = ['---'];
  if (input.description?.trim()) lines.push(`description: ${input.description.trim().replace(/\r?\n/g, ' ')}`);
  if (input.argumentHint?.trim()) lines.push(`argument-hint: ${input.argumentHint.trim().replace(/\r?\n/g, ' ')}`);
  lines.push('---', '', input.template.trim(), '');
  return lines.join('\n');
}

/** 保存（新建或覆盖）用户级自定义命令到 <dataDir>/commands/<name>.md */
export function saveUserCommand(
  dataDir: string,
  input: { name: string; description?: string; argumentHint?: string; template: string },
): CommandInfo {
  if (!COMMAND_NAME.test(input.name)) throw new Error('命令名只能包含字母、数字、点、下划线和短横线');
  const dir = join(dataDir, 'commands');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${input.name}.md`);
  writeFileSync(file, serializeCommand(input), 'utf8');
  const saved = listCommands({ dataDir }).find((item) => item.name === input.name && item.scope === 'user');
  if (!saved) throw new Error('命令写入失败');
  return saved;
}

export function deleteUserCommand(dataDir: string, name: string): boolean {
  if (!COMMAND_NAME.test(name)) return false;
  const root = resolve(dataDir, 'commands');
  const target = resolve(root, `${name}.md`);
  if (!target.startsWith(root + sep)) return false;
  if (!existsSync(target)) return false;
  rmSync(target, { force: true });
  return true;
}

export function userCommandsDir(dataDir: string): string {
  return join(dataDir, 'commands');
}
