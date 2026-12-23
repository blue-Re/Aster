import type { MemoryKind } from '@agent-harness/contracts';

export type MemoryOp = {
  action: 'upsert' | 'archive';
  key: string;
  content: string;
  kind: MemoryKind;
  confidence: number;
  reason: string;
};

function shortHash(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) {
    hash = (((hash << 5) + hash) ^ text.charCodeAt(i)) >>> 0;
  }
  return hash.toString(36);
}

function cleanCandidate(value: string): string {
  return value
    .replace(/^[\s:：,，。.!！?？;；-]+/u, '')
    .replace(/[\s,，。.!！?？;；]+$/u, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 规则式记忆提炼（模型提炼失败时的兜底）。
 * 只作用于用户输入；key 按类型 + 内容哈希生成，避免"换个说法就多一条"。
 */
export function extractByRules(userText: string): MemoryOp[] {
  const text = userText.trim();
  if (!text) return [];
  const ops: MemoryOp[] = [];

  const explicit =
    text.match(/(?:请)?(?:记住|牢记|记一下|以后记得|请保留)\s*[：:，,]?\s*(.+)$/u) ??
    text.match(/(?:remember|keep in mind|please remember)\s*[,:-]?\s*(.+)$/iu);
  if (explicit?.[1]) {
    const content = cleanCandidate(explicit[1]);
    if (content.length >= 2) {
      ops.push({
        action: 'upsert',
        key: `note_${shortHash(content)}`,
        content,
        kind: 'note',
        confidence: 0.98,
        reason: '用户明确要求记住',
      });
    }
  }

  const preference =
    text.match(/(?:我|用户)(?:喜欢|偏好|更喜欢|习惯(?:于)?|常用|倾向于)\s*(.+)$/u) ??
    text.match(/(?:i\s+prefer|i\s+like|my\s+preference\s+is)\s+(.+)$/iu);
  if (preference?.[1]) {
    const value = cleanCandidate(preference[1]);
    if (value.length >= 2) {
      ops.push({
        action: 'upsert',
        key: `preference_${shortHash(value)}`,
        content: `用户偏好：${value}`,
        kind: 'preference',
        confidence: 0.9,
        reason: '识别到稳定偏好',
      });
    }
  }

  const identity =
    text.match(/(?:我叫|我的名字是)\s*([^，。,.；;\n]{1,80})/u) ??
    text.match(/(?:my\s+name\s+is)\s+([^,.\n]{1,80})/iu);
  if (identity?.[1]) {
    const value = cleanCandidate(identity[1]);
    if (value.length >= 1 && value.length <= 80) {
      ops.push({
        action: 'upsert',
        key: 'identity',
        content: `用户的名字：${value}`,
        kind: 'identity',
        confidence: 0.94,
        reason: '识别到用户身份信息',
      });
    }
  }

  const workContext =
    text.match(/(?:我目前负责|我在做|我的工作是|我正在负责)\s*([^。！？!?；;\n]{3,120})/u) ??
    text.match(/(?:i\s+work\s+on|i\s+am\s+working\s+on)\s+([^.!?\n]{3,120})/iu);
  if (workContext?.[1]) {
    const value = cleanCandidate(workContext[1]);
    if (value.length >= 3) {
      ops.push({
        action: 'upsert',
        key: 'work_context',
        content: `用户的工作上下文：${value}`,
        kind: 'work_context',
        confidence: 0.88,
        reason: '识别到持续工作上下文',
      });
    }
  }

  const instruction =
    text.match(/(?:以后|后续|今后)(?:请|都|要)?\s*([^。！？!?；;\n]{3,160})/u) ??
    text.match(/(?:from\s+now\s+on|going\s+forward),?\s*([^.!?\n]{3,160})/iu);
  if (instruction?.[1]) {
    const value = cleanCandidate(instruction[1]);
    if (value.length >= 3) {
      ops.push({
        action: 'upsert',
        key: `instruction_${shortHash(value)}`,
        content: `用户的长期要求：${value}`,
        kind: 'instruction',
        confidence: 0.86,
        reason: '识别到持续工作要求',
      });
    }
  }

  return ops;
}
