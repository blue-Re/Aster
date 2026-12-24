import type { MemoryKind } from '@agent-harness/contracts';
import type { ChatProvider } from '../../providers/types.js';
import { jaccardSimilarity, tokenSet } from '../../retrieval/tokenize.js';
import { containsSensitiveMemory, type MemoryOp } from './rules.js';

const ALLOWED_KINDS: MemoryKind[] = ['preference', 'identity', 'work_context', 'instruction', 'fact', 'note'];

const KIND_ALIASES: Record<string, MemoryKind> = {
  preference: 'preference',
  prefer: 'preference',
  '偏好': 'preference',
  '喜好': 'preference',
  '习惯': 'preference',
  identity: 'identity',
  profile: 'identity',
  '身份': 'identity',
  '背景': 'identity',
  work_context: 'work_context',
  'work context': 'work_context',
  '工作上下文': 'work_context',
  project: 'work_context',
  '项目': 'work_context',
  '工作': 'work_context',
  instruction: 'instruction',
  rule: 'instruction',
  '长期要求': 'instruction',
  '要求': 'instruction',
  '指令': 'instruction',
  fact: 'fact',
  '事实': 'fact',
  note: 'note',
  '笔记': 'note',
  '其他': 'note',
};

const EXTRACTION_SYSTEM_PROMPT = [
  '你是长期记忆整理器 / long-term memory curator。每次普通对话后，自动判断用户是否透露了值得跨对话保留的信息；用户不需要说“记住”。',
  'The user may speak ANY language. Detect durable information in any language; do not require Chinese or a specific phrase such as “remember”.',
  '只输出 JSON 数组，不要输出任何其他文字。Each item must contain exactly these fields: action, key, content, kind, confidence, reason.',
  '- action: "upsert" for a new/updated memory; "archive" for an old memory that is explicitly replaced.',
  '- key: short ASCII identifier; content-addressed dedup is applied by the host.',
  '- content: a self-contained third-person statement in the SAME LANGUAGE as the user’s latest message (keep proper nouns unchanged); never translate everything to Chinese.',
  '- kind: one of preference, identity, work_context, instruction, fact, note.',
  '- confidence: a number from 0 to 1.',
  '- reason: a short explanation in any language.',
  'Record: stable preferences and communication style, identity/background, ongoing projects/roles/tech stack, standing instructions, and facts likely to stay useful for more than a week.',
  'Extract natural statements too, without requiring keywords. For example, “I prefer short paragraphs” or “我不太喜欢表格” expresses a stable preference.',
  'Do NOT record: one-off tasks, concrete commands to the assistant (delete a file, run tests, edit code, look something up), temporary requests for the current answer, small talk or transient emotions, the assistant’s own claims, or secrets such as passwords, API keys, tokens, or ID numbers.',
  'Only record an operational preference as instruction when the user signals a lasting rule such as “from now on”, “always”, “by default”, “以后”, “每次” or their equivalents in another language.',
  'Quality bar: would this still be useful in a new conversation seven days later? If not, output []. Up to 3 items.',
  'Recent conversation is context only. Record only information directly present or explicitly reinforced in the latest user message; do not re-record old turns or assistant actions.',
  'If new information explicitly replaces an existing memory, first output an archive object containing that existing key, then the new upsert.',
].join('\n');

function shortHash(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) {
    hash = (((hash << 5) + hash) ^ text.charCodeAt(i)) >>> 0;
  }
  return hash.toString(36);
}

function normalizeKind(raw: unknown): MemoryKind {
  if (typeof raw !== 'string') return 'fact';
  const key = raw.trim().toLowerCase();
  return KIND_ALIASES[key] ?? (ALLOWED_KINDS.includes(raw as MemoryKind) ? (raw as MemoryKind) : 'fact');
}

const ENGLISH_THIRD_PERSON: Record<string, string> = {
  prefer: 'prefers',
  like: 'likes',
  love: 'loves',
  dislike: 'dislikes',
  hate: 'hates',
};

function toThirdPerson(content: string): string {
  let out = content.trim().replace(/^我(?!们)/u, '用户');
  out = out.replace(
    /^I\s+(?:(usually|generally|normally|always|often)\s+)?(prefer|like|love|dislike|hate)\b/i,
    (_match, adverb: string | undefined, verb: string) =>
      `The user ${adverb ? `${adverb.toLowerCase()} ` : ''}${ENGLISH_THIRD_PERSON[verb.toLowerCase()] ?? `${verb}s`}`,
  );
  out = out.replace(/^I\s+am\s+(a|an)\b/i, 'The user is $1');
  out = out.replace(/^I\s+am\s+working\s+on\b/i, 'The user is working on');
  out = out.replace(/^I\s+work\b/i, 'The user works');
  out = out.replace(/^I\s+live\b/i, 'The user lives');
  out = out.replace(/^My\s+/i, "The user's ");
  out = out.replace(/^Je\s+préfère\b/i, "L'utilisateur préfère");
  out = out.replace(/^J'aime\b/i, "L'utilisateur aime");
  out = out.replace(/^Je\s+travaille\b/i, "L'utilisateur travaille");
  out = out.replace(/^Je\s+suis\b/i, "L'utilisateur est");
  out = out.replace(/^Mon\s+/i, "Le projet de l'utilisateur ");
  out = out.replace(/^Me\s+gusta\b/i, 'Al usuario le gusta');
  out = out.replace(/^Prefiero\b/i, 'El usuario prefiere');
  out = out.replace(/^Soy\b/i, 'El usuario es');
  out = out.replace(/^Trabajo\b/i, 'El usuario trabaja');
  return out;
}

function isValidKey(key: string): boolean {
  return /^[a-z0-9][a-z0-9_.-]{0,119}$/i.test(key);
}

function deriveKey(kind: MemoryKind, content: string, usedKeys: Set<string>): string {
  // 内容寻址 key：即使小模型反复返回 work_context / instruction_1 等泛化 key，也不会互相覆盖。
  let fallback = `${kind}_${shortHash(content)}`;
  let suffix = 2;
  while (usedKeys.has(fallback)) {
    fallback = `${kind}_${shortHash(content)}_${suffix}`;
    suffix += 1;
  }
  usedKeys.add(fallback);
  return fallback;
}

function toRawArray(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  for (const field of ['items', 'memories', 'ops', 'operations', 'results']) {
    if (Array.isArray(record[field])) return record[field] as unknown[];
  }
  if (typeof record.content === 'string' || typeof record.text === 'string') return [record];
  return null;
}

/** 从模型输出里宽容地提取记忆操作：不因 key 格式或外层包装丢掉有效内容。 */
export function parseMemoryOps(raw: string): MemoryOp[] | null {
  if (!raw) return null;
  let text = raw.trim();
  // 去掉推理模型可能带出的思考块和代码围栏
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');

  let parsed: unknown;
  const arrayStart = text.indexOf('[');
  const arrayEnd = text.lastIndexOf(']');
  const objectStart = text.indexOf('{');
  const objectEnd = text.lastIndexOf('}');
  try {
    if (arrayStart !== -1 && arrayEnd > arrayStart) {
      parsed = JSON.parse(text.slice(arrayStart, arrayEnd + 1));
    } else if (objectStart !== -1 && objectEnd > objectStart) {
      parsed = JSON.parse(text.slice(objectStart, objectEnd + 1));
    } else {
      return null;
    }
  } catch {
    return null;
  }

  const list = toRawArray(parsed);
  if (!list) return null;

  const ops: MemoryOp[] = [];
  const usedKeys = new Set<string>();
  const seenContent = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const action = record.action === 'archive' ? 'archive' : 'upsert';
    if (action === 'archive') {
      const key = typeof record.key === 'string' ? record.key.trim() : '';
      if (!isValidKey(key)) continue;
      ops.push({ action: 'archive', key, content: '', kind: 'fact', confidence: 0, reason: '被新信息取代' });
      continue;
    }

    const rawContent =
      typeof record.content === 'string'
        ? record.content
        : typeof record.text === 'string'
          ? record.text
          : typeof record.memory === 'string'
            ? record.memory
            : '';
    const content = toThirdPerson(rawContent.replace(/\s+/g, ' ').slice(0, 2000));
    if (content.length < 2 || containsSensitiveMemory(content)) continue;

    const kind = normalizeKind(record.kind ?? record.type);
    const sig = `${kind}:${content.toLowerCase()}`;
    if (seenContent.has(sig)) continue;
    seenContent.add(sig);

    const key = deriveKey(kind, content, usedKeys);
    const confidenceRaw = Number(record.confidence ?? record.score ?? 0.8);
    const confidence = Number.isFinite(confidenceRaw)
      ? Math.min(0.95, Math.max(0.3, confidenceRaw))
      : 0.8;
    const reason = typeof record.reason === 'string' ? record.reason.trim().slice(0, 200) : '';
    ops.push({ action: 'upsert', key, content, kind, confidence, reason });
  }

  // 最多保留 3 条 upsert（archive 不计）
  let upserts = 0;
  return ops.filter((op) => {
    if (op.action !== 'upsert') return true;
    upserts += 1;
    return upserts <= 3;
  });
}

const STRONG_DURABLE_CUES = [
  '记住', '平时', '通常', '一般', '经常', '总是', '一直', '向来', '习惯', '偏好', '喜欢', '不喜欢', '讨厌', '反感',
  '以后', '后续', '今后', '每次', '始终', '默认', '一律', '我叫', '名字是', '我的职业', '我的角色', '我在做', '正在做', '在做',
  '正在开发', '在开发', '负责', '维护', '住在', '来自',
  'remember', 'prefer', 'usually', 'always', 'habit', 'from now on', 'going forward', 'my name is', 'i work',
  'i live', 'frequently', 'i am a', 'i am an', "i'm a", "i'm an",
  'recuerda', 'prefiero', 'me gusta', 'normalmente', 'siempre', 'suelo', 'acostumbro',
  'souviens-toi', 'préfère', 'prefere', "j'aime", 'généralement', 'toujours', 'habitude',
  'merke dir', 'bevorzuge', 'normalerweise', 'immer', 'gewöhnlich',
  'prefiro', 'gosto', 'normalmente', 'sempre', 'preferisco', 'mi piace', 'di solito',
  '好き', '嫌い', '普段', 'いつも', 'たいてい', '覚えて', '기억해', '좋아', '싫어', '보통', '항상', '평소',
  'предпочитаю', 'нравится', 'обычно', 'всегда', 'запомни', 'أفضل', 'أحب', 'عادة', 'دائما', 'تذكر',
  'पसंद', 'हमेशा', 'आमतौर', 'याद रख',
];
const BROAD_DURABLE_CUES = [
  ...STRONG_DURABLE_CUES,
  '项目', '团队', '技术栈', '我用', '我使用', '我会', '熟悉', '擅长', 'my project', 'my team', 'tech stack',
  'my job', 'my role', 'i am working', 'i am building', 'i work as', 'mon projet', 'mein projekt', 'mi proyecto',
  '私の仕事', '내 프로젝트', 'проект',
];
const BROAD_DURABLE_CUE = new RegExp(BROAD_DURABLE_CUES.join('|'), 'iu');
const STRONG_DURABLE_CUE = new RegExp(STRONG_DURABLE_CUES.join('|'), 'iu');
const PREFERENCE_CUE =
  /(?:喜欢|偏好|习惯|不太喜欢|讨厌|反感|喜欢用|prefer|like|love|dislike|hate|tend to|used to|préfère|prefere|j'aime|aime|préférence|prefiero|me gusta|gusta|prefiere|preferisco|mi piace|prefiro|gosto|bevorzuge|mag|предпочитаю|нравится|люблю|好き|好む|좋아|선호|أحب|أفضل|पसंद)/iu;
const INSTRUCTION_CUE =
  /(?:以后|后续|今后|每次|始终|默认|一律|from now on|going forward|by default|always|never|désormais|à partir de maintenant|toujours|a partir de ahora|siempre|ab jetzt|immer|d'ora in poi|sempre|теперь всегда|всегда|今後|いつも|앞으로|항상|من الآن|دائما|अब से|हमेशा)/iu;
const IDENTITY_CUE =
  /(?:我叫|名字是|我的职业|我的角色|我是做|my name is|i am a|i am an|i work as|je m'appelle|je suis|me llamo|soy|ich heiße|ich bin|mi chiamo|меня зовут|я работаю|私の名前|私は|제 이름|저는|اسمي|أنا|मेरा नाम|मैं)/iu;
const WORK_CUE =
  /(?:我在做|正在做|在做|项目|团队|负责|维护|技术栈|working on|building|developing|maintaining|my project|my team|our team|tech stack|je travaille sur|mon projet|mon équipe|trabajo en|mi proyecto|mi equipo|arbeite an|mein projekt|mein team|lavoro su|il mio progetto|работаю над|мой проект|プロジェクト|開発|팀|프로젝트|개발|مشروع|فريق|प्रोजेक्ट|टीम)/iu;

const EPHEMERAL_CUE =
  /(?:tired|sleepy|hungry|sick|busy|stressed|bored|today|right now|this time|有点累|很累|累了|饿了|困了|今天先|现在先|疲れ|眠い|お腹|오늘|피곤|배고|fatigué|fatiguée|triste|cansado|cansada|müde|muede|устал|устала|حزين|متعب|थका|आज)/iu;
const REPLACEMENT_CUE =
  /(?:改成|改为|换成|变为|不再是|现在已经|现在改成|以后不再|别再|不要再用|更新为|更正为|改成不|correct(?:ion)?|change(?:d)? to|no longer|instead of|ya no|au lieu de|nicht mehr|statt|もう使わない|이제.*않|더 이상)/iu;
const ONE_OFF_COMMAND =
  /^(?:请\s*)?(?:帮我|帮忙|把|将|给(?:我)?|删掉?|删除|新建|创建|修改|改一下|运行|执行|打开|关闭|查一下|查查|看看|搜索|写一(?:个|份)|生成|整理|总结|继续|重新|计算|please\s+)?(?:help me\s+)?(?:delete|remove|create|write|run|open|search|find|show|list|fix|update|calculate|continue|retry)\b|^(?:请\s*)?(?:帮我|帮忙|把|将|给(?:我)?|删掉?|删除|新建|创建|修改|改一下|运行|执行|打开|关闭|查一下|查查|看看|搜索|写一(?:个|份)|生成|整理|总结|继续|重新|计算)/iu;

const GROUNDING_STOP_TOKENS = new Set([
  '用户',
  '正在',
  '希望',
  '包括',
  '然后',
  'user',
  'users',
  'the',
  'a',
  'an',
  'is',
  'are',
  'of',
  'to',
  'and',
  'in',
  'on',
  'for',
  'with',
  'prefers',
  'prefer',
  'likes',
  'like',
]);

function sharedTokenCount(a: string, b: string): number {
  const left = tokenSet(a);
  const right = tokenSet(b);
  let shared = 0;
  for (const token of left) {
    if (right.has(token) && (token.length >= 2 || /\p{L}/u.test(token))) shared += 1;
  }
  return shared;
}

/** 模型概括的内容至少要有一定比例能在“本轮用户输入”中找到依据，避免把最近对话或示例抄成新记忆。 */
function contentCoverage(content: string, userText: string): number {
  const left = [...tokenSet(content)].filter(
    (token) => !GROUNDING_STOP_TOKENS.has(token) && (token.length >= 2 || /\p{L}/u.test(token)),
  );
  if (left.length === 0) return 0;
  const right = tokenSet(userText);
  const shared = left.filter((token) => right.has(token)).length;
  return shared / left.length;
}

function similarMemoryContent(a: string, b: string, sameKind: boolean): boolean {
  const similarity = jaccardSimilarity(tokenSet(a), tokenSet(b));
  return similarity >= 0.33 || (sameKind && sharedTokenCount(a, b) >= 2);
}

function isGroundedModelOp(op: MemoryOp, userText: string): boolean {
  if (op.action === 'archive') return true;
  if (op.confidence < 0.65 || containsSensitiveMemory(op.content)) return false;
  const coverage = contentCoverage(op.content, userText);
  if (coverage < 0.3) return false;
  const command = ONE_OFF_COMMAND.test(userText.trim());
  if (command && !STRONG_DURABLE_CUE.test(userText)) return false;
  if (BROAD_DURABLE_CUE.test(userText)) return true;
  // 未覆盖到的小语种：依赖模型判断 + 高置信 + 最新输入的强证据；明显临时情绪仍拒绝。
  if (EPHEMERAL_CUE.test(userText)) return false;
  if (op.kind === 'instruction' && coverage < 0.55) return false;
  return op.confidence >= 0.75 && coverage >= 0.5;
}

function inferModelKind(op: MemoryOp, userText: string): MemoryOp {
  if (op.action !== 'upsert') return op;
  let inferred: MemoryKind | null = null;
  if (INSTRUCTION_CUE.test(userText)) inferred = 'instruction';
  else if (PREFERENCE_CUE.test(userText)) inferred = 'preference';
  else if (IDENTITY_CUE.test(userText)) inferred = 'identity';
  else if (WORK_CUE.test(userText)) inferred = 'work_context';
  if (!inferred || inferred === op.kind) return op;
  return { ...op, kind: inferred, key: `${inferred}_${shortHash(op.content)}` };
}

/**
 * 合并模型提炼与规则提炼：
 * - 模型负责理解自然表达和补充上下文细节；
 * - 规则负责稳定的直接事实；
 * - archive 只能针对模型实际看过的已有 key；
 * - 未经用户表达充分支持、一次性命令、低置信或敏感内容一律过滤，避免 3B 小模型把示例或临时任务写进记忆。
 */
export function mergeMemoryOps(
  userText: string,
  modelOps: MemoryOp[] | null,
  ruleOps: MemoryOp[],
  existingKeys: Set<string>,
): MemoryOp[] {
  const accepted: MemoryOp[] = [];
  for (const op of modelOps ?? []) {
    if (op.action === 'archive') {
      // 小模型很容易误归档；只有用户明确表达“改成 / 不再是 / 更新为”等替换语义时才允许。
      if (existingKeys.has(op.key) && REPLACEMENT_CUE.test(userText)) accepted.push(op);
      continue;
    }
    const normalized = inferModelKind(op, userText);
    if (isGroundedModelOp(normalized, userText)) accepted.push(normalized);
  }

  for (const ruleOp of ruleOps) {
    if (ruleOp.action !== 'upsert' || containsSensitiveMemory(ruleOp.content)) continue;
    const matchIndex = accepted.findIndex((candidate) => {
      if (candidate.action !== 'upsert') return false;
      return similarMemoryContent(candidate.content, ruleOp.content, candidate.kind === ruleOp.kind);
    });
    if (matchIndex === -1) {
      accepted.push(ruleOp);
      continue;
    }
    const existing = accepted[matchIndex]!;
    if (existing.kind !== ruleOp.kind) {
      // 规则对直接表达的分类更稳定；模型只在同一分类下保留其更完整的措辞和 key。
      if (jaccardSimilarity(tokenSet(existing.content), tokenSet(ruleOp.content)) >= 0.24) {
        accepted[matchIndex] = ruleOp;
      }
      continue;
    }
    if (ruleOp.content.length > existing.content.length + 12) {
      accepted[matchIndex] = ruleOp;
    }
  }

  const seenContent = new Set<string>();
  const deduped: MemoryOp[] = [];
  for (const op of accepted) {
    if (op.action === 'archive') {
      deduped.push(op);
      continue;
    }
    const sig = `${op.kind}:${op.content.replace(/\s+/g, ' ').trim().toLowerCase()}`;
    if (seenContent.has(sig)) continue;
    seenContent.add(sig);
    deduped.push(op);
  }
  return deduped;
}

export async function extractMemoriesWithModel(
  provider: ChatProvider,
  modelName: string,
  params: {
    userText: string;
    assistantText: string;
    recentConversation?: string;
    existing: Array<{ key: string; content: string; kind?: MemoryKind }>;
    signal?: AbortSignal;
  },
): Promise<MemoryOp[] | null> {
  const existingBlock = params.existing.length
    ? params.existing
        .map((item) => `- [${item.kind ?? 'fact'}] ${item.key}: ${item.content.slice(0, 240)}`)
        .join('\n')
    : '(none)';
  const recentBlock = params.recentConversation?.trim()
    ? params.recentConversation.trim().slice(0, 3000)
    : '(none)';

  const userContent = [
    `Existing memories:\n${existingBlock}`,
    '',
    'Recent conversation (context only; do not re-record old information):',
    recentBlock,
    '',
    'Latest message:',
    `User: ${params.userText.slice(0, 4000)}`,
    `Assistant: ${params.assistantText.slice(0, 4000)}`,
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
        maxTokens: 800,
      },
      params.signal,
    );
    return parseMemoryOps(completion.content);
  } catch {
    return null;
  }
}
