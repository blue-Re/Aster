import { evaluateExpression } from './calculator.js';
import { codingTools } from './coding-tools.js';
import { computerTool } from './computer-tools.js';
import { shellTool } from './shell-tool.js';
import { sshTool } from './ssh-tool.js';
import { webTools } from './web-tools.js';
import { workspaceTools } from './workspace-tools.js';
import { resolveWorkspacePath } from '../workspace.js';
import type { ProviderTool } from '../../providers/types.js';
import type {
  BuiltinTool,
  JsonSchema,
  ToolExecutionContext,
  ToolKind,
  ToolOutcome,
} from './types.js';

export type { BuiltinTool, JsonSchema, ToolExecutionContext, ToolKind, ToolOutcome };
export type { FileChange } from './types.js';

const CALCULATOR_TOOL: BuiltinTool = {
  name: 'calculator',
  description: '计算一个数学表达式，支持 + - * / % ^ 和括号。用于任何需要精确计算的场景。',
  inputSchema: {
    type: 'object',
    properties: {
      expression: { type: 'string', description: '要计算的数学表达式，例如 (128 * 42) / 3' },
    },
    required: ['expression'],
  },
  timeoutMs: 3_000,
  kind: 'read',
  execute(args) {
    return evaluateExpression(String(args.expression ?? ''));
  },
};

const CURRENT_TIME_TOOL: BuiltinTool = {
  name: 'current_time',
  description: '读取当前日期、时间和时区。',
  inputSchema: { type: 'object', properties: {} },
  timeoutMs: 1_000,
  kind: 'read',
  execute() {
    const now = new Date();
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return {
      iso: now.toISOString(),
      local: now.toLocaleString('zh-CN', { hour12: false }),
      timezone,
    };
  },
};

const ASK_USER_TOOL: BuiltinTool = {
  name: 'ask_user_question',
  description: '向用户提出一个问题并等待回答。当你需要用户补充信息或做选择时使用。',
  inputSchema: {
    type: 'object',
    properties: {
      question: { type: 'string', description: '要问用户的问题' },
      options: {
        type: 'array',
        description: '可选选项列表',
        items: { type: 'string' },
      },
    },
    required: ['question'],
  },
  timeoutMs: 1_000,
  kind: 'interactive',
  execute() {
    throw new Error('ask_user_question 由运行时处理');
  },
};

const TODO_TOOL: BuiltinTool = {
  name: 'todo_write',
  description: '更新当前任务的待办清单（覆盖式）。每项包含 content 与 status（pending / in_progress / done）。',
  inputSchema: {
    type: 'object',
    properties: {
      todos: {
        type: 'array',
        description: '任务清单',
        items: {
          type: 'object',
          properties: {
            content: { type: 'string' },
            status: { type: 'string', enum: ['pending', 'in_progress', 'done'] },
          },
          required: ['content', 'status'],
        },
      },
    },
    required: ['todos'],
  },
  timeoutMs: 1_000,
  kind: 'state',
  execute(args) {
    return { todos: args.todos };
  },
};

const LOAD_SKILL_TOOL: BuiltinTool = {
  name: 'load_skill',
  description:
    '加载某个技能（SKILL.md）的完整说明。系统提示的 <skills> 区块列出了已启用技能的 id 与用途；当任务与某个技能匹配时，先调用本工具加载完整步骤，再严格按说明执行。',
  inputSchema: {
    type: 'object',
    properties: {
      skill: { type: 'string', description: '技能 id（如 user:code-review）或技能名称' },
    },
    required: ['skill'],
  },
  timeoutMs: 3_000,
  kind: 'read',
  execute(args, context) {
    const skills = context.skills ?? [];
    if (skills.length === 0) {
      throw new Error('当前没有启用的技能。可以在「设置 → 扩展 → 技能」中安装并启用 SKILL.md');
    }
    const query = String(args.skill ?? '').trim().toLowerCase();
    if (!query) throw new Error('请提供要加载的技能 id 或名称');
    const match =
      skills.find((skill) => skill.id.toLowerCase() === query) ??
      skills.find((skill) => skill.name.toLowerCase() === query) ??
      skills.find((skill) => skill.name.toLowerCase().includes(query) || skill.id.toLowerCase().includes(query));
    if (!match) {
      throw new Error(`未找到技能：${String(args.skill ?? '')}。可用技能：${skills.map((skill) => skill.name).join('、')}`);
    }
    const MAX = 24_000;
    const truncated = match.body.length > MAX;
    return {
      id: match.id,
      name: match.name,
      description: match.description,
      instructions: truncated ? `${match.body.slice(0, MAX)}\n\n…[技能内容过长，已截断]` : match.body,
      dir: match.dir,
      ...(truncated ? { truncated: true } : {}),
    };
  },
};

const RUN_SUBAGENT_TOOL: BuiltinTool = {
  name: 'run_subagent',
  description:
    '把独立的子任务并行委派给子 agent。每个子任务在全新的隔离上下文中运行（看不到当前对话历史），只能使用只读工具（读文件、搜索、联网查询等），最后只把结论回传给你。适合：多个可以并行调研的问题、大量文件阅读、彼此独立的分析。子任务说明必须自包含。',
  inputSchema: {
    type: 'object',
    properties: {
      tasks: {
        type: 'array',
        description: '子任务列表（1–4 个），会并行执行',
        items: {
          type: 'object',
          properties: {
            title: { type: 'string', description: '子任务简短标题' },
            prompt: { type: 'string', description: '交给子 agent 的完整任务说明（看不到当前对话，需包含必要背景）' },
          },
          required: ['title', 'prompt'],
        },
      },
    },
    required: ['tasks'],
  },
  timeoutMs: 1_000,
  kind: 'state',
  execute() {
    throw new Error('run_subagent 由运行时处理');
  },
};

const BUILTIN_TOOLS: BuiltinTool[] = [
  CALCULATOR_TOOL,
  CURRENT_TIME_TOOL,
  ...workspaceTools,
  ...codingTools,
  shellTool,
  sshTool,
  computerTool,
  ...webTools,
  ASK_USER_TOOL,
  TODO_TOOL,
  LOAD_SKILL_TOOL,
  RUN_SUBAGENT_TOOL,
];

const TOOL_MAP = new Map(BUILTIN_TOOLS.map((tool) => [tool.name, tool]));

export type ToolListEntry = Pick<BuiltinTool, 'name' | 'description' | 'inputSchema' | 'kind'> & {
  requiresWorkspace?: boolean;
};

export function listTools(): ToolListEntry[] {
  return BUILTIN_TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    kind: tool.kind,
    requiresWorkspace: Boolean(tool.requiresWorkspace),
  }));
}

export function getTool(name: string): BuiltinTool | undefined {
  return TOOL_MAP.get(name);
}

export function toProviderTools(names: string[]): ProviderTool[] {
  return names
    .map((name) => TOOL_MAP.get(name))
    .filter((tool): tool is BuiltinTool => tool !== undefined)
    .map((tool) => ({
      type: 'function' as const,
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.inputSchema,
      },
    }));
}

/** 极简 JSON Schema 校验（object/string/number/integer/boolean/array/required/enum） */
export function validateAgainstSchema(schema: JsonSchema, value: unknown, path = '参数'): string | null {
  if (schema.enum && !schema.enum.includes(value)) {
    return `${path} 必须是以下值之一：${schema.enum.join(', ')}`;
  }
  if (schema.type === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return `${path} 必须是对象`;
    }
    const record = value as Record<string, unknown>;
    for (const required of schema.required ?? []) {
      if (record[required] === undefined) return `${path}.${required} 是必填项`;
    }
    for (const [key, propertySchema] of Object.entries(schema.properties ?? {})) {
      if (record[key] !== undefined) {
        const error = validateAgainstSchema(propertySchema, record[key], `${path}.${key}`);
        if (error) return error;
      }
    }
    return null;
  }
  if (schema.type === 'string') {
    return typeof value === 'string' ? null : `${path} 必须是字符串`;
  }
  if (schema.type === 'number' || schema.type === 'integer') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return `${path} 必须是数字`;
    if (schema.type === 'integer' && !Number.isInteger(value)) return `${path} 必须是整数`;
    return null;
  }
  if (schema.type === 'boolean') {
    return typeof value === 'boolean' ? null : `${path} 必须是布尔值`;
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) return `${path} 必须是数组`;
    if (schema.items) {
      for (let i = 0; i < value.length; i += 1) {
        const error = validateAgainstSchema(schema.items, value[i], `${path}[${i}]`);
        if (error) return error;
      }
    }
    return null;
  }
  return null;
}

function parseArguments(raw: string | undefined): { ok: true; value: unknown } | { ok: false; error: string } {
  if (!raw || !raw.trim()) return { ok: true, value: {} };
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false, error: '工具参数不是合法 JSON' };
  }
}

export async function executeTool(
  name: string,
  rawArguments: string | undefined,
  context: ToolExecutionContext = {},
): Promise<ToolOutcome> {
  const tool = TOOL_MAP.get(name);
  if (!tool) return { ok: false, error: `未注册的工具：${name}` };

  const parsed = parseArguments(rawArguments);
  if (!parsed.ok) return { ok: false, error: parsed.error };

  const validationError = validateAgainstSchema(tool.inputSchema, parsed.value);
  if (validationError) return { ok: false, error: validationError };

  if (context.signal?.aborted) return { ok: false, error: '运行已取消' };

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`工具执行超时（${tool.timeoutMs} ms）`)), tool.timeoutMs);
    });
    const raw = await Promise.race([Promise.resolve(tool.execute(parsed.value as Record<string, unknown>, context)), timeout]);
    if (raw && typeof raw === 'object' && Array.isArray((raw as { fileChanges?: unknown }).fileChanges)) {
      const record = raw as Record<string, unknown>;
      const { fileChanges, ...rest } = record;
      return { ok: true, result: rest, fileChanges: fileChanges as ToolOutcome['fileChanges'] };
    }
    return { ok: true, result: raw };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ */
/* 权限策略：工具调用风险评估                                            */
/* ------------------------------------------------------------------ */

export type ToolPermissionMode = 'readonly' | 'ask' | 'auto';
export type ToolRisk = 'low' | 'medium' | 'high';

export type ToolPolicyDecision = {
  action: 'allow' | 'ask' | 'deny';
  risk: ToolRisk;
  summary: string;
  reason?: string;
};

const DANGEROUS_COMMAND_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\bsudo\b/, label: 'sudo 提权' },
  { pattern: /\brm\s+(?:-[^\s]*r[^\s]*f|-[^\s]*f[^\s]*r|-[^\s]*r)[^\s]*\b/, label: '递归删除' },
  { pattern: /\brm\s+(?:-[^\s]+\s+)*(?:\/|~|\$HOME|\*)(?:\s|$)/, label: '删除系统/家目录/通配文件' },
  { pattern: /\b(mkfs|diskutil\s+(?:erase|partition)|dd\s+if=)/, label: '磁盘操作' },
  { pattern: /\b(curl|wget)\b[^|\n]*\|\s*(?:sh|bash|zsh)\b/, label: '管道执行远程脚本' },
  { pattern: /\bchmod\s+-R\b|\bchown\s+-R\b/, label: '递归修改权限' },
  { pattern: /\bgit\s+push\b[^\n]*(?:--force|-f)\b/, label: 'git 强制推送' },
  { pattern: /\b(?:npm|pnpm|yarn)\s+publish\b/, label: '发布软件包' },
  { pattern: />\s*\/(?:etc|usr|bin|sbin|System)\//, label: '写入系统目录' },
  { pattern: /\bssh\b|\bscp\b|\brsync\b[^\n]*:/, label: '远程连接/同步' },
];

export function assessCommandRisk(command: string): string | undefined {
  for (const item of DANGEROUS_COMMAND_PATTERNS) {
    if (item.pattern.test(command)) return item.label;
  }
  return undefined;
}

function patchPaths(patch: string): string[] {
  const paths: string[] = [];
  for (const line of patch.split('\n')) {
    if (line.startsWith('+++ ') || line.startsWith('--- ')) {
      const raw = line.slice(4).trim().split('\t')[0];
      if (!raw || raw === '/dev/null') continue;
      paths.push(raw.replace(/^[ab]\//, ''));
    }
  }
  return [...new Set(paths)];
}

function pathsForPolicy(name: string, args: Record<string, unknown>): string[] {
  if (['read_file', 'write_file', 'edit_file', 'list_dir', 'glob', 'grep', 'git_diff'].includes(name)) {
    return typeof args.path === 'string' && args.path.trim() ? [args.path] : [];
  }
  if (name === 'run_command' && typeof args.cwd === 'string' && args.cwd.trim()) {
    return [args.cwd];
  }
  if (name === 'apply_patch' && typeof args.patch === 'string') {
    return patchPaths(args.patch);
  }
  return [];
}

export function summarizeToolCall(name: string, args: Record<string, unknown>): string {
  const str = (value: unknown, max = 120): string => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  switch (name) {
    case 'read_file':
      return `读取 ${str(args.path, 200)}`;
    case 'write_file':
      return `写入 ${str(args.path, 200)}（${String(args.content ?? '').split('\n').length} 行）`;
    case 'edit_file':
      return `编辑 ${str(args.path, 200)}`;
    case 'apply_patch':
      return `应用补丁（${patchPaths(String(args.patch ?? '')).length || '?'} 个文件）`;
    case 'run_command':
      return `运行命令：${str(args.command)}`;
    case 'ssh_exec':
      return `SSH ${args.user ? `${str(args.user, 60)}@` : ''}${str(args.host, 120)}:${str(args.port ?? 22, 8)}：${str(args.command, 160)}`;
    case 'inspect_project':
      return '检查项目结构与 Git 状态';
    case 'git_status':
      return '查看 Git 状态';
    case 'git_diff':
      return `查看 Git diff${args.staged ? '（暂存区）' : ''}${args.path ? ` · ${str(args.path, 200)}` : ''}`;
    case 'computer':
      switch (String(args.action ?? '')) {
        case 'state':
          return '读取电脑 / 屏幕状态';
        case 'screenshot':
          return '截取当前主屏幕';
        case 'list_apps':
          return `查看应用列表（${str(args.scope ?? 'running', 20)}）`;
        case 'open_app':
          return `打开应用 ${str(args.app, 80)}`;
        case 'open_url':
          return `打开网址 ${str(args.url, 100)}`;
        case 'click':
          return `点击 (${str(args.x, 20)}, ${str(args.y, 20)}) · ${str(args.button ?? 'left', 12)} ×${str(args.count ?? 1, 4)}`;
        case 'drag':
          return `拖拽 (${str(args.from_x, 20)}, ${str(args.from_y, 20)}) → (${str(args.to_x, 20)}, ${str(args.to_y, 20)})`;
        case 'scroll':
          return `滚动 dx=${str(args.delta_x ?? 0, 20)} dy=${str(args.delta_y ?? 0, 20)}`;
        case 'type':
          return `输入文本（${String(args.text ?? '').length} 字符）`;
        case 'key':
          return `按键 ${str(args.key, 30)}${Array.isArray(args.modifiers) && args.modifiers.length ? ` + ${args.modifiers.map(String).join('+')}` : ''}`;
        default:
          return `电脑操作 ${str(args.action, 40)}`;
      }
    case 'list_dir':
      return `查看目录 ${str(args.path, 200) || '.'}`;
    case 'glob':
      return `查找文件 ${str(args.pattern, 80)}`;
    case 'grep':
      return `搜索内容 ${str(args.pattern, 80)}`;
    case 'ask_user_question':
      return `向你提问：${str(args.question, 80)}`;
    case 'todo_write':
      return `更新任务清单（${Array.isArray(args.todos) ? args.todos.length : 0} 项）`;
    case 'load_skill':
      return `加载技能 ${str(args.skill, 80)}`;
    case 'run_subagent':
      return `委派子 agent（${Array.isArray(args.tasks) ? args.tasks.length : 0} 个子任务）`;
    default:
      return `${name}(${str(JSON.stringify(args ?? {}), 120)})`;
  }
}

/** MCP 外部工具的权限策略：只读模式拒绝，询问模式逐次确认，自动模式放行 */
export function evaluateMcpToolPolicy(
  exposedName: string,
  args: Record<string, unknown>,
  options: { mode: ToolPermissionMode; serverName?: string; toolName?: string },
): ToolPolicyDecision {
  const label = options.serverName
    ? `${options.serverName} · ${options.toolName ?? exposedName}`
    : (options.toolName ?? exposedName);
  const summary = `MCP 工具 ${label}（${String(JSON.stringify(args ?? {})).replace(/\s+/g, ' ').slice(0, 120)}）`;
  if (options.mode === 'readonly') {
    return {
      action: 'deny',
      risk: 'low',
      summary,
      reason: '当前权限模式为「只读」，禁止调用 MCP 工具',
    };
  }
  if (options.mode === 'auto') return { action: 'allow', risk: 'low', summary };
  return { action: 'ask', risk: 'medium', summary, reason: '调用外部 MCP 工具前需要确认' };
}

export function evaluateToolPolicy(
  name: string,
  args: Record<string, unknown>,
  options: { mode: ToolPermissionMode; workspaceRoot: string | null },
): ToolPolicyDecision {
  const tool = TOOL_MAP.get(name);
  if (!tool) {
    return { action: 'deny', risk: 'low', summary: name, reason: `未注册的工具：${name}` };
  }
  const summary = summarizeToolCall(name, args);
  if (tool.requiresWorkspace && !options.workspaceRoot) {
    return { action: 'deny', risk: 'low', summary, reason: '当前对话还没有选择工作区，请先在顶部选择工作区' };
  }
  if (name === 'ssh_exec') {
    if (options.mode === 'readonly') {
      return {
        action: 'deny',
        risk: 'high',
        summary,
        reason: '当前权限模式为「只读」，禁止远程执行 SSH 命令。请切换到「每步询问」或「自动」。',
      };
    }
    if (options.mode === 'auto') {
      return { action: 'allow', risk: 'high', summary };
    }
    return {
      action: 'ask',
      risk: 'high',
      summary,
      reason: 'SSH 会在远端服务器执行命令；每次执行前必须单独确认，不能永久放行。需要连续自主操作时，请显式切换为「自动」。',
    };
  }
  if (name === 'computer') {
    if (options.mode === 'readonly') {
      return {
        action: 'deny',
        risk: 'high',
        summary,
        reason: '当前权限模式为「只读」，禁止 Computer Use。请切换到「每步询问」或「自动」。',
      };
    }
    if (options.mode === 'auto') {
      return { action: 'allow', risk: 'high', summary };
    }
    return {
      action: 'ask',
      risk: 'high',
      summary,
      reason: '电脑操作会直接控制鼠标、键盘或打开应用；每次执行前必须单独确认，不能永久放行。需要连续自主操作时，请显式切换为「自动」。',
    };
  }
  if (tool.kind === 'read' || tool.kind === 'state' || tool.kind === 'interactive') {
    return { action: 'allow', risk: 'low', summary };
  }

  if (options.mode === 'readonly') {
    return {
      action: 'deny',
      risk: 'low',
      summary,
      reason: '当前权限模式为「只读」，禁止写入文件或执行命令',
    };
  }

  if (options.workspaceRoot) {
    const outside = pathsForPolicy(name, args).filter(
      (candidate) => !resolveWorkspacePath(options.workspaceRoot!, candidate).inside,
    );
    if (outside.length > 0) {
      return {
        action: 'ask',
        risk: 'high',
        summary,
        reason: `访问工作区外的路径：${outside[0]}`,
      };
    }
  }

  if (name === 'run_command') {
    const danger = assessCommandRisk(String(args.command ?? ''));
    if (danger) {
      return { action: 'ask', risk: 'high', summary, reason: `危险命令（${danger}），必须确认` };
    }
  }

  if (options.mode === 'auto') {
    return { action: 'allow', risk: 'low', summary };
  }

  return {
    action: 'ask',
    risk: tool.kind === 'execute' ? 'medium' : 'low',
    summary,
    reason: tool.kind === 'execute' ? '需要确认后才能执行命令或操控电脑' : '需要确认后才能修改文件',
  };
}
