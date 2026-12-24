import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeModelServer, type Intent } from './helpers/fake-model-server.js';
import { OpenAICompatibleProvider, normalizeBaseUrl, providerErrorFromResponse } from '../providers/openai-compatible.js';
import { ProviderError } from '../runtime/errors.js';

function providerFor(fake: FakeModelServer): OpenAICompatibleProvider {
  return new OpenAICompatibleProvider({
    providerType: 'openai_compatible',
    modelName: 'fake-chat',
    baseUrl: fake.baseUrl,
    apiKeyEnv: null,
  });
}

const baseRequest = {
  model: 'fake-chat',
  messages: [{ role: 'user' as const, content: '你好' }],
};

test('normalizeBaseUrl：补全 /v1，幂等', () => {
  assert.equal(normalizeBaseUrl('http://127.0.0.1:11434'), 'http://127.0.0.1:11434/v1');
  assert.equal(normalizeBaseUrl('http://127.0.0.1:11434/v1'), 'http://127.0.0.1:11434/v1');
  assert.equal(normalizeBaseUrl('http://127.0.0.1:11434/v1/'), 'http://127.0.0.1:11434/v1');
  assert.equal(
    normalizeBaseUrl('http://host/v1/chat/completions'),
    'http://host/v1',
  );
});

test('流式：文本增量 + usage + 工具调用跨 chunk 聚合', async () => {
  const fake = new FakeModelServer((_body, index): Intent => {
    if (index === 0) {
      return {
        kind: 'tool',
        text: '先算一下。',
        calls: [
          { id: 'call_1', name: 'calculator', arguments: '{"expression":"6*7"}' },
          { id: 'call_2', name: 'current_time', arguments: '{}' },
        ],
        usage: { prompt_tokens: 33, completion_tokens: 11 },
      };
    }
    return { kind: 'reply', text: '好的' };
  });
  await fake.start();
  try {
    const provider = providerFor(fake);
    const events = [];
    for await (const event of provider.stream(baseRequest)) events.push(event);

    const text = events.filter((e) => e.type === 'text').map((e: any) => e.text).join('');
    assert.equal(text, '先算一下。');
    const done: any = events[events.length - 1];
    assert.equal(done.type, 'done');
    assert.equal(done.toolCalls.length, 2);
    assert.equal(done.toolCalls[0].function.name, 'calculator');
    assert.equal(done.toolCalls[0].function.arguments, '{"expression":"6*7"}');
    assert.equal(done.toolCalls[1].function.name, 'current_time');
    assert.deepEqual(done.usage, { promptTokens: 33, completionTokens: 11 });

    // 请求体正确性
    const sent = fake.requests[0].body;
    assert.equal(sent.stream, true);
    assert.deepEqual(sent.stream_options, { include_usage: true });
    assert.equal(sent.model, 'fake-chat');
  } finally {
    await fake.stop();
  }
});

test('reasoning_effort：显式强度透传，auto / 未设置时不发送', async () => {
  const fake = new FakeModelServer(() => ({ kind: 'reply', text: 'ok' }));
  await fake.start();
  try {
    const provider = providerFor(fake);
    for await (const _event of provider.stream(baseRequest)) {
      // consume
    }
    for await (const _event of provider.stream({ ...baseRequest, reasoningEffort: 'auto' })) {
      // consume
    }
    for await (const _event of provider.stream({ ...baseRequest, reasoningEffort: 'high' })) {
      // consume
    }
    for await (const _event of provider.stream({ ...baseRequest, reasoningEffort: 'on' })) {
      // consume
    }
    assert.equal('reasoning_effort' in fake.requests[0].body, false, '默认应省略 reasoning_effort');
    assert.equal('reasoning_effort' in fake.requests[1].body, false, 'auto 应省略 reasoning_effort');
    assert.equal(fake.requests[2].body.reasoning_effort, 'high', '显式强度应透传');
    assert.equal(
      fake.requests[3].body.reasoning_effort,
      'high',
      '布尔开关档位 on 应映射为兼容的 high，开启 thinking',
    );
  } finally {
    await fake.stop();
  }
});

test('推理输出：流式 reasoning 分片与最终正文分离', async () => {
  const fake = new FakeModelServer(() => ({
    kind: 'reply',
    reasoning: '先分析问题，再给出答案。',
    reasoningField: 'reasoning',
    text: '最终答案是 2。',
  }));
  await fake.start();
  try {
    const provider = providerFor(fake);
    const events = [];
    for await (const event of provider.stream(baseRequest)) events.push(event);
    const reasoning = events
      .filter((event) => event.type === 'reasoning')
      .map((event: any) => event.text)
      .join('');
    const text = events
      .filter((event) => event.type === 'text')
      .map((event: any) => event.text)
      .join('');
    assert.equal(reasoning, '先分析问题，再给出答案。');
    assert.equal(text, '最终答案是 2。');
    const done: any = events[events.length - 1];
    assert.equal(done.reasoning, '先分析问题，再给出答案。');
    assert.equal(done.content, '最终答案是 2。');
  } finally {
    await fake.stop();
  }
});

test('推理输出：非流式 JSON 兼容 reasoning_content 字段', async () => {
  const fake = new FakeModelServer(() => ({
    kind: 'json',
    reasoning: '来自本地模型的思考。',
    reasoningField: 'reasoning_content',
    content: '正文回答',
  }));
  await fake.start();
  try {
    const provider = providerFor(fake);
    const events = [];
    for await (const event of provider.stream(baseRequest)) events.push(event);
    assert.equal(
      events
        .filter((event) => event.type === 'reasoning')
        .map((event: any) => event.text)
        .join(''),
      '来自本地模型的思考。',
    );
    assert.equal(
      events
        .filter((event) => event.type === 'text')
        .map((event: any) => event.text)
        .join(''),
      '正文回答',
    );
  } finally {
    await fake.stop();
  }
});

test('非流式 JSON 兜底：服务端忽略 stream 参数也能工作', async () => {
  const fake = new FakeModelServer(() => ({ kind: 'json', content: '整段回答', usage: { prompt_tokens: 5, completion_tokens: 3 } }));
  await fake.start();
  try {
    const provider = providerFor(fake);
    const events = [];
    for await (const event of provider.stream(baseRequest)) events.push(event);
    const text = events.filter((e) => e.type === 'text').map((e: any) => e.text).join('');
    assert.equal(text, '整段回答');
    const done: any = events[events.length - 1];
    assert.equal(done.content, '整段回答');
    assert.deepEqual(done.usage, { promptTokens: 5, completionTokens: 3 });
  } finally {
    await fake.stop();
  }
});

test('重试：500 且尚未输出文本时自动重试，最终成功', async () => {
  let calls = 0;
  const fake = new FakeModelServer((): Intent => {
    calls += 1;
    if (calls === 1) return { kind: 'error', status: 500, message: 'internal boom' };
    return { kind: 'reply', text: '重试后成功', chunkSize: 4 };
  });
  await fake.start();
  try {
    const provider = providerFor(fake);
    const events = [];
    for await (const event of provider.stream(baseRequest)) events.push(event);
    assert.equal(calls, 2);
    const text = events.filter((e) => e.type === 'text').map((e: any) => e.text).join('');
    assert.equal(text, '重试后成功');
  } finally {
    await fake.stop();
  }
});

test('错误：401 不可重试，错误信息带上服务端 detail', async () => {
  let calls = 0;
  const fake = new FakeModelServer((): Intent => {
    calls += 1;
    return { kind: 'error', status: 401, message: 'invalid api key' };
  });
  await fake.start();
  try {
    const provider = providerFor(fake);
    await assert.rejects(
      async () => {
        for await (const _event of provider.stream(baseRequest)) {
          // 不应有事件
        }
      },
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.status, 401);
        assert.equal(error.retryable, false);
        assert.match(error.message, /invalid api key/);
        return true;
      },
    );
    assert.equal(calls, 1, '401 不应重试');
  } finally {
    await fake.stop();
  }
});

test('取消：外部 AbortSignal 中断流式输出', async () => {
  const fake = new FakeModelServer(() => ({
    kind: 'reply',
    text: '慢慢地说很多很多的话。'.repeat(20),
    chunkSize: 2,
    delayMs: 20,
  }));
  await fake.start();
  try {
    const provider = providerFor(fake);
    const controller = new AbortController();
    let received = 0;
    await assert.rejects(
      async () => {
        for await (const event of provider.stream(baseRequest, controller.signal)) {
          if (event.type === 'text') {
            received += 1;
            if (received >= 3) controller.abort();
          }
        }
      },
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(error.name, 'AbortError');
        return true;
      },
    );
    assert.ok(received >= 3);
  } finally {
    await fake.stop();
  }
});

test('complete()：非流式调用返回内容与 usage', async () => {
  const fake = new FakeModelServer(() => ({ kind: 'json', content: '摘要正文', usage: { prompt_tokens: 9, completion_tokens: 4 } }));
  await fake.start();
  try {
    const provider = providerFor(fake);
    const completion = await provider.complete(baseRequest);
    assert.equal(completion.content, '摘要正文');
    assert.deepEqual(completion.usage, { promptTokens: 9, completionTokens: 4 });
    assert.equal(fake.requests[0].body.stream, false);
  } finally {
    await fake.stop();
  }
});

test('边界：HTTP 错误按稳定类别归类，并保留 Retry-After', () => {
  const auth = providerErrorFromResponse(401, JSON.stringify({ error: { message: 'bad key' } }));
  assert.equal(auth.category, 'auth');
  assert.equal(auth.retryable, false);
  assert.equal(auth.status, 401);

  const rate = providerErrorFromResponse(
    429,
    JSON.stringify({ error: { message: 'slow down' } }),
    new Headers({ 'retry-after': '2' }),
  );
  assert.equal(rate.category, 'rate_limit');
  assert.equal(rate.retryable, true);
  assert.equal(rate.retryAfterMs, 2000);

  const context = providerErrorFromResponse(400, JSON.stringify({ error: { message: 'maximum context length exceeded' } }));
  assert.equal(context.category, 'context_length');
  assert.equal(context.retryable, false);

  const server = providerErrorFromResponse(503, 'overloaded');
  assert.equal(server.category, 'server');
  assert.equal(server.retryable, true);
});

test('边界：非法 SSE JSON 归类为 protocol，不崩溃', async () => {
  const fake = new FakeModelServer(() => ({ kind: 'raw_sse', chunks: ['data: {not-json}\n\n'] }));
  await fake.start();
  try {
    const provider = providerFor(fake);
    await assert.rejects(
      async () => {
        for await (const _event of provider.stream(baseRequest)) {
          // consume
        }
      },
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.category, 'protocol');
        assert.equal(error.code, 'invalid_sse_json');
        assert.equal(error.retryable, false);
        return true;
      },
    );
  } finally {
    await fake.stop();
  }
});

test('边界：流在未收到结束标记时中断，保留已输出文本后报错', async () => {
  const fake = new FakeModelServer(() => ({
    kind: 'raw_sse',
    chunks: ['data: {"choices":[{"delta":{"content":"半截回答"}}]}\n\n'],
  }));
  await fake.start();
  try {
    const provider = providerFor(fake);
    let text = '';
    await assert.rejects(
      async () => {
        for await (const event of provider.stream(baseRequest)) {
          if (event.type === 'text') text += event.text;
        }
      },
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.category, 'network');
        assert.equal(error.code, 'stream_interrupted');
        return true;
      },
    );
    assert.equal(text, '半截回答');
  } finally {
    await fake.stop();
  }
});
