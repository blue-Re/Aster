import test from 'node:test';
import assert from 'node:assert/strict';
import {
  composeInputWithReferences,
  parseComposerReferences,
  referenceKindForToken,
} from '../src/lib/composer';
import { citedKnowledgeSources, groupKnowledgeSources } from '../src/lib/citations';

test('composer references: 拆分旧草稿中的知识库/会话/记忆/文件引用', () => {
  const parsed = parseComposerReferences(
    '@kb:kb_123 看看这个知识库\n@conv:conv_1 @memory:部署 @src/app.ts 里面的改动',
  );
  assert.equal(parsed.body, '看看这个知识库\n里面的改动');
  assert.deepEqual(
    parsed.references.map((item) => item.kind),
    ['kb', 'conv', 'memory', 'file'],
  );
  assert.deepEqual(
    parsed.references.map((item) => item.token),
    ['@kb:kb_123', '@conv:conv_1', '@memory:部署', '@src/app.ts'],
  );
});

test('composer references: 正文在前、引用在后，且去重', () => {
  const parsed = parseComposerReferences('超过 1M 上下文 @kb:kb_123');
  const composed = composeInputWithReferences(parsed.body, [
    ...parsed.references,
    ...parsed.references,
  ]);
  assert.equal(composed, '超过 1M 上下文\n@kb:kb_123');
  assert.equal(referenceKindForToken('@memory:关键'), 'memory');
});

test('citations: 按文档聚合多个 chunk 并保留编号顺序', () => {
  const groups = groupKnowledgeSources([
    { index: 3, chunkId: 'c3', documentId: 'd1', title: '使用说明', snippet: 's3', score: 0.9 },
    { index: 1, chunkId: 'c1', documentId: 'd1', title: '使用说明', snippet: 's1', score: 0.8 },
    { index: 2, chunkId: 'c2', documentId: 'd2', title: '故障排查', snippet: 's2', score: 0.7 },
  ]);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].indices, [1, 3]);
  assert.equal(groups[0].sources.length, 2);
  assert.equal(groups[1].title, '故障排查');
});

test('citations: 只展示回答中实际引用的来源编号', () => {
  const sources = [
    { index: 1, chunkId: 'c1', documentId: 'd1', title: '备份手册', snippet: 's1', score: 0.9 },
    { index: 2, chunkId: 'c2', documentId: 'd2', title: '闲聊记录', snippet: 's2', score: 0.8 },
  ];
  assert.deepEqual(citedKnowledgeSources(sources, ['请看备份说明 [1]。']).map((item) => item.index), [1]);
  assert.deepEqual(citedKnowledgeSources(sources, ['这是普通回答，没有引用。']), []);
});
