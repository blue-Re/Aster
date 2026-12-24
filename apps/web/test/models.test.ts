import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeModelCapabilities,
  normalizeReasoningLevels,
  reasoningLevelsForModel,
} from '../src/lib/models';

test('models: Ollama 原始能力名映射为标准能力，completion-only 不误标 tools', () => {
  assert.deepEqual(
    normalizeModelCapabilities(['completion', 'vision', 'tools', 'thinking']),
    ['tools', 'vision', 'reasoning'],
  );
  assert.deepEqual(normalizeModelCapabilities(['completion']), []);
  assert.deepEqual(normalizeModelCapabilities(undefined), ['tools']);
});

test('models: 推理档位去重排序，并仅对 reasoning 模型开放', () => {
  assert.deepEqual(normalizeReasoningLevels(['high', 'none', 'high', 'on']), [
    'none',
    'on',
    'high',
  ]);
  assert.deepEqual(
    reasoningLevelsForModel({ capabilities: ['tools', 'reasoning'], reasoningEfforts: ['none', 'on'] }),
    ['none', 'on'],
  );
  assert.deepEqual(
    reasoningLevelsForModel({ capabilities: ['tools'], reasoningEfforts: ['none', 'on'] }),
    [],
  );
});
