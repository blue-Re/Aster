import type { MemoryKind } from '@agent-harness/contracts';
import type { ChatProvider } from '../../providers/types.js';
import type { MemoryOp } from './rules.js';

const ALLOWED_KINDS: MemoryKind[] = ['preference', 'identity', 'work_context', 'instruction', 'fact', 'note'];

const EXTRACTION_SYSTEM_PROMPT = [
  '你是记忆整理器。从「最新对话」中提炼值得长期记住的用户信息，只输出 JSON 数组，不要输出任何其他文字。',
  '允许的 kind：preference（偏好）、identity（身份）、work_context（工作上下文）、instruction（用户对助手的长期工作要求）、fact（关于用户的稳定事实）、note（其他值得长期记住的内容）。',
  '输出格式：',
  '[{"action":"upsert","key":"英文蛇形键名","content":"自包含的中文陈述","kind":"preference","confidence":0.9,"reason":"为什么值得记"}]',
  '规则：',
  '- 最多 3 条；没有值得记的内容就输出 []。',
  '- 只记用户本人的、跨对话仍然成立的信息；闲聊、一次性任务、对当前问题的临时要求都不要记。',
  '- 如果新信息取代了「已有记忆」中的某条，先输出 {"action":"archive","key":"已有记忆的key"}，再输出新的 upsert。',
  '- content 用中文、第三人称、脱离对话也能看懂（例如「用户偏好用中文回复」）。',
].join('\n');

/** 从模型输出里宽容地提取 JSON 数组 */
export function parseMemoryOps(raw: string): MemoryOp[] | null {
  if (!raw) return null;
  let text = raw.trim();
  // 去掉代码围栏
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start === -1 || end === -1 || end <= start) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;

  const ops: MemoryOp[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const action = record.action === 'archive' ? 'archive' : 'upsert';
    const key = typeof record.key === 'string' ? record.key.trim().slice(0, 120) : '';
    if (!key || !/^[a-zA-Z0-9_\-.]{1,120}$/.test(key)) continue;

    if (action === 'archive') {
      ops.push({ action: 'archive', key, content: '', kind: 'fact', confidence: 0, reason: '被新信息取代' });
      continue;
    }

    const content = typeof record.content === 'string' ? record.content.trim().slice(0, 2000) : '';
    if (content.length < 2) continue;
    const kind = ALLOWED_KINDS.includes(record.kind as MemoryKind) ? (record.kind as MemoryKind) : 'fact';
    const confidenceRaw = Number(record.confidence);
    const confidence = Number.isFinite(confidenceRaw)
      ? Math.min(1, Math.max(0.3, confidenceRaw))
      : 0.8;
    const reason = typeof record.reason === 'string' ? record.reason.trim().slice(0, 200) : '';
    ops.push({ action: 'upsert', key, content, kind, confidence, reason });
  }

  // 最多 3 条 upsert
  let upserts = 0;
  return ops.filter((op) => {
    if (op.action !== 'upsert') return true;
    upserts += 1;
    return upserts <= 3;
  });
}

export async function extractMemoriesWithModel(
  provider: ChatProvider,
  modelName: string,
  params: {
    userText: string;
    assistantText: string;
    existing: Array<{ key: string; content: string }>;
    signal?: AbortSignal;
  },
): Promise<MemoryOp[] | null> {
  const existingBlock = params.existing.length
    ? params.existing.map((item) => `- ${item.key}: ${item.content}`).join('\n')
    : '（无）';

  const userContent = [
    `已有记忆：\n${existingBlock}`,
    '',
    '最新对话：',
    `用户：${params.userText.slice(0, 4000)}`,
    `助手：${params.assistantText.slice(0, 4000)}`,
  ].join('\n');

  try {
    const completion = await provider.complete(
      {
        model: modelName,
        messages: [
          { role: 'system', content: EXTRACTION_SYSTEM_PROMPT },
          { role: 'user', content: userContent },
        ],
        temperature: 0.1,
        maxTokens: 600,
      },
      params.signal,
    );
    return parseMemoryOps(completion.content);
  } catch {
    return null;
  }
}
