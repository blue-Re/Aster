/**
 * 安全的数学表达式求值器（递归下降），不使用 eval / Function。
 * 支持 + - * / % ^、括号、一元正负号、小数。
 */

type Token = { kind: 'num'; value: number } | { kind: 'op'; value: string };

function lex(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      while (j < input.length && /[0-9.]/.test(input[j])) j += 1;
      const raw = input.slice(i, j);
      const value = Number(raw);
      if (!Number.isFinite(value) || raw === '.') {
        throw new Error(`无法解析数字：${raw}`);
      }
      tokens.push({ kind: 'num', value });
      i = j;
      continue;
    }
    if ('+-*/%()^'.includes(ch)) {
      tokens.push({ kind: 'op', value: ch });
      i += 1;
      continue;
    }
    throw new Error(`不支持的字符：${ch}`);
  }
  return tokens;
}

export function evaluateExpression(expression: string): number {
  const normalized = expression.trim().replace(/\*\*/g, '^');
  if (!normalized) throw new Error('表达式为空');
  if (normalized.length > 500) throw new Error('表达式过长');
  if (!/^[0-9+\-*/%^().\s]+$/.test(normalized)) throw new Error('只允许基础数学表达式');

  const tokens = lex(normalized);
  let pos = 0;

  const peek = (): Token | undefined => tokens[pos];
  const isOp = (token: Token | undefined, value: string): boolean =>
    token !== undefined && token.kind === 'op' && token.value === value;

  function parseExpression(): number {
    let value = parseTerm();
    for (;;) {
      const token = peek();
      if (isOp(token, '+')) {
        pos += 1;
        value += parseTerm();
      } else if (isOp(token, '-')) {
        pos += 1;
        value -= parseTerm();
      } else {
        return value;
      }
    }
  }

  function parseTerm(): number {
    let value = parseUnary();
    for (;;) {
      const token = peek();
      if (isOp(token, '*')) {
        pos += 1;
        value *= parseUnary();
      } else if (isOp(token, '/')) {
        pos += 1;
        const divisor = parseUnary();
        if (divisor === 0) throw new Error('除数不能为 0');
        value /= divisor;
      } else if (isOp(token, '%')) {
        pos += 1;
        const divisor = parseUnary();
        if (divisor === 0) throw new Error('除数不能为 0');
        value %= divisor;
      } else {
        return value;
      }
    }
  }

  function parseUnary(): number {
    const token = peek();
    if (isOp(token, '-')) {
      pos += 1;
      return -parseUnary();
    }
    if (isOp(token, '+')) {
      pos += 1;
      return parseUnary();
    }
    return parsePower();
  }

  function parsePower(): number {
    const base = parsePrimary();
    if (isOp(peek(), '^')) {
      pos += 1;
      const exponent = parseUnary();
      return base ** exponent;
    }
    return base;
  }

  function parsePrimary(): number {
    const token = peek();
    if (!token) throw new Error('表达式不完整');
    if (token.kind === 'num') {
      pos += 1;
      return token.value;
    }
    if (isOp(token, '(')) {
      pos += 1;
      const value = parseExpression();
      if (!isOp(peek(), ')')) throw new Error('括号不匹配');
      pos += 1;
      return value;
    }
    throw new Error(`意外的符号：${token.value}`);
  }

  const result = parseExpression();
  if (pos < tokens.length) throw new Error('表达式包含多余内容');
  if (!Number.isFinite(result)) throw new Error('计算结果不是有效数字');
  return result;
}
