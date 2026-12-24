import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import type { HarnessDb } from '@aster/db';
import { SettingsService } from '../settings/service.js';
import { projectConfigDir } from '../../runtime/project-config.js';
import { parseFrontmatter } from './frontmatter.js';

export type SkillScope = 'user' | 'project';
export type SkillSource = 'aster' | 'claude';

export type SkillInfo = {
  id: string;
  name: string;
  description: string;
  scope: SkillScope;
  source: SkillSource;
  /** 技能所在目录（绝对路径） */
  dir: string;
  /** SKILL.md 绝对路径 */
  path: string;
  /** 去掉 frontmatter 后的正文（完整指令） */
  body: string;
  enabled: boolean;
  chars: number;
  updatedAt: string;
};

export type SkillRoot = {
  scope: SkillScope;
  source: SkillSource;
  dir: string;
  idPrefix: string;
};

const DISABLED_KEY = 'skills.disabled';
const MAX_SKILL_FILE_CHARS = 200_000;

export function skillRoots(dataDir: string, workspaceRoot?: string | null): SkillRoot[] {
  const roots: SkillRoot[] = [{ scope: 'user', source: 'aster', dir: join(dataDir, 'skills'), idPrefix: 'user' }];
  if (workspaceRoot) {
    const projectSkills = projectConfigDir(workspaceRoot, 'skills');
    if (projectSkills) {
      roots.push({
        scope: 'project',
        source: 'aster',
        dir: projectSkills,
        idPrefix: 'project',
      });
    }
    roots.push({
      scope: 'project',
      source: 'claude',
      dir: join(workspaceRoot, '.claude', 'skills'),
      idPrefix: 'project-claude',
    });
  }
  return roots;
}

function readDisabled(db?: HarnessDb): Set<string> {
  if (!db) return new Set();
  const raw = new SettingsService(db).get(DISABLED_KEY);
  if (!raw) return new Set();
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return new Set(parsed.filter((item): item is string => typeof item === 'string'));
  } catch {
    // 损坏数据按空处理
  }
  return new Set();
}

function writeDisabled(db: HarnessDb, disabled: Set<string>): void {
  new SettingsService(db).set(DISABLED_KEY, JSON.stringify([...disabled].sort()));
}

function describeFromBody(body: string): string {
  const firstLine = body
    .split(/\r?\n/)
    .map((line) => line.replace(/^#+\s*/, '').trim())
    .find((line) => line.length > 0);
  return (firstLine ?? '').slice(0, 200);
}

export function listSkills(options: {
  dataDir: string;
  workspaceRoot?: string | null;
  db?: HarnessDb;
}): SkillInfo[] {
  const disabled = readDisabled(options.db);
  const skills: SkillInfo[] = [];
  for (const root of skillRoots(options.dataDir, options.workspaceRoot)) {
    if (!existsSync(root.dir)) continue;
    let entries: Array<{ name: string; isDirectory(): boolean }>;
    try {
      entries = readdirSync(root.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const dir = join(root.dir, entry.name);
      const skillFile = join(dir, 'SKILL.md');
      if (!existsSync(skillFile)) continue;
      try {
        const raw = readFileSync(skillFile, 'utf8');
        const { meta, body } = parseFrontmatter(raw);
        const name = (meta.name || entry.name).trim().slice(0, 80);
        const description = (meta.description || describeFromBody(body)).slice(0, 300);
        const id = `${root.idPrefix}:${entry.name}`;
        skills.push({
          id,
          name,
          description,
          scope: root.scope,
          source: root.source,
          dir,
          path: skillFile,
          body: body.slice(0, MAX_SKILL_FILE_CHARS),
          enabled: !disabled.has(id),
          chars: body.length,
          updatedAt: statSync(skillFile).mtime.toISOString(),
        });
      } catch {
        // 单个技能读取失败不影响其它技能
      }
    }
  }
  return skills;
}

/** 供系统提示词使用的技能目录（只列启用的技能，不包含正文） */
export function buildSkillsBlock(skills: SkillInfo[]): string {
  const enabled = skills.filter((skill) => skill.enabled);
  if (enabled.length === 0) return '';
  const lines = enabled.map((skill) => `- ${skill.name}（id: ${skill.id}）：${skill.description || '（无描述）'}`);
  return [
    '<skills>',
    '以下技能（SKILL.md）已安装。当任务与某个技能的描述匹配时，先调用 load_skill 工具加载该技能的完整说明，再严格按说明执行；不匹配时不要加载。',
    ...lines,
    '</skills>',
  ].join('\n');
}

export function findSkill(skills: SkillInfo[], query: string): SkillInfo | undefined {
  const keyword = query.trim().toLowerCase();
  if (!keyword) return undefined;
  return (
    skills.find((skill) => skill.id.toLowerCase() === keyword) ??
    skills.find((skill) => skill.name.toLowerCase() === keyword) ??
    skills.find((skill) => skill.name.toLowerCase().includes(keyword) || skill.id.toLowerCase().includes(keyword))
  );
}

export function setSkillEnabled(db: HarnessDb, id: string, enabled: boolean): void {
  const disabled = readDisabled(db);
  if (enabled) disabled.delete(id);
  else disabled.add(id);
  writeDisabled(db, disabled);
}

export function createUserSkill(
  dataDir: string,
  input: { name: string; description?: string; content: string },
): SkillInfo {
  const root = join(dataDir, 'skills');
  const dir = join(root, input.name);
  mkdirSync(dir, { recursive: true });
  const description = (input.description ?? '').trim().replace(/\r?\n/g, ' ');
  const front = ['---', `name: ${input.name}`, ...(description ? [`description: ${description}`] : []), '---', ''].join('\n');
  writeFileSync(join(dir, 'SKILL.md'), `${front}\n${input.content.trim()}\n`, 'utf8');
  const created = listSkills({ dataDir }).find((skill) => skill.id === `user:${input.name}`);
  if (!created) throw new Error('技能写入失败');
  return created;
}

export function deleteUserSkill(dataDir: string, id: string): boolean {
  const prefix = 'user:';
  if (!id.startsWith(prefix)) return false;
  const dirName = id.slice(prefix.length);
  const root = resolve(dataDir, 'skills');
  const target = resolve(root, dirName);
  // 防目录穿越：目标必须位于 skills 根目录内
  if (!target.startsWith(root + sep)) return false;
  if (!existsSync(target)) return false;
  rmSync(target, { recursive: true, force: true });
  return true;
}

/** 用户技能目录（供 UI 展示） */
export function userSkillsDir(dataDir: string): string {
  return join(dataDir, 'skills');
}

/** 相对路径（展示用） */
export function skillRelativeDir(dataDir: string, dir: string): string {
  try {
    return relative(dataDir, dir) || '.';
  } catch {
    return dir;
  }
}
