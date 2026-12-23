import { evaluateExpression } from './calculator.js';
import { shellTool } from './shell-tool.js';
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

const BUILTIN_TOOLS: BuiltinTool[] = [
  CALCULATOR_TOOL,
  CURRENT_TIME_TOOL,
  ...workspaceTools,
  shellTool,
  ...webTools,
  ASK_USER_TOOL,
  TODO_TOOL,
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
  if (['read_file', 'write_file', 'edit_file', 'list_dir', 'glob', 'grep'].includes(name)) {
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
    default:
      return `${name}(${str(JSON.stringify(args ?? {}), 120)})`;
  }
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
    reason: tool.kind === 'execute' ? '需要确认后才能执行命令' : '需要确认后才能修改文件',
  };
}
