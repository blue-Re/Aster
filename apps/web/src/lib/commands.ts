export type BuiltinCommand = {
  name: string;
  description: string;
  argumentHint: string;
};

/** 内置斜杠命令（客户端处理；自定义命令来自 用户 / 项目 commands 目录） */
export const BUILTIN_COMMANDS: BuiltinCommand[] = [
  { name: 'new', description: '开始一个新对话', argumentHint: '' },
  { name: 'compact', description: '把当前对话历史压缩为摘要', argumentHint: '' },
  { name: 'plan', description: '切换计划模式；/plan <内容> 直接以计划模式发送', argumentHint: '[内容]' },
  { name: 'model', description: '切换当前对话的模型：/model <模型名>', argumentHint: '<模型名>' },
  { name: 'agent', description: '切换当前对话的助手：/agent <助手名>', argumentHint: '<助手名>' },
  { name: 'clear', description: '清空当前对话的历史消息', argumentHint: '' },
];

/** 与网关 expandCommandTemplate 保持一致：$ARGUMENTS 与 $1…$9 展开 */
export function splitCommandArgs(raw: string): string[] {
  const args: string[] = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(raw)) !== null) {
    args.push(match[1] ?? match[2] ?? match[3] ?? '');
  }
  return args;
}

export function expandCommandTemplate(template: string, rawArguments: string): string {
  const raw = rawArguments.trim();
  const args = splitCommandArgs(raw);
  return template
    .replace(/\$ARGUMENTS\b/g, raw)
    .replace(/\$([1-9])\b/g, (_all, digit: string) => args[Number(digit) - 1] ?? '');
}

/** 解析以 / 开头的输入：返回命令名与参数串；不是命令时返回 null */
export function parseSlashInput(raw: string): { name: string; args: string } | null {
  const text = raw.trim();
  if (!text.startsWith('/') || text.includes('\n')) return null;
  const match = text.match(/^\/([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/);
  if (!match) return null;
  return { name: match[1].toLowerCase(), args: (match[2] ?? '').trim() };
}

/** 当前输入是否正在输入命令名（`/` 后还没有空格） */
export function slashQueryOf(value: string): string | null {
  const match = value.match(/^\/([a-zA-Z0-9_-]*)$/);
  return match ? match[1].toLowerCase() : null;
}
