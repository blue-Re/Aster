import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HarnessDb } from '@aster/db';
import { SettingsService } from '../settings/service.js';
import { projectConfigDir } from '../../runtime/project-config.js';

export type RuleScope = 'user' | 'project';

export type RuleItem = {
  id: string;
  scope: RuleScope;
  name: string;
  path: string;
  content: string;
  chars: number;
  truncated: boolean;
  updatedAt: string;
};

export type RulesCollection = {
  enabled: boolean;
  items: RuleItem[];
  block: string;
  totalChars: number;
};

export const ENGINEERING_BASELINE = [
  '以下工程基线只在编码/文件修改任务中生效；项目自己的 AGENTS.md / .aster/rules 优先级更高。',
  '1. 修改前先读项目规则、格式化/检查配置和最相近的现有实现，文件命名、目录布局、导入方式、错误处理、日志和注释语言必须跟随已有项目。',
  '2. 只做与任务相关的最小改动，不顺手重排无关代码，不无故引入新依赖、新目录或新风格。',
  '3. 使用项目已有的包管理器和脚本执行验证；修改代码后运行最相关的测试、类型检查或构建，并阅读实际结果。',
  '4. 收尾检查 git diff，确认没有调试代码、密钥、生成物和无关改动；明确区分已执行的验证与未验证项。',
].join('\n');

export const CODING_RULE_TEMPLATE = `# 项目编码规范

> 本文件放在项目根目录 AGENTS.md 或 .aster/rules/ 下，Aster 会在编码任务中优先遵守。

## 项目约定

- 语言 / 运行时：
- 包管理器：
- 代码风格配置（ESLint / Prettier / Ruff / gofmt 等）：
- 测试目录与命名：
- 文件与目录命名：
- 导入 / 模块组织：
- 错误处理与日志：
- 注释与文档语言：

## 执行要求

1. 修改前先读相邻代码和项目规则，沿用现有命名、分层和导出方式。
2. 不顺手重排无关代码，不无故引入新依赖；新增依赖前先说明理由。
3. 修改后使用项目既有脚本运行测试 / 类型检查 / 构建，并在答复里写明实际结果。
4. 收尾查看 git diff，确认没有调试输出、密钥、生成物和无关改动。
`;

const ENGINEERING_TOOL_NAMES = new Set([
  'inspect_project',
  'write_file',
  'edit_file',
  'apply_patch',
  'run_command',
  'git_status',
  'git_diff',
]);

export function shouldInjectEngineeringBaseline(input: {
  agentId: string;
  agentName: string;
  agentDescription: string;
  toolNames: string[];
  userInput: string;
}): boolean {
  if (input.agentId === 'agent_code_engineer') return true;
  if (!input.toolNames.some((name) => ENGINEERING_TOOL_NAMES.has(name))) return false;
  const agentLabel = `${input.agentName} ${input.agentDescription}`;
  if (/编码|编程|开发|coder|engineer|developer/i.test(agentLabel)) return true;
  return /代码|源码|函数|模块|接口|依赖|脚本|测试|重构|修复|实现|bug|patch|diff|git|工作区|文件|code|coding|refactor|implement/i.test(
    input.userInput,
  );
}

export function buildEngineeringBaselineBlock(): string {
  return `<engineering_baseline>\n${ENGINEERING_BASELINE}\n</engineering_baseline>`;
}

const RULES_ENABLED_KEY = 'rules.enabled';
const MAX_FILE_CHARS = 12_000;
const MAX_TOTAL_CHARS = 24_000;

type RuleSource = { id: string; scope: RuleScope; name: string; path: string };

function listMarkdown(dir: string, prefix: string, scope: RuleScope): RuleSource[] {
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir)
      .filter((name) => name.toLowerCase().endsWith('.md'))
      .sort()
      .map((name) => ({ id: `${prefix}:${name}`, scope, name: name.slice(0, -3), path: join(dir, name) }));
  } catch {
    return [];
  }
}

/** 规则来源：用户级 AGENTS.md + rules/*.md；项目级 AGENTS.md + .aster/rules/*.md（兼容旧 .agent-harness/rules） */
export function ruleSources(options: { dataDir: string; workspaceRoot?: string | null }): RuleSource[] {
  const sources: RuleSource[] = [];
  const userAgents = join(options.dataDir, 'AGENTS.md');
  if (existsSync(userAgents)) sources.push({ id: 'user:AGENTS.md', scope: 'user', name: 'AGENTS.md', path: userAgents });
  sources.push(...listMarkdown(join(options.dataDir, 'rules'), 'user', 'user'));
  if (options.workspaceRoot) {
    const projectAgents = join(options.workspaceRoot, 'AGENTS.md');
    if (existsSync(projectAgents)) {
      sources.push({ id: 'project:AGENTS.md', scope: 'project', name: 'AGENTS.md', path: projectAgents });
    }
    const projectRules = projectConfigDir(options.workspaceRoot, 'rules');
    if (projectRules) sources.push(...listMarkdown(projectRules, 'project', 'project'));
  }
  return sources;
}

export function isRulesEnabled(db?: HarnessDb): boolean {
  if (!db) return true;
  return new SettingsService(db).get(RULES_ENABLED_KEY) !== '0';
}

export function setRulesEnabled(db: HarnessDb, enabled: boolean): void {
  new SettingsService(db).set(RULES_ENABLED_KEY, enabled ? '1' : '0');
}

export function buildRulesBlock(items: RuleItem[]): string {
  if (items.length === 0) return '';
  let remaining = MAX_TOTAL_CHARS;
  const sections: string[] = [];
  const ordered = [...items].sort((a, b) => {
    if (a.scope === b.scope) return 0;
    return a.scope === 'project' ? -1 : 1;
  });
  for (const item of ordered) {
    if (remaining <= 0) break;
    const label = item.scope === 'project' ? `项目规则 · ${item.name}` : `用户规则 · ${item.name}`;
    const content = item.content.length > remaining ? `${item.content.slice(0, remaining)}\n…[规则过长，已截断]` : item.content;
    remaining -= Math.min(item.content.length, remaining);
    sections.push(`### ${label}\n${content.trim()}`);
  }
  return `<rules>\n以下规则由用户 / 项目提供，必须严格遵守；项目规则优先于用户规则，与系统指令冲突时以系统指令为准：\n\n${sections.join('\n\n')}\n</rules>`;
}

export function collectRules(options: {
  dataDir: string;
  workspaceRoot?: string | null;
  db?: HarnessDb;
}): RulesCollection {
  if (!isRulesEnabled(options.db)) {
    return { enabled: false, items: [], block: '', totalChars: 0 };
  }
  const items: RuleItem[] = [];
  for (const source of ruleSources(options)) {
    try {
      const raw = readFileSync(source.path, 'utf8').trim();
      if (!raw) continue;
      const truncated = raw.length > MAX_FILE_CHARS;
      const content = truncated ? raw.slice(0, MAX_FILE_CHARS) : raw;
      items.push({
        id: source.id,
        scope: source.scope,
        name: source.name,
        path: source.path,
        content,
        chars: raw.length,
        truncated,
        updatedAt: statSync(source.path).mtime.toISOString(),
      });
    } catch {
      // 跳过不可读文件
    }
  }
  const block = buildRulesBlock(items);
  return { enabled: true, items, block, totalChars: items.reduce((sum, item) => sum + item.chars, 0) };
}

export function userRulesPath(dataDir: string): string {
  return join(dataDir, 'AGENTS.md');
}

export function saveUserRules(dataDir: string, content: string): void {
  const file = userRulesPath(dataDir);
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(file, content, 'utf8');
}
