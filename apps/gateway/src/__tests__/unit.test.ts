import { test } from 'node:test';
import assert from 'node:assert/strict';

import { estimateTokens, estimateMessageTokens, truncateToTokens } from '../runtime/tokenizer.js';
import { jaccardSimilarity, tokenizeForSearch, tokenSet } from '../retrieval/tokenize.js';
import { bm25Rank } from '../retrieval/bm25.js';
import { evaluateExpression } from '../runtime/tools/calculator.js';
import { validateAgainstSchema } from '../runtime/tools/index.js';
import { chunkText } from '../services/knowledge/chunker.js';
import { extractByRules } from '../services/memory/rules.js';
import { parseMemoryOps } from '../services/memory/extract.js';
import { assembleContext, fitMessagesToBudget, type HistoryMessage } from '../services/context/assembler.js';
import type { ProviderMessage } from '../providers/types.js';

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

test('tokenizeForSearch：中文 bigram，英文按词', () => {
  const tokens = tokenizeForSearch('用户偏好中文回答，uses TypeScript');
  assert.ok(tokens.includes('偏好'));
  assert.ok(tokens.includes('中文'));
  assert.ok(tokens.includes('typescript'));
  assert.ok(tokens.includes('uses'));
  // 单字 CJK 也能检索
  assert.deepEqual(tokenizeForSearch('好'), ['好']);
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
});

test('记忆提炼解析：容忍代码围栏和杂文本，限制 3 条 upsert', () => {
  const raw =
    '好的，这是结果：\n```json\n[{"action":"upsert","key":"preference_zh","content":"用户偏好中文回答","kind":"preference","confidence":0.9,"reason":"明确偏好"}]\n```\n希望有帮助';
  const ops = parseMemoryOps(raw);
  assert.ok(ops);
  assert.equal(ops!.length, 1);
  assert.equal(ops![0].action, 'upsert');
  assert.equal(ops![0].key, 'preference_zh');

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

  // 非法 key 被丢弃
  assert.deepEqual(parseMemoryOps('[{"action":"upsert","key":"bad key!","content":"x"}]'), []);

  // 不可解析 → null
  assert.equal(parseMemoryOps('这不是 JSON'), null);
  assert.equal(parseMemoryOps(''), null);

  // 空数组是合法结果
  assert.deepEqual(parseMemoryOps('[]'), []);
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
