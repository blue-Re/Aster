type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_WEIGHT: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

function currentLevel(): LogLevel {
  const level = (process.env.LOG_LEVEL ?? 'info') as LogLevel;
  return level in LEVEL_WEIGHT ? level : 'info';
}

function serializeValue(value: unknown): unknown {
  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack };
  }
  return value;
}

function emit(level: LogLevel, fieldsOrMessage: unknown, message?: string): void {
  if (LEVEL_WEIGHT[level] < LEVEL_WEIGHT[currentLevel()]) return;
  const record: Record<string, unknown> = {
    time: new Date().toISOString(),
    level,
    service: 'agent-harness-gateway',
  };
  if (typeof fieldsOrMessage === 'string' && message === undefined) {
    record.msg = fieldsOrMessage;
  } else if (fieldsOrMessage && typeof fieldsOrMessage === 'object') {
    for (const [key, value] of Object.entries(fieldsOrMessage as Record<string, unknown>)) {
      record[key] = serializeValue(value);
    }
    record.msg = message ?? '';
  } else {
    record.msg = message ?? String(fieldsOrMessage ?? '');
  }
  const line = JSON.stringify(record);
  if (level === 'error') process.stderr.write(`${line}\n`);
  else process.stdout.write(`${line}\n`);
}

export const logger = {
  debug: (fieldsOrMessage: unknown, message?: string) => emit('debug', fieldsOrMessage, message),
  info: (fieldsOrMessage: unknown, message?: string) => emit('info', fieldsOrMessage, message),
  warn: (fieldsOrMessage: unknown, message?: string) => emit('warn', fieldsOrMessage, message),
  error: (fieldsOrMessage: unknown, message?: string) => emit('error', fieldsOrMessage, message),
};
