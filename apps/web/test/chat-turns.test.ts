import test from 'node:test';
import assert from 'node:assert/strict';
import { excludeLivePersistedTurn } from '../src/lib/chat-turns';

const persisted = (overrides: Record<string, unknown> = {}) => ({
  input: '你当前用的哪个模型',
  assistantTexts: [],
  run: { id: 'run_1', status: 'running' },
  ...overrides,
});

test('chat turns: 新会话首条消息流式期间隐藏重复的 persisted 用户消息', () => {
  const turn = persisted();
  const visible = excludeLivePersistedTurn([turn], {
    runId: 'run_1',
    input: '你当前用的哪个模型',
  });
  assert.deepEqual(visible, []);
});

test('chat turns: runId 尚未到达时按 running + 输入匹配隐藏，其他轮次不受影响', () => {
  const previous = persisted({ input: '上一轮', run: { id: 'run_0', status: 'succeeded' }, assistantTexts: ['已回复'] });
  const current = persisted();
  const visible = excludeLivePersistedTurn([previous, current], {
    input: '你当前用的哪个模型',
  });
  assert.deepEqual(visible, [previous]);
});
