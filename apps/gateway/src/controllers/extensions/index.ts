import type { Context } from 'koa';
import {
  createSkillSchema,
  rulesSettingsSchema,
  saveCommandSchema,
  saveRulesSchema,
  toggleSkillSchema,
} from '@agent-harness/contracts';
import { config } from '../../config/index.js';
import { getDb } from '../../db.js';
import { WorkspaceRepository } from '../../repositories/workspaces.js';
import {
  deleteUserCommand,
  listCommands,
  saveUserCommand,
  userCommandsDir,
} from '../../services/commands/service.js';
import {
  CODING_RULE_TEMPLATE,
  collectRules,
  saveUserRules,
  setRulesEnabled,
  userRulesPath,
} from '../../services/rules/service.js';
import {
  createUserSkill,
  deleteUserSkill,
  listSkills,
  setSkillEnabled,
  userSkillsDir,
} from '../../services/skills/service.js';

function workspaceRootOf(ctx: Context): string | null {
  const body = (ctx.request.body ?? {}) as Record<string, unknown>;
  const raw = (ctx.query.workspaceId ?? body.workspaceId) as unknown;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const workspace = new WorkspaceRepository(getDb()).findById(raw.trim());
  return workspace?.path ?? null;
}

function skillSummary(skill: ReturnType<typeof listSkills>[number]) {
  return {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    scope: skill.scope,
    source: skill.source,
    dir: skill.dir,
    path: skill.path,
    enabled: skill.enabled,
    chars: skill.chars,
    updatedAt: skill.updatedAt,
  };
}

export class SkillController {
  async list(ctx: Context) {
    const workspaceRoot = workspaceRootOf(ctx);
    const items = listSkills({ dataDir: config.dataDir, workspaceRoot, db: getDb() }).map(skillSummary);
    ctx.body = {
      items,
      userDir: userSkillsDir(config.dataDir),
      workspaceId: typeof ctx.query.workspaceId === 'string' ? ctx.query.workspaceId : null,
    };
  }

  async create(ctx: Context) {
    const parsed = createSkillSchema.safeParse(ctx.request.body);
    if (!parsed.success) ctx.throw(400, parsed.error.message);
    const created = createUserSkill(config.dataDir, parsed.data);
    ctx.status = 201;
    ctx.body = skillSummary(created);
  }

  async toggle(ctx: Context) {
    const parsed = toggleSkillSchema.safeParse(ctx.request.body);
    if (!parsed.success) ctx.throw(400, parsed.error.message);
    setSkillEnabled(getDb(), ctx.params.id, parsed.data.enabled);
    ctx.body = { ok: true, id: ctx.params.id, enabled: parsed.data.enabled };
  }

  async remove(ctx: Context) {
    if (!ctx.params.id.startsWith('user:')) {
      ctx.throw(400, '只能删除用户级技能（项目级技能请直接删除文件）');
    }
    const removed = deleteUserSkill(config.dataDir, ctx.params.id);
    if (!removed) ctx.throw(404, '技能不存在');
    ctx.status = 204;
  }
}

export class CommandController {
  async list(ctx: Context) {
    const workspaceRoot = workspaceRootOf(ctx);
    ctx.body = { items: listCommands({ dataDir: config.dataDir, workspaceRoot }) };
  }

  async save(ctx: Context) {
    const parsed = saveCommandSchema.safeParse(ctx.request.body);
    if (!parsed.success) ctx.throw(400, parsed.error.message);
    try {
      const saved = saveUserCommand(config.dataDir, parsed.data);
      ctx.status = 201;
      ctx.body = saved;
    } catch (error) {
      ctx.throw(400, error instanceof Error ? error.message : String(error));
    }
  }

  async remove(ctx: Context) {
    const removed = deleteUserCommand(config.dataDir, ctx.params.name);
    if (!removed) ctx.throw(404, '命令不存在');
    ctx.status = 204;
  }
}

export class RuleController {
  async list(ctx: Context) {
    const workspaceRoot = workspaceRootOf(ctx);
    const result = collectRules({ dataDir: config.dataDir, workspaceRoot, db: getDb() });
    ctx.body = {
      enabled: result.enabled,
      items: result.items,
      totalChars: result.totalChars,
      userPath: userRulesPath(config.dataDir),
      template: CODING_RULE_TEMPLATE,
    };
  }

  async saveUser(ctx: Context) {
    const parsed = saveRulesSchema.safeParse(ctx.request.body);
    if (!parsed.success) ctx.throw(400, parsed.error.message);
    saveUserRules(config.dataDir, parsed.data.content);
    const workspaceRoot = workspaceRootOf(ctx);
    const result = collectRules({ dataDir: config.dataDir, workspaceRoot, db: getDb() });
    ctx.body = { ok: true, enabled: result.enabled, items: result.items, totalChars: result.totalChars };
  }

  async setSettings(ctx: Context) {
    const parsed = rulesSettingsSchema.safeParse(ctx.request.body);
    if (!parsed.success) ctx.throw(400, parsed.error.message);
    setRulesEnabled(getDb(), parsed.data.enabled);
    ctx.body = { ok: true, enabled: parsed.data.enabled };
  }
}
