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

/** 明显属于口令、密钥或证件号的内容不进入长期记忆（覆盖常见多语言写法）。 */
export function containsSensitiveMemory(text: string): boolean {
  return /(?:api[\s_-]?key|access[\s_-]?token|secret|password|passwd|bearer\s+\S+|sk-[a-z0-9]{10,}|ghp_[a-z0-9]{10,}|密码|口令|验证码|私钥|身份证号?|银行卡|信用卡|护照号?|contraseña|mot de passe|passwort|パスワード|비밀번호|пароль|senha|wachtwoord|كلمة المرور|पासवर्ड)/iu.test(
    text,
  );
}

const MULTILINGUAL_PREFERENCE_CUE =
  /(?:喜欢|偏好|习惯|prefer|like|love|dislike|hate|préfère|prefere|aime|préférence|prefiero|me gusta|me encanta|suelo|normalmente|prefiere|prefiro|gosto|preferisco|mi piace|bevorzuge|mag|normalerweise|предпочитаю|нравится|люблю|обычно|好き|好む|普段|좋아|선호|보통|أحب|أفضل|عادة|पसंद|पसंदीदा)/iu;
const TRANSIENT_SENTENCE =
  /(?:this|that|your)\s+(?:answer|response|result|version|table|format)|(?:esta|esa)\s+(?:respuesta|tabla|formato)|cette\s+(?:réponse|table|format)|diese\s+(?:Antwort|Tabelle|Format)|这个回答|那个回答|本次回答|这个方案|这次方案|这个结果|この回答|この案|이 답변|이 결과|этот ответ|эта таблица|эту схему/iu;

function isTransientPreferenceTarget(target: string): boolean {
  return /^(?:这|那|此|刚才|本次|当前|这个|那个|你这|this|that|the current|current)\s*(?:回答|方案|结果|版本|说法|内容|answer|response|result|version|approach)?/iu.test(
    target,
  );
}

/**
 * 规则式记忆提炼（与模型提炼结果合并，避免小模型漏掉或误判直接事实）。
 * 不要求用户说出“记住”：会从自然偏好、身份、项目上下文和长期要求中提取。
 * 规则重点覆盖中英文的明确表达；其他语言主要由模型提炼，再由检索层做多语言匹配。
 */
export function extractByRules(userText: string): MemoryOp[] {
  const text = userText.trim();
  if (!text || containsSensitiveMemory(text)) return [];

  const ops: MemoryOp[] = [];
  const seen = new Set<string>();
  const add = (op: MemoryOp): void => {
    if (containsSensitiveMemory(op.content)) return;
    const sig = `${op.kind}:${op.content.toLowerCase()}`;
    if (seen.has(sig)) return;
    seen.add(sig);
    ops.push(op);
  };

  // 1. 明确要求“记住”的内容作为保底笔记；多语言常见显式表达。
  const explicit =
    text.match(/(?:请)?(?:记住|牢记|记一下|以后记得|请保留)\s*[：:，,]?\s*(.+)$/u) ??
    text.match(/(?:remember(?: that)?|keep in mind(?: that)?|please remember(?: that)?|note that)\s*[,:-]?\s*(.+)$/iu) ??
    text.match(/(?:覚えておいて|覚えて|기억해줘|기억해)\s*[：:、,]?\s*(.+)$/u) ??
    text.match(/(?:recuerda que|souviens-toi que|merke dir|lembre-se de|ricorda che)\s*[,:-]?\s*(.+)$/iu);
  const explicitContent = explicit?.[1] ? cleanCandidate(explicit[1]) : '';
  const explicitNote: MemoryOp | null =
    explicitContent.length >= 2
      ? {
          action: 'upsert',
          key: `note_${shortHash(explicitContent)}`,
          content: explicitContent,
          kind: 'note',
          confidence: 0.98,
          reason: '用户明确要求记住',
        }
      : null;

  // 2a. 中文自然偏好：我平时喜欢… / 我不太喜欢… / 用户偏好…
  const preferenceRule =
    /(?:(?:我|用户)\s*(平时|通常|一般|一直|总是|向来|个人)?|(?:^|[，,。；;\s])(平时|通常|一般|一直|总是|向来))\s*(更|比较|很|不太|不)?\s*(喜欢|偏好|习惯(?:于)?|倾向于|讨厌|反感)\s*(?:[:：]\s*)?([^，,。.!！?？;；\n]{2,100})/gu;
  for (const match of text.matchAll(preferenceRule)) {
    const timeWord = match[1] ?? match[2] ?? '';
    const qualifier = match[3] ?? '';
    const verb = match[4] ?? '';
    const target = cleanCandidate(match[5] ?? '');
    if (target.length < 2 || isTransientPreferenceTarget(target)) continue;
    const value = `${timeWord}${qualifier}${verb}${target}`;
    add({
      action: 'upsert',
      key: `preference_${shortHash(value)}`,
      content: `用户${value}`,
      kind: 'preference',
      confidence: 0.9,
      reason: '识别到稳定的个人偏好',
    });
  }

  // 2b. English natural preferences: I usually prefer… / I don't like…
  const englishPreferenceRule =
    /\b(?:i|we)\s+(?:(usually|generally|normally|always|personally|really)\s+)?(?:(do not|don't)\s+)?(prefer|like|love|dislike|hate|tend to|am used to)\s+([^.!?;\n]{2,180})/giu;
  const verbForms: Record<string, { base: string; third: string }> = {
    prefer: { base: 'prefer', third: 'prefers' },
    like: { base: 'like', third: 'likes' },
    love: { base: 'love', third: 'loves' },
    dislike: { base: 'dislike', third: 'dislikes' },
    hate: { base: 'hate', third: 'hates' },
    'tend to': { base: 'tend to', third: 'tends to' },
    'am used to': { base: 'be used to', third: 'is used to' },
  };
  for (const match of text.matchAll(englishPreferenceRule)) {
    const timeWord = match[1] ?? '';
    const negative = Boolean(match[2]);
    const verb = (match[3] ?? '').toLowerCase();
    const target = cleanCandidate(match[4] ?? '');
    if (target.length < 2 || isTransientPreferenceTarget(target)) continue;
    const forms = verbForms[verb] ?? { base: verb, third: `${verb}s` };
    const predicate = negative ? `does not ${forms.base}` : forms.third;
    const content = `User ${timeWord ? `${timeWord} ` : ''}${predicate} ${target}`;
    add({
      action: 'upsert',
      key: `preference_${shortHash(content)}`,
      content,
      kind: 'preference',
      confidence: 0.9,
      reason: '识别到稳定的个人偏好',
    });
  }

  // 3. 身份与角色（中文 + English）
  const name = text.match(/(?:我叫|我的名字是|我是叫)\s*([^，,。.!！?？;；\n]{1,40})/u)?.[1];
  if (name) {
    const value = cleanCandidate(name);
    if (value.length >= 1) {
      add({
        action: 'upsert',
        key: 'identity_name',
        content: `用户的名字：${value}`,
        kind: 'identity',
        confidence: 0.96,
        reason: '识别到用户姓名',
      });
    }
  }
  const role = text.match(
    /(?:我(?:是)?一名|我的职业是|我的角色是|我是做)\s*([^，,。.!！?？;；\n]{2,80})/u,
  )?.[1];
  if (role) {
    const value = cleanCandidate(role);
    if (value.length >= 2) {
      add({
        action: 'upsert',
        key: `identity_role_${shortHash(value)}`,
        content: `用户的身份 / 职业：${value}`,
        kind: 'identity',
        confidence: 0.94,
        reason: '识别到用户身份或职业',
      });
    }
  }
  const englishName = text.match(/\bmy name is\s+([^,.;!\n]{1,80})/i)?.[1];
  if (englishName) {
    const value = cleanCandidate(englishName);
    if (value.length >= 1) {
      add({
        action: 'upsert',
        key: 'identity_name',
        content: `User's name is ${value}`,
        kind: 'identity',
        confidence: 0.96,
        reason: '识别到用户姓名',
      });
    }
  }
  const englishRole = text.match(/\b(?:i am|i'm)\s+((?:a|an)\s+[^,.;!\n]{2,100})|\bi work as\s+([^,.;!\n]{2,100})/i);
  if (englishRole) {
    const articleRole = englishRole[1] ? cleanCandidate(englishRole[1]) : '';
    const workRole = englishRole[2] ? cleanCandidate(englishRole[2]) : '';
    const content = articleRole ? `User is ${articleRole}` : `User works as ${workRole}`;
    add({
      action: 'upsert',
      key: `identity_role_${shortHash(content)}`,
      content,
      kind: 'identity',
      confidence: 0.94,
      reason: '识别到用户身份或职业',
    });
  }

  // 4. 长期项目、团队和工作上下文（中文）
  const workPatterns = [
    /(?:我|我们)(?:目前|现在|最近|正在|在)?\s*(?:负责|做|开发|维护|参与)\s*(?:一个|一款|一套|这个|那个)?\s*([^，,。.!！?？;；\n]{3,120})/u,
    /(?:我的项目|我们的项目|我的团队|我们的团队|我们团队|我们项目组)\s*(?:叫|是|主要|在|负责|用|使用|采用)?\s*([^，,。.!！?？;；\n]{2,120})/u,
    /(?:我|我们)(?:主要|平时|通常|一般|一直)\s*(?:用|使用|采用)\s*([^，,。.!！?？;；\n]{2,100})/u,
  ];
  for (const pattern of workPatterns) {
    const valueRaw = text.match(pattern)?.[1];
    if (!valueRaw) continue;
    const value = cleanCandidate(valueRaw).replace(/^(?:叫|叫做|名为)\s*/u, '');
    if (value.length < 2) continue;
    add({
      action: 'upsert',
      key: `work_context_${shortHash(value)}`,
      content: `用户的工作 / 项目上下文：${value}`,
      kind: 'work_context',
      confidence: 0.88,
      reason: '识别到持续的项目或工作上下文',
    });
  }

  // 4b. English work context
  const englishWorkPatterns: Array<{ pattern: RegExp; label: string }> = [
    {
      pattern:
        /\b(?:i am|i'm|we are|we're)\s+(?:working on|building|developing|maintaining|leading)\s+([^.!?;\n]{2,160})/i,
      label: "User's work/project",
    },
    {
      pattern:
        /\b(?:my (?:project|team|company|role|job) is|our team (?:uses|is building|works on))\s+([^.!?;\n]{2,160})/i,
      label: "User's work/project",
    },
    {
      pattern: /\bi\s+(?:mainly|usually|primarily|mostly)\s+use\s+([^.!?;\n]{2,160})/i,
      label: "User's tech stack / tools",
    },
  ];
  for (const { pattern, label } of englishWorkPatterns) {
    const raw = text.match(pattern)?.[1];
    if (!raw) continue;
    const value = cleanCandidate(raw);
    if (value.length < 2) continue;
    const content = `${label}: ${value}`;
    add({
      action: 'upsert',
      key: `work_context_${shortHash(content)}`,
      content,
      kind: 'work_context',
      confidence: 0.88,
      reason: '识别到持续的项目或工作上下文',
    });
  }

  // 5. 长期要求：中文 + English
  const instructionPatterns = [
    /(?:以后|后续|今后|从今以后)\s*(?:请|都|要)?\s*([^。！？!?；;\n]{3,160})/u,
    /(?:每次|始终|默认|一律)\s*(?:都|要)?\s*([^。！？!?；;\n]{3,160})/u,
    /^\s*(?:(?:from now on|going forward|by default)\s*,?\s*|(?:please\s+)?(?:always|never)\s+)([^.!?\n]{3,200})/iu,
  ];
  const instructionValues: string[] = [];
  for (const pattern of instructionPatterns) {
    const match = text.match(pattern);
    const value = match?.[1] ? cleanCandidate(match[1]) : '';
    if (value.length >= 3 && !instructionValues.includes(value)) instructionValues.push(value);
  }
  for (const value of instructionValues) {
    const isEnglish = /^[A-Za-z0-9\s\p{P}]+$/u.test(value);
    add({
      action: 'upsert',
      key: `instruction_${shortHash(value)}`,
      content: isEnglish ? `User's standing instruction: ${value}` : `用户的长期要求：${value}`,
      kind: 'instruction',
      confidence: 0.9,
      reason: '识别到持续的长期要求',
    });
  }

  // 6. 其他语言的明确偏好表达：模型未识别出来时，至少保留原文偏好，不强制翻成中文。
  if (
    ops.length === 0 &&
    text.length >= 6 &&
    text.length <= 240 &&
    !/[?？]/u.test(text) &&
    MULTILINGUAL_PREFERENCE_CUE.test(text) &&
    !TRANSIENT_SENTENCE.test(text)
  ) {
    add({
      action: 'upsert',
      key: `preference_${shortHash(text)}`,
      content: text,
      kind: 'preference',
      confidence: 0.82,
      reason: '识别到多语言偏好表达',
    });
  }

  // 明确“记住我偏好…”等表达已经有更结构化的记忆时，不再重复写一条泛化笔记。
  if (explicitNote && ops.length === 0) add(explicitNote);

  return ops.slice(0, 6);
}
