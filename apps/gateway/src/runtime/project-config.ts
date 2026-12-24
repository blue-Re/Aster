import { existsSync } from 'node:fs';
import { join } from 'node:path';

export type ProjectConfigKind = 'skills' | 'commands' | 'rules';

const CURRENT_CONFIG_DIR = '.aster';
const LEGACY_CONFIG_DIR = '.agent-harness';

/**
 * 项目级配置目录：优先 `.aster/<kind>`，旧项目没有新目录时回退到
 * `.agent-harness/<kind>`，保证改名前的技能、命令和规则继续生效。
 */
export function projectConfigDir(workspaceRoot: string, kind: ProjectConfigKind): string | null {
  const current = join(workspaceRoot, CURRENT_CONFIG_DIR, kind);
  if (existsSync(current)) return current;
  const legacy = join(workspaceRoot, LEGACY_CONFIG_DIR, kind);
  return existsSync(legacy) ? legacy : null;
}

export function projectConfigPath(workspaceRoot: string, kind: ProjectConfigKind): string {
  return join(workspaceRoot, CURRENT_CONFIG_DIR, kind);
}
