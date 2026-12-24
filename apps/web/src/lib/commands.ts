import type { TranslationKey } from './i18n';

export type BuiltinCommand = {
  name: string;
  descriptionKey: TranslationKey;
  argumentHintKey: TranslationKey;
};

/** 内置斜杠命令（客户端处理；自定义命令来自 用户 / 项目 commands 目录） */
export const BUILTIN_COMMANDS: BuiltinCommand[] = [
  { name: 'new', descriptionKey: 'slash.new.desc', argumentHintKey: 'slash.new.hint' },
  { name: 'compact', descriptionKey: 'slash.compact.desc', argumentHintKey: 'slash.compact.hint' },
  { name: 'plan', descriptionKey: 'slash.plan.desc', argumentHintKey: 'slash.plan.hint' },
  { name: 'model', descriptionKey: 'slash.model.desc', argumentHintKey: 'slash.model.hint' },
  { name: 'agent', descriptionKey: 'slash.agent.desc', argumentHintKey: 'slash.agent.hint' },
  { name: 'clear', descriptionKey: 'slash.clear.desc', argumentHintKey: 'slash.clear.hint' },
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
