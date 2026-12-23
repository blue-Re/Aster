import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInline } from '../src/components/markdown/inline';

test('行内 Markdown：粗体递归不会重复匹配同一 token', () => {
  const tokens = parseInline('**关于模型**');
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].type, 'strong');
  if (tokens[0].type === 'strong') {
    assert.deepEqual(tokens[0].children, [{ type: 'text', text: '关于模型' }]);
  }
});

test('行内 Markdown：粗体后继续解析同一行', () => {
  const tokens = parseInline('前 **粗体** 后 **第二段** 和 `diff`');
  assert.deepEqual(
    tokens.map((token) => token.type),
    ['text', 'strong', 'text', 'strong', 'text', 'code'],
  );
  assert.deepEqual(tokens[1], {
    type: 'strong',
    children: [{ type: 'text', text: '粗体' }],
  });
  assert.deepEqual(tokens[5], { type: 'code', text: 'diff' });
});

test('行内 Markdown：列表列中的粗体、代码与安全链接', () => {
  const tokens = parseInline('**读写与计算**：运行 `node test.mjs`，见 [文档](https://example.com/docs)。');
  assert.equal(tokens[0].type, 'strong');
  assert.ok(tokens.some((token) => token.type === 'code' && token.text === 'node test.mjs'));
  assert.ok(
    tokens.some(
      (token) =>
        token.type === 'link' &&
        token.text === '文档' &&
        token.href === 'https://example.com/docs',
    ),
  );
});


test('流式 Markdown：每个前缀都不会卡死或抛异常', () => {
  const source = '**读写与计算**：运行 `node test.mjs`，再看 **第二段** 和 [文档](https://example.com)。';
  for (let i = 1; i <= source.length; i += 1) {
    const tokens = parseInline(source.slice(0, i));
    assert.ok(Array.isArray(tokens));
  }
});
