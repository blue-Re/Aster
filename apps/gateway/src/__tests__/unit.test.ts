import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { estimateTokens, estimateMessageTokens, truncateToTokens } from '../runtime/tokenizer.js';
import { jaccardSimilarity, tokenizeForSearch, tokenSet } from '../retrieval/tokenize.js';
import { bm25Rank } from '../retrieval/bm25.js';
import { evaluateExpression } from '../runtime/tools/calculator.js';
import { validateAgainstSchema } from '../runtime/tools/index.js';
import { chunkText } from '../services/knowledge/chunker.js';
import { migrate, openDatabase } from '@aster/db';
import { extractByRules } from '../services/memory/rules.js';
import { mergeMemoryOps, parseMemoryOps } from '../services/memory/extract.js';
import { MemoryService } from '../services/memory/service.js';
import { assembleContext, fitMessagesToBudget, type HistoryMessage } from '../services/context/assembler.js';
import type { ProviderMessage } from '../providers/types.js';
import { projectConfigDir } from '../runtime/project-config.js';

test('tokenizer：中文按字计、英文按 4 字符计，宁可高估', () => {
  assert.equal(estimateTokens(''), 0);
  const zh = estimateTokens('这是一个中文句子');
  assert.equal(zh, 8);
  const en = estimateTokens('hello world this is a test');
  assert.ok(en >= 4 && en <= 10, `english estimate ${en}`);
  // 混合
  assert.ok(estimateTokens('你好 hello') >= 3);
  // 消息开销
  assert.ok(estimateMessageTokens({ content: '你好' }) >= 6);
});

test('truncateToTokens：按预算截断且不超预算', () => {
  const text = '这是一段很长的中文文本'.repeat(50);
  const cut = truncateToTokens(text, 100);
  assert.ok(estimateTokens(cut) <= 100);
  assert.ok(cut.length > 50);
  assert.equal(truncateToTokens('短', 100), '短');
});

test('tokenizeForSearch：中文 bigram，多语言按词 / 脚本可用', () => {
  const tokens = tokenizeForSearch('用户偏好中文回答，uses TypeScript');
  assert.ok(tokens.includes('偏好'));
  assert.ok(tokens.includes('中文'));
  assert.ok(tokens.includes('typescript'));
  assert.ok(tokens.includes('uses'));
  // 单字 CJK 也能检索
  assert.deepEqual(tokenizeForSearch('好'), ['好']);
  // 中英混排会按脚本拆开
  assert.ok(tokenizeForSearch('Node和SQLite').includes('node'));
  assert.ok(tokenizeForSearch('Node和SQLite').includes('sqlite'));
  // 拉丁变音、西里尔、日韩、泰文都可生成可匹配 token
  assert.ok(tokenizeForSearch('Je préfère le café').includes('cafe'));
  assert.ok(tokenizeForSearch('Я предпочитаю краткие ответы').includes('предпочитаю'));
  assert.ok(tokenizeForSearch('日本語が好きです').includes('日本'));
  assert.ok(tokenizeForSearch('한국어를 좋아해요').includes('한국'));
  assert.ok(tokenizeForSearch('ฉันชอบคำตอบสั้น').length > 2);
});

test('jaccard：近重复检测', () => {
  const a = tokenSet('用户偏好用中文回答');
  const b = tokenSet('用户偏好用中文回答问题');
  const c = tokenSet('今天天气不错');
  assert.ok(jaccardSimilarity(a, b) > 0.6);
  assert.ok(jaccardSimilarity(a, c) < 0.1);
});

test('bm25：中文查询命中正确文档', () => {
  const docs = [
    { id: 'a', text: '上下文管理：为系统提示词、记忆、知识库和历史消息分配预算。' },
    { id: 'b', text: '用户偏好用中文回答，代码修改后需要给出验证结果。' },
    { id: 'c', text: '知识库文档会自动切块并在对话时召回。' },
  ];
  const hits = bm25Rank(docs, '用户的偏好是什么', 3);
  assert.ok(hits.length > 0);
  assert.equal(hits[0].id, 'b');

  const kbHits = bm25Rank(docs, '知识库 切块', 3);
  assert.equal(kbHits[0].id, 'c');

  assert.deepEqual(bm25Rank(docs, '', 3), []);
  assert.deepEqual(bm25Rank([], '任意查询', 3), []);

  const multilingual = [
    { id: 'en', text: 'User prefers concise answers' },
    { id: 'fr', text: 'Préfère des réponses concises' },
    { id: 'ja', text: '日本語の短い回答が好きです' },
    { id: 'ru', text: 'Я предпочитаю краткие ответы' },
  ];
  assert.equal(bm25Rank(multilingual, 'concise answers', 3)[0]?.id, 'en');
  assert.equal(bm25Rank(multilingual, 'prefere reponses concises', 3)[0]?.id, 'fr');
  assert.equal(bm25Rank(multilingual, '短い回答', 3)[0]?.id, 'ja');
  assert.equal(bm25Rank(multilingual, 'краткие ответы', 3)[0]?.id, 'ru');
});

test('calculator：运算优先级、括号、幂、错误处理', () => {
  assert.equal(evaluateExpression('1 + 2 * 3'), 7);
  assert.equal(evaluateExpression('(1 + 2) * 3'), 9);
  assert.equal(evaluateExpression('2 ^ 10'), 1024);
  assert.equal(evaluateExpression('128 * 42'), 5376);
  assert.equal(evaluateExpression('-5 + 10 % 3'), -4);
  assert.equal(evaluateExpression('2 ^ 3 ^ 2'), 512);
  assert.equal(evaluateExpression('1.5 * 2'), 3);
  assert.throws(() => evaluateExpression('1 / 0'), /除数/);
  assert.throws(() => evaluateExpression('alert(1)'), /只允许基础数学表达式/);
  assert.throws(() => evaluateExpression('1 +'), /不完整/);
  assert.throws(() => evaluateExpression('(1 + 2'), /括号/);
});

test('schema 校验：必填、类型、枚举', () => {
  const schema = {
    type: 'object',
    properties: {
      expression: { type: 'string' },
      count: { type: 'integer' },
      mode: { type: 'string', enum: ['a', 'b'] },
    },
    required: ['expression'],
  };
  assert.equal(validateAgainstSchema(schema, { expression: '1+1' }), null);
  assert.match(validateAgainstSchema(schema, {})!, /expression/);
  assert.match(validateAgainstSchema(schema, { expression: 42 })!, /字符串/);
  assert.match(validateAgainstSchema(schema, { expression: 'x', count: 1.5 })!, /整数/);
  assert.match(validateAgainstSchema(schema, { expression: 'x', mode: 'c' })!, /以下值之一/);
  assert.match(validateAgainstSchema(schema, 'not object')!, /对象/);
});

test('chunker：段落优先、超长按句切、带重叠', () => {
  const paragraphs = Array.from({ length: 6 }, (_, i) => `第${i + 1}段：${'这是一段测试内容。'.repeat(10)}`).join('\n\n');
  const chunks = chunkText(paragraphs, 200, 40);
  assert.ok(chunks.length >= 3);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 260, `chunk too long: ${chunk.length}`);
  }
  // 超长单句硬切
  const huge = '甲'.repeat(1000);
  const hardChunks = chunkText(huge, 300, 50);
  assert.ok(hardChunks.length >= 3);
  assert.ok(hardChunks.every((chunk) => chunk.length <= 300));
  // 空内容
  assert.deepEqual(chunkText('   '), []);
  // 短文档整块
  assert.deepEqual(chunkText('短文档。', 700, 80), ['短文档。']);
});

test('记忆规则：偏好、身份、明确要求，key 不因换说法而冲突', () => {
  const pref = extractByRules('我喜欢用中文回答问题');
  assert.equal(pref.length, 1);
  assert.equal(pref[0].kind, 'preference');
  assert.match(pref[0].content, /中文/);

  const pref2 = extractByRules('我偏好深色主题');
  assert.equal(pref2.length, 1);
  // 不同内容 → 不同 key（不再单槽位互相覆盖）
  assert.notEqual(pref[0].key, pref2[0].key);

  const same1 = extractByRules('记住我下周三要出差');
  const same2 = extractByRules('记住我下周三要出差');
  assert.equal(same1[0].key, same2[0].key);

  const identity = extractByRules('我叫张三，我在做数据平台项目');
  assert.ok(identity.some((op) => op.kind === 'identity'));
  assert.ok(identity.some((op) => op.kind === 'work_context'));

  const instruction = extractByRules('以后回答都要给出验证步骤');
  assert.ok(instruction.some((op) => op.kind === 'instruction'));

  assert.deepEqual(extractByRules('今天天气怎么样？'), []);
  assert.deepEqual(extractByRules('我喜欢这个回答'), []);

  // 无需“记住”等固定词，也能从自然表达中提取稳定信息
  const natural = extractByRules('我在做一个叫 Aster 的本地桌面工作台，平时喜欢先给结论再解释。');
  assert.ok(natural.some((op) => op.kind === 'work_context' && /Aster/.test(op.content)));
  assert.ok(natural.some((op) => op.kind === 'preference' && /先给结论/.test(op.content)));
  const informal = extractByRules('我不太喜欢表格，尽量用短段落说。');
  assert.ok(informal.some((op) => op.kind === 'preference' && /不太喜欢表格/.test(op.content)));

  // 英文自然表达同样可由规则兜底
  const englishPref = extractByRules('I usually prefer concise answers.');
  assert.ok(englishPref.some((op) => op.kind === 'preference' && /concise answers/.test(op.content)));
  const englishIdentity = extractByRules('My name is Alice and I am a software engineer.');
  assert.ok(englishIdentity.some((op) => op.kind === 'identity' && /Alice|software engineer/.test(op.content)));
  const englishInstruction = extractByRules('From now on, always answer in bullet points.');
  assert.ok(englishInstruction.some((op) => op.kind === 'instruction' && /bullet points/.test(op.content)));

  // 一次性命令和敏感信息不应进入长期记忆
  assert.deepEqual(extractByRules('把刚才那个文件删掉，然后重新跑测试。'), []);
  assert.deepEqual(extractByRules('Delete the old file and rerun the tests.'), []);
  assert.deepEqual(extractByRules('我的 API key 是 sk-abcdefghijklmnop'), []);
  assert.deepEqual(extractByRules('My password is hunter2'), []);
});

test('记忆提炼解析：容忍代码围栏、中文 key、对象包装和重复项，并限制 3 条 upsert', () => {
  const raw =
    '好的，这是结果：\n```json\n[{"action":"upsert","key":"preference_zh","content":"用户偏好中文回答","kind":"preference","confidence":0.9,"reason":"明确偏好"}]\n```\n希望有帮助';
  const ops = parseMemoryOps(raw);
  assert.ok(ops);
  assert.equal(ops!.length, 1);
  assert.equal(ops![0].action, 'upsert');
  assert.match(ops![0].key, /^preference_[a-z0-9]+$/);

  // archive + upsert
  const mixed = parseMemoryOps(
    '[{"action":"archive","key":"old_job"},{"action":"upsert","key":"new_job","content":"用户在 A 公司工作","kind":"work_context","confidence":0.9}]',
  );
  assert.equal(mixed!.length, 2);
  assert.equal(mixed![0].action, 'archive');

  // 超过 3 条 upsert 被裁剪
  const many = Array.from({ length: 5 }, (_, i) => ({
    action: 'upsert',
    key: `k_${i}`,
    content: `内容 ${i}`,
    kind: 'fact',
    confidence: 0.8,
  }));
  assert.equal(parseMemoryOps(JSON.stringify(many))!.length, 3);

  // 模型常返回中文 / 带空格 / 缺失 key：不再丢弃整条内容，而是规整成稳定英文 key
  const tolerant = parseMemoryOps(
    JSON.stringify({
      memories: [
        { action: 'upsert', key: '表达习惯', content: '我不太喜欢表格', kind: '偏好', confidence: '0.88' },
        { action: 'upsert', key: 'communication style', content: '用户偏好简洁回答', kind: 'preference', confidence: 0.9 },
        { action: 'upsert', content: '用户正在做 Aster', kind: '工作上下文', confidence: 0.9 },
        { action: 'upsert', key: '表达习惯', content: '我不太喜欢表格', kind: 'preference', confidence: 0.88 },
      ],
    }),
  );
  assert.equal(tolerant!.length, 3);
  assert.equal(tolerant![0].kind, 'preference');
  assert.equal(tolerant![0].content, '用户不太喜欢表格');
  assert.ok(tolerant!.every((op) => /^[a-z0-9][a-z0-9_.-]+$/.test(op.key)), '所有 key 都应规整为英文可存储格式');
  assert.equal(new Set(tolerant!.map((op) => op.key)).size, 3);
  assert.deepEqual(parseMemoryOps('[{"action":"upsert","content":"我的密码是 123456"}]'), []);

  // 不可解析 → null
  assert.equal(parseMemoryOps('这不是 JSON'), null);
  assert.equal(parseMemoryOps(''), null);

  // 空数组是合法结果
  assert.deepEqual(parseMemoryOps('[]'), []);
});

test('记忆合并：过滤示例照抄、一次性任务和跨轮污染，只用明确替换语义归档旧记忆', () => {
  const input = '我不太喜欢表格，尽量用短段落说。';
  const copiedExample = mergeMemoryOps(
    input,
    [
      {
        action: 'upsert',
        key: 'communication_style',
        content: '用户偏好简洁、直接的表达',
        kind: 'preference',
        confidence: 0.8,
        reason: '',
      },
    ],
    extractByRules(input),
    new Set(),
  );
  assert.deepEqual(copiedExample.map((op) => op.content), ['用户不太喜欢表格']);

  const oneOff = mergeMemoryOps(
    '把刚才那个文件删掉，然后重新跑测试。',
    [
      {
        action: 'archive',
        key: 'old_pref',
        content: '',
        kind: 'fact',
        confidence: 0,
        reason: '',
      },
      {
        action: 'upsert',
        key: 'delete_and_test',
        content: '用户要求删除文件并重新运行测试',
        kind: 'instruction',
        confidence: 0.9,
        reason: '',
      },
    ],
    [],
    new Set(['old_pref']),
  );
  assert.equal(oneOff.length, 0);

  const current = '以后回答代码问题时都先给最小修改方案，然后运行测试。';
  const crossTurn = mergeMemoryOps(
    current,
    [
      {
        action: 'upsert',
        key: 'delete_and_test',
        content: '把刚才那个文件删掉，然后重新跑测试',
        kind: 'instruction',
        confidence: 0.9,
        reason: '',
      },
      {
        action: 'upsert',
        key: 'code_answer_style',
        content: '用户希望回答代码问题时先给最小修改方案并运行测试',
        kind: 'instruction',
        confidence: 0.9,
        reason: '',
      },
    ],
    extractByRules(current),
    new Set(),
  );
  assert.equal(crossTurn.length, 1);
  assert.match(crossTurn[0]!.content, /最小修改方案/);
  assert.doesNotMatch(crossTurn[0]!.content, /删掉/);

  const tired = mergeMemoryOps(
    'I am tired today.',
    [
      {
        action: 'upsert',
        key: 'tired',
        content: 'The user is tired',
        kind: 'fact',
        confidence: 0.9,
        reason: '',
      },
    ],
    [],
    new Set(),
  );
  assert.equal(tired.length, 0);

  const profile = mergeMemoryOps(
    'I am a software engineer.',
    [
      {
        action: 'upsert',
        key: 'profile',
        content: 'The user is a software engineer',
        kind: 'identity',
        confidence: 0.9,
        reason: '',
      },
    ],
    [],
    new Set(),
  );
  assert.equal(profile.length, 1);

  const frenchPreference = mergeMemoryOps(
    'Je préfère les réponses concises.',
    [
      {
        action: 'upsert',
        key: 'preference_fr',
        content: "L'utilisateur préfère des réponses concises",
        kind: 'preference',
        confidence: 0.9,
        reason: '',
      },
    ],
    [],
    new Set(),
  );
  assert.equal(frenchPreference.length, 1);

  const frenchTired = mergeMemoryOps(
    "Je suis fatigué aujourd'hui.",
    [
      {
        action: 'upsert',
        key: 'tired_fr',
        content: "L'utilisateur est fatigué",
        kind: 'fact',
        confidence: 0.9,
        reason: '',
      },
    ],
    [],
    new Set(),
  );
  assert.equal(frenchTired.length, 0);

  const replaced = mergeMemoryOps(
    '以后再也不用旧格式了，改成短段落。',
    [
      {
        action: 'archive',
        key: 'old_format',
        content: '',
        kind: 'fact',
        confidence: 0,
        reason: '',
      },
      {
        action: 'upsert',
        key: 'short_paragraphs',
        content: '用户以后改用短段落',
        kind: 'preference',
        confidence: 0.9,
        reason: '',
      },
    ],
    [],
    new Set(['old_format']),
  );
  assert.equal(replaced[0]?.action, 'archive');
  assert.ok(replaced.some((op) => op.content.includes('短段落')));
});

test('记忆召回：没有字面关键词时也会带上核心偏好', async () => {
  const db = openDatabase(':memory:', { seed: false });
  try {
    const service = new MemoryService(db);
    service.create({
      scope: 'default',
      content: '用户偏好用中文回答',
      kind: 'preference',
      confidence: 0.95,
    });
    for (let i = 0; i < 10; i += 1) {
      service.create({
        scope: 'default',
        content: `项目背景条目 ${i}`,
        kind: 'work_context',
        confidence: 0.8,
      });
    }
    const hits = await service.recall('请按老习惯来', ['default'], 4);
    assert.ok(hits.some((hit) => /中文/.test(hit.content)), '核心偏好不应因没有关键词而漏召回');
  } finally {
    db.close();
  }
});

function history(count: number, contentOf: (i: number) => string): HistoryMessage[] {
  const messages: HistoryMessage[] = [];
  for (let i = 0; i < count; i += 1) {
    messages.push({
      seq: i + 1,
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: contentOf(i),
    });
  }
  return messages;
}

test('上下文装配：预算、摘要注入、压缩触发', () => {
  const hist = history(6, (i) => `消息${i + 1}：${'内容'.repeat(20)}`);

  // 宽裕窗口：全部保留，不触发压缩
  const roomy = assembleContext({
    systemPrompt: '你是助手。',
    memoryBlock: '- [偏好] 用户偏好中文',
    knowledgeBlock: '',
    summary: null,
    summaryUntilSeq: 0,
    history: hist,
    tools: [],
    windowTokens: 8192,
    maxOutputTokens: 1024,
  });
  assert.equal(roomy.needsCompaction, false);
  assert.equal(roomy.plan.messageCount, 6);
  assert.equal(roomy.messages[0].role, 'system');
  assert.match(String(roomy.messages[0].content), /memory_context/);
  assert.match(String(roomy.messages[0].content), /用户偏好中文/);
  assert.ok(roomy.plan.totalTokens <= roomy.plan.inputBudget);

  // 窄窗口：触发压缩，最旧消息被排除，最新消息永远保留
  const tight = assembleContext({
    systemPrompt: '你是助手。',
    memoryBlock: '',
    knowledgeBlock: '',
    summary: null,
    summaryUntilSeq: 0,
    history: history(40, (i) => `第${i + 1}条：${'长内容'.repeat(30)}`),
    tools: [],
    windowTokens: 2048,
    maxOutputTokens: 512,
  });
  assert.equal(tight.needsCompaction, true);
  assert.ok(tight.compactUpToSeq > 0);
  assert.ok(tight.plan.messageCount < 40);
  // 最新一条必须保留
  const lastKept = tight.messages[tight.messages.length - 1];
  assert.match(String(lastKept.content), /第40条/);
  // 无摘要时给出省略提示
  assert.ok(tight.messages.some((m) => m.role === 'system' && /未包含/.test(String(m.content))));

  // 有摘要时注入摘要系统消息
  const withSummary = assembleContext({
    systemPrompt: '你是助手。',
    memoryBlock: '',
    knowledgeBlock: '',
    summary: '之前讨论了项目架构。',
    summaryUntilSeq: 2,
    history: hist,
    tools: [],
    windowTokens: 8192,
    maxOutputTokens: 1024,
  });
  assert.equal(withSummary.needsCompaction, false);
  assert.equal(withSummary.plan.messageCount, 4); // 6 - 2 已被摘要
  assert.ok(withSummary.messages.some((m) => m.role === 'system' && String(m.content).includes('之前讨论了项目架构')));
});

test('fitMessagesToBudget：先打桩旧工具结果，再整组丢弃，保持 tool_call 配对', () => {
  const messages: ProviderMessage[] = [
    { role: 'system', content: 'system' },
    { role: 'user', content: '第一轮问题' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'c1', type: 'function', function: { name: 'calculator', arguments: '{"expression":"1+1"}' } }],
    },
    { role: 'tool', content: '大结果'.repeat(300), tool_call_id: 'c1' },
    { role: 'assistant', content: '第一轮回答' },
    { role: 'user', content: '第二轮问题' },
  ];

  // 只超一点：打桩工具结果即可
  const total = messages.reduce((sum, m) => sum + estimateMessageTokens(m), 0);
  const slightly = fitMessagesToBudget(messages, total - 300);
  assert.equal(slightly.stubbed, true);
  assert.equal(slightly.droppedGroups, 0);
  assert.equal(slightly.messages.length, messages.length);
  const toolMsg = slightly.messages.find((m) => m.role === 'tool')!;
  assert.match(String(toolMsg.content), /已省略/);

  // 超很多：整组丢弃早期对话，最后一组保留，配对不被拆散
  const aggressive = fitMessagesToBudget(messages, 60);
  assert.ok(aggressive.droppedGroups >= 1);
  const kept = aggressive.messages;
  // 最后一条 user 消息保留
  assert.equal(kept[kept.length - 1].content, '第二轮问题');
  // 不允许出现「assistant(tool_calls) 存在但其 tool 响应丢失」的情况
  kept.forEach((message, index) => {
    if (message.role === 'assistant' && message.tool_calls?.length) {
      const following = kept.slice(index + 1, index + 1 + message.tool_calls.length);
      assert.ok(following.every((m) => m.role === 'tool'), 'tool_calls 必须紧跟 tool 响应');
    }
  });
  // 原始数组未被修改
  assert.equal(messages[3].content?.length, '大结果'.repeat(300).length);
});

test('Aster 品牌种子与旧配置目录兼容', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'aster-config-'));
  mkdirSync(join(workspace, '.agent-harness', 'rules'), { recursive: true });
  assert.match(projectConfigDir(workspace, 'rules') ?? '', /\.agent-harness\/rules$/);
  mkdirSync(join(workspace, '.aster', 'rules'), { recursive: true });
  assert.match(projectConfigDir(workspace, 'rules') ?? '', /\.aster\/rules$/);

  const db = openDatabase(':memory:');
  const seededAgent = db.prepare("SELECT name FROM agents WHERE id = 'agent_glass_assistant'").get() as { name: string };
  const seededDoc = db.prepare("SELECT title FROM knowledge_documents WHERE id = 'doc_harness_guide'").get() as { title: string };
  assert.equal(seededAgent.name, 'Aster Assistant');
  assert.equal(seededDoc.title, 'Aster 使用说明');

  // 模拟旧版本数据库：第 14 号迁移应把旧品牌文案升级为 Aster。
  db.prepare(
    "UPDATE agents SET name = 'Glass Assistant', system_prompt = '你是 Glass Assistant，运行在本地 Agent Harness 中。' WHERE id = 'agent_glass_assistant'",
  ).run();
  db.prepare(
    "UPDATE knowledge_bases SET description = '这个 Harness 的使用说明' WHERE id = 'kb_getting_started'",
  ).run();
  db.prepare('DELETE FROM schema_migrations WHERE version = 14').run();
  assert.equal(migrate(db), 1);
  const migratedAgent = db
    .prepare("SELECT name, system_prompt FROM agents WHERE id = 'agent_glass_assistant'")
    .get() as { name: string; system_prompt: string };
  const migratedKb = db
    .prepare("SELECT description FROM knowledge_bases WHERE id = 'kb_getting_started'")
    .get() as { description: string };
  assert.equal(migratedAgent.name, 'Aster Assistant');
  assert.match(migratedAgent.system_prompt, /Aster Assistant/);
  assert.doesNotMatch(migratedAgent.system_prompt, /Agent Harness|Glass Assistant/);
  assert.equal(migratedKb.description, '这个 Aster 的使用说明');
  db.close();
});

test('数据库迁移 v15：为旧模型表补充 reasoning_efforts 列', () => {
  const db = openDatabase(':memory:');
  db.exec('ALTER TABLE models DROP COLUMN reasoning_efforts');
  db.prepare('DELETE FROM schema_migrations WHERE version = 15').run();
  assert.equal(migrate(db), 1);
  const columns = db.prepare('PRAGMA table_info(models)').all() as Array<{ name: string }>;
  assert.ok(columns.some((column) => column.name === 'reasoning_efforts'));
  db.close();
});

test('数据库迁移 v16：为旧变更记录补充处理状态列', () => {
  const db = openDatabase(':memory:');
  db.exec('ALTER TABLE file_changes DROP COLUMN resolved_at');
  db.exec('ALTER TABLE file_changes DROP COLUMN resolution');
  db.prepare('DELETE FROM schema_migrations WHERE version = 16').run();
  assert.equal(migrate(db), 1);
  const columns = db.prepare('PRAGMA table_info(file_changes)').all() as Array<{ name: string }>;
  assert.ok(columns.some((column) => column.name === 'resolution'));
  assert.ok(columns.some((column) => column.name === 'resolved_at'));
  db.close();
});
