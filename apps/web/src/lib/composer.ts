export type ComposerReferenceKind = 'kb' | 'file' | 'conv' | 'memory';

export type ComposerReference = {
  key: string;
  kind: ComposerReferenceKind;
  token: string;
  label: string;
};

const REFERENCE_SCAN = /(^|\s)(@[^\s@]+)/g;

export function referenceKindForToken(token: string): ComposerReferenceKind {
  if (token.startsWith('@kb:')) return 'kb';
  if (token.startsWith('@conv:')) return 'conv';
  if (token.startsWith('@memory:')) return 'memory';
  return 'file';
}

export function referenceLabelForToken(token: string): string {
  const kind = referenceKindForToken(token);
  if (kind === 'kb') return token.slice('@kb:'.length);
  if (kind === 'conv') return token.slice('@conv:'.length);
  if (kind === 'memory') return token.slice('@memory:'.length) || token;
  return token.slice(1);
}

export function createComposerReference(token: string, label?: string): ComposerReference {
  const normalized = token.trim();
  const kind = referenceKindForToken(normalized);
  return {
    key: normalized,
    kind,
    token: normalized,
    label: label?.trim() || referenceLabelForToken(normalized),
  };
}

/** 从消息或旧草稿中拆出 @ 引用，正文与引用在视觉上分离。 */
export function parseComposerReferences(raw: string): {
  body: string;
  references: ComposerReference[];
} {
  const references: ComposerReference[] = [];
  const seen = new Set<string>();
  const ranges: Array<{ start: number; end: number }> = [];

  for (const match of raw.matchAll(REFERENCE_SCAN)) {
    const token = match[2];
    const tokenStart = (match.index ?? 0) + match[1].length;
    ranges.push({ start: tokenStart, end: tokenStart + token.length });
    if (!seen.has(token)) {
      seen.add(token);
      references.push(createComposerReference(token));
    }
  }

  let body = raw;
  for (let i = ranges.length - 1; i >= 0; i -= 1) {
    const range = ranges[i];
    body = `${body.slice(0, range.start)}${body.slice(range.end)}`;
  }
  body = body
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/^[ \t]+/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { body, references };
}

/** 发送时把结构化引用还原成后端可识别的 @ token；正文放在前面，便于生成干净标题。 */
export function composeInputWithReferences(body: string, references: ComposerReference[]): string {
  const tokens = Array.from(new Set(references.map((reference) => reference.token.trim()).filter(Boolean)));
  const text = body.trim();
  if (text && tokens.length > 0) return `${text}\n${tokens.join(' ')}`;
  return text || tokens.join(' ');
}
