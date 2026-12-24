import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mapOllamaCapabilities,
  normalizeOllamaReasoningEfforts,
} from '../providers/ollama.js';

test('Ollama 能力映射：thinking/vision/tools 转为应用能力标签', () => {
  assert.deepEqual(
    mapOllamaCapabilities(['completion', 'vision', 'tools', 'thinking']),
    ['tools', 'vision', 'reasoning'],
  );
  assert.deepEqual(mapOllamaCapabilities(['completion', 'tools']), ['tools']);
  assert.deepEqual(mapOllamaCapabilities(['embedding']), ['embedding']);
});

test('Ollama 推理档位：布尔 thinking.values 映射为 none/on', () => {
  const raw = ['completion', 'vision', 'tools', 'thinking'];
  const thinking = { values: [false, true], default: true };
  assert.deepEqual(normalizeOllamaReasoningEfforts(thinking, raw), ['none', 'on']);
  assert.deepEqual(mapOllamaCapabilities(raw, thinking), ['tools', 'vision', 'reasoning']);
});

test('Ollama 推理档位：命名档位与兼容别名归一化', () => {
  const raw = ['completion', 'tools', 'thinking'];
  assert.deepEqual(
    normalizeOllamaReasoningEfforts({ values: ['minimal', 'medium', 'max'] }, raw),
    ['low', 'medium', 'high'],
  );
  assert.deepEqual(
    normalizeOllamaReasoningEfforts({ values: [false, true, 'low', 'medium', 'high'] }, raw),
    ['none', 'on', 'low', 'medium', 'high'],
  );
});

test('Ollama 推理档位：旧版缺失元数据时回退到开关档位', () => {
  assert.deepEqual(
    normalizeOllamaReasoningEfforts(null, ['completion', 'tools', 'thinking']),
    ['none', 'on'],
  );
  assert.deepEqual(normalizeOllamaReasoningEfforts({ values: [false] }, ['thinking']), ['none']);
  assert.deepEqual(mapOllamaCapabilities(['thinking'], { values: [false] }), []);
});
