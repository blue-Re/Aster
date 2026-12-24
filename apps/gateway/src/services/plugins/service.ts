import { createUserSkill, listSkills } from '../skills/service.js';
import { listCommands, saveUserCommand } from '../commands/service.js';

export const PLUGIN_FORMAT = 'aster-plugin';
export const LEGACY_PLUGIN_FORMATS = ['glass-harness-plugin'] as const;
export const PLUGIN_FORMAT_VERSION = 1;

export type PluginSkillDef = { name: string; description: string; content: string };
export type PluginCommandDef = {
  name: string;
  description: string;
  argumentHint: string;
  template: string;
};

export type PluginCatalogItem = {
  id: string;
  name: string;
  description: string;
  author: string;
  version: string;
  tags: string[];
  skills: PluginSkillDef[];
  commands: PluginCommandDef[];
};

export type PluginCatalogSummary = Omit<PluginCatalogItem, 'skills' | 'commands'> & {
  skills: string[];
  commands: string[];
};

export type PluginBundle = {
  format: typeof PLUGIN_FORMAT;
  formatVersion: number;
  name: string;
  description: string;
  exportedAt: string;
  skills: PluginSkillDef[];
  commands: PluginCommandDef[];
};

export type PluginInstallResult = {
  pluginId: string;
  pluginName: string;
  installed: { skills: string[]; commands: string[] };
};

/** 内置精选插件目录（离线可用；社区插件可通过导入 / 导出插件包交换） */
export const PLUGIN_CATALOG: PluginCatalogItem[] = [
  {
    id: 'code-review-kit',
    name: '代码审查工具箱',
    description: '按「正确性 → 边界条件 → 安全 → 可维护性 → 测试」的顺序审查改动，输出分级问题与修复建议。',
    author: 'Aster',
    version: '1.0.0',
    tags: ['编程', '审查'],
    skills: [
      {
        name: 'code-review',
        description: '对代码或改动做结构化代码审查并给出分级风险',
        content: [
          '# 代码审查技能',
          '',
          '当用户要求审查代码、diff 或提交时，按以下顺序逐项检查：',
          '1. **正确性**：逻辑错误、边界条件（空值 / 0 / 极大值 / 并发）、错误处理是否吞错。',
          '2. **安全**：注入（SQL / 命令 / 路径穿越）、越权、敏感信息泄漏、不安全默认值。',
          '3. **可维护性**：命名、重复逻辑、过长函数、隐式耦合、缺少必要注释的地方。',
          '4. **测试**：是否有对应测试；缺失时列出最值得补的 2–3 个用例。',
          '',
          '输出格式：按「严重（必须修）/ 中等（建议修）/ 轻微（可选）」三档列出问题，每条包含：位置、原因、修复建议。最后用一句话给出整体结论。不要重写整份代码，只给必要的修复片段。',
        ].join('\n'),
      },
    ],
    commands: [
      {
        name: 'review',
        description: '按审查清单审查指定文件或改动',
        argumentHint: '<文件 / 目录 / 改动说明>',
        template: [
          '请使用 code-review 技能审查以下内容：',
          '',
          '$ARGUMENTS',
          '',
          '要求：先列出分级问题（严重 / 中等 / 轻微），再给出修复建议，最后给出整体结论。',
        ].join('\n'),
      },
    ],
  },
  {
    id: 'weekly-report',
    name: '周报与复盘',
    description: '把零散的工作要点整理成结构清晰的周报：本周完成 / 进行中 / 风险 / 下周计划。',
    author: 'Aster',
    version: '1.0.0',
    tags: ['写作', '效率'],
    skills: [
      {
        name: 'weekly-report',
        description: '把工作要点整理成结构化周报，突出结果与风险',
        content: [
          '# 周报写作技能',
          '',
          '把用户提供的工作要点整理成周报，结构固定为：',
          '- **本周完成**：每条以动词开头，写清楚产出 / 结果（能量化就量化）。',
          '- **进行中**：当前进度与预计完成时间。',
          '- **风险与阻塞**：需要谁配合、需要什么决策。',
          '- **下周计划**：不超过 5 条，按优先级排序。',
          '',
          '要求：语言简洁、不要空话；用户没有提供的信息不要编造，可以标注「待补充」。',
        ].join('\n'),
      },
    ],
    commands: [
      {
        name: 'weekly',
        description: '根据要点生成本周周报',
        argumentHint: '<本周工作要点>',
        template: '请使用 weekly-report 技能生成本周周报，本周要点如下：\n\n$ARGUMENTS',
      },
    ],
  },
  {
    id: 'meeting-notes',
    name: '会议纪要',
    description: '从会议记录或录音转写里提炼结论、待办、负责人和截止时间。',
    author: 'Aster',
    version: '1.0.0',
    tags: ['写作', '会议'],
    skills: [
      {
        name: 'meeting-notes',
        description: '把会议记录整理成结论 / 待办 / 分歧清晰的会议纪要',
        content: [
          '# 会议纪要技能',
          '',
          '把用户提供的会议内容整理成纪要，固定包含：',
          '1. **会议信息**：主题、时间、参会人（缺失则写「待补充」）。',
          '2. **结论**：已经达成一致的事项，逐条列出。',
          '3. **待办**：表格或列表，包含「事项 / 负责人 / 截止时间」；没有负责人的标注「待认领」。',
          '4. **分歧与待定**：尚未决定的问题，以及下一步怎么推进。',
          '',
          '只基于用户给出的内容，不要杜撰与会人或结论。',
        ].join('\n'),
      },
    ],
    commands: [
      {
        name: 'minutes',
        description: '把会议记录整理成结构化纪要',
        argumentHint: '<会议记录 / 转写文本>',
        template: '请使用 meeting-notes 技能把下面的会议内容整理成会议纪要：\n\n$ARGUMENTS',
      },
    ],
  },
  {
    id: 'release-notes',
    name: '发布说明助手',
    description: '把提交记录或变更列表整理成面向用户的版本发布说明：新增 / 改进 / 修复 / 升级提示。',
    author: 'Aster',
    version: '1.0.0',
    tags: ['发布', '写作'],
    skills: [
      {
        name: 'release-notes',
        description: '把变更整理成面向用户的发布说明',
        content: [
          '# 发布说明技能',
          '',
          '把用户提供的变更整理成面向用户的发布说明，结构：',
          '- **新增**：新能力（说清楚用户能做什么，而不是内部实现）。',
          '- **改进**：体验 / 性能 / 兼容性提升。',
          '- **修复**：修了什么问题（用用户能感知的语言描述）。',
          '- **升级提示**：不兼容变更、需要用户手动处理的事项（没有就不写）。',
          '',
          '把内部术语翻译成用户能理解的话；按重要性排序，每条不超过两行。',
        ].join('\n'),
      },
    ],
    commands: [
      {
        name: 'release',
        description: '根据变更列表写发布说明',
        argumentHint: '<版本号与变更列表>',
        template: '请使用 release-notes 技能，把下面的变更整理成发布说明：\n\n$ARGUMENTS',
      },
    ],
  },
];

function validateName(value: string): string {
  const name = value.trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name)) {
    throw new Error(`名称不合法：${value}（只能包含字母、数字、点、下划线和短横线）`);
  }
  return name;
}

export function listCatalog(): PluginCatalogSummary[] {
  return PLUGIN_CATALOG.map((item) => ({
    id: item.id,
    name: item.name,
    description: item.description,
    author: item.author,
    version: item.version,
    tags: item.tags,
    skills: item.skills.map((skill) => skill.name),
    commands: item.commands.map((command) => command.name),
  }));
}

export function installCatalogPlugin(dataDir: string, pluginId: string): PluginInstallResult {
  const plugin = PLUGIN_CATALOG.find((item) => item.id === pluginId);
  if (!plugin) throw new Error(`插件不存在：${pluginId}`);
  const installed = { skills: [] as string[], commands: [] as string[] };
  for (const skill of plugin.skills) {
    createUserSkill(dataDir, { name: validateName(skill.name), description: skill.description, content: skill.content });
    installed.skills.push(skill.name);
  }
  for (const command of plugin.commands) {
    saveUserCommand(dataDir, {
      name: validateName(command.name),
      description: command.description,
      argumentHint: command.argumentHint,
      template: command.template,
    });
    installed.commands.push(command.name);
  }
  return { pluginId: plugin.id, pluginName: plugin.name, installed };
}

/** 把当前用户级技能与自定义命令打包成可分享的插件包 */
export function exportUserBundle(dataDir: string): PluginBundle {
  const skills = listSkills({ dataDir })
    .filter((skill) => skill.scope === 'user' && skill.source === 'aster')
    .map((skill) => ({
      name: skill.id.slice('user:'.length),
      description: skill.description,
      content: skill.body,
    }));
  const commands = listCommands({ dataDir })
    .filter((command) => command.scope === 'user')
    .map((command) => ({
      name: command.name,
      description: command.description,
      argumentHint: command.argumentHint,
      template: command.template,
    }));
  const now = new Date().toISOString().slice(0, 10);
  return {
    format: PLUGIN_FORMAT,
    formatVersion: PLUGIN_FORMAT_VERSION,
    name: `我的技能与命令 · ${now}`,
    description: '由 Aster 导出的用户级技能与命令插件包',
    exportedAt: new Date().toISOString(),
    skills,
    commands,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** 解析并校验插件包（导入前先整体校验，避免装到一半失败） */
export function parsePluginBundle(raw: unknown): PluginBundle {
  if (!isRecord(raw)) throw new Error('插件包格式不正确：应为 JSON 对象');
  if (
    raw.format !== undefined &&
    raw.format !== PLUGIN_FORMAT &&
    !LEGACY_PLUGIN_FORMATS.includes(raw.format as (typeof LEGACY_PLUGIN_FORMATS)[number])
  ) {
    throw new Error('不是 Aster 插件包（format 字段不匹配）');
  }
  const version = raw.formatVersion === undefined ? 1 : Number(raw.formatVersion);
  if (!Number.isInteger(version) || version < 1 || version > PLUGIN_FORMAT_VERSION) {
    throw new Error(`不支持的插件包版本：${String(raw.formatVersion)}`);
  }
  const rawSkills = Array.isArray(raw.skills) ? raw.skills : [];
  const rawCommands = Array.isArray(raw.commands) ? raw.commands : [];
  if (rawSkills.length > 50) throw new Error('插件包里的技能过多（最多 50 个）');
  if (rawCommands.length > 50) throw new Error('插件包里的命令过多（最多 50 个）');

  const skills: PluginSkillDef[] = [];
  for (const item of rawSkills) {
    if (!isRecord(item)) throw new Error('插件包的 skills 项格式不正确');
    const name = validateName(String(item.name ?? ''));
    const content = String(item.content ?? '').trim();
    if (!content) throw new Error(`技能 ${name} 缺少 content`);
    if (content.length > 50_000) throw new Error(`技能 ${name} 内容过长（上限 50000 字符）`);
    skills.push({
      name,
      description: String(item.description ?? '').slice(0, 2000),
      content,
    });
  }
  const commands: PluginCommandDef[] = [];
  for (const item of rawCommands) {
    if (!isRecord(item)) throw new Error('插件包的 commands 项格式不正确');
    const name = validateName(String(item.name ?? ''));
    const template = String(item.template ?? '').trim();
    if (!template) throw new Error(`命令 ${name} 缺少 template`);
    if (template.length > 20_000) throw new Error(`命令 ${name} 模板过长（上限 20000 字符）`);
    commands.push({
      name,
      description: String(item.description ?? '').slice(0, 300),
      argumentHint: String(item.argumentHint ?? '').slice(0, 200),
      template,
    });
  }
  if (skills.length === 0 && commands.length === 0) {
    throw new Error('插件包里没有任何技能或命令');
  }
  return {
    format: PLUGIN_FORMAT,
    formatVersion: PLUGIN_FORMAT_VERSION,
    name: String(raw.name ?? '导入的插件包').slice(0, 120) || '导入的插件包',
    description: String(raw.description ?? '').slice(0, 2000),
    exportedAt: String(raw.exportedAt ?? new Date().toISOString()),
    skills,
    commands,
  };
}

/** 导入插件包：技能写入 <dataDir>/skills/<name>/SKILL.md，命令写入 <dataDir>/commands/<name>.md（同名覆盖） */
export function importPluginBundle(
  dataDir: string,
  raw: unknown,
): { name: string; installed: { skills: string[]; commands: string[] } } {
  const bundle = parsePluginBundle(raw);
  const installed = { skills: [] as string[], commands: [] as string[] };
  for (const skill of bundle.skills) {
    createUserSkill(dataDir, { name: skill.name, description: skill.description, content: skill.content });
    installed.skills.push(skill.name);
  }
  for (const command of bundle.commands) {
    saveUserCommand(dataDir, {
      name: command.name,
      description: command.description,
      argumentHint: command.argumentHint,
      template: command.template,
    });
    installed.commands.push(command.name);
  }
  return { name: bundle.name, installed };
}

export function summarizeInstalled(dataDir: string): { skills: number; commands: number } {
  const skills = listSkills({ dataDir }).filter((skill) => skill.scope === 'user' && skill.source === 'aster').length;
  const commands = listCommands({ dataDir }).filter((command) => command.scope === 'user').length;
  return { skills, commands };
}
