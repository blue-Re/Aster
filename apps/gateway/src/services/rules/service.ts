import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HarnessDb } from '@agent-harness/db';
import { SettingsService } from '../settings/service.js';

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

/** 规则来源：用户级 AGENTS.md + rules/*.md；项目级 AGENTS.md + .agent-harness/rules/*.md */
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
    sources.push(
      ...listMarkdown(join(options.workspaceRoot, '.agent-harness', 'rules'), 'project', 'project'),
    );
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
  for (const item of items) {
    if (remaining <= 0) break;
    const label = item.scope === 'project' ? `项目规则 · ${item.name}` : `用户规则 · ${item.name}`;
    const content = item.content.length > remaining ? `${item.content.slice(0, remaining)}\n…[规则过长，已截断]` : item.content;
    remaining -= Math.min(item.content.length, remaining);
    sections.push(`### ${label}\n${content.trim()}`);
  }
  return `<rules>\n以下规则由用户 / 项目提供，必须严格遵守（与系统指令冲突时以系统指令为准）：\n\n${sections.join('\n\n')}\n</rules>`;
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
