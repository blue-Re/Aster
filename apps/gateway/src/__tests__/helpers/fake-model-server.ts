import http from 'node:http';

export type FakeUsage = { prompt_tokens?: number; completion_tokens?: number };

export type Intent =
  | {
      kind: 'reply';
      text: string;
      reasoning?: string;
      reasoningField?: 'reasoning' | 'reasoning_content';
      chunkSize?: number;
      delayMs?: number;
      usage?: FakeUsage;
    }
  | {
      kind: 'tool';
      calls: Array<{ id: string; name: string; arguments: string }>;
      text?: string;
      reasoning?: string;
      reasoningField?: 'reasoning' | 'reasoning_content';
      usage?: FakeUsage;
    }
  | { kind: 'error'; status: number; message: string }
  | { kind: 'raw_sse'; chunks: string[] }
  /** 以非流式 JSON 返回（complete() 调用，或模拟忽略 stream 参数的服务） */
  | {
      kind: 'json';
      content: string;
      reasoning?: string;
      reasoningField?: 'reasoning' | 'reasoning_content';
      usage?: FakeUsage;
    };

export type RecordedRequest = {
  body: any;
  headers: http.IncomingHttpHeaders;
};

export type IntentPlanner = (body: any, index: number) => Intent;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function splitText(text: string, size: number): string[] {
  const parts: string[] = [];
  for (let i = 0; i < text.length; i += size) parts.push(text.slice(i, i + size));
  return parts;
}

/**
 * 假的 OpenAI-compatible 模型服务：
 * - 记录所有请求供断言
 * - 按 planner 的意图返回 SSE 流 / 非流式 JSON / 错误
 */
export class FakeModelServer {
  private server: http.Server | null = null;
  port = 0;
  readonly requests: RecordedRequest[] = [];

  constructor(private readonly planner: IntentPlanner) {}

  get baseUrl(): string {
    return `http://127.0.0.1:${this.port}/v1`;
  }

  async start(): Promise<void> {
    this.server = http.createServer((req, res) => {
      void this.handle(req, res);
    });
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', () => resolve()));
    const address = this.server.address();
    this.port = typeof address === 'object' && address ? address.port : 0;
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    await new Promise<void>((resolve) => this.server!.close(() => resolve()));
    this.server = null;
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (req.method === 'GET' && (req.url ?? '').endsWith('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'fake-chat' }, { id: 'fake-chat-2' }] }));
      return;
    }
    if (req.method === 'GET' && (req.url ?? '').startsWith('/page')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        '<html><head><title>测试页面</title></head><body><h1>部署手册</h1><p>部署失败时先检查配置文件。</p></body></html>',
      );
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    let body: any = {};
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'bad json' } }));
      return;
    }

    if ((req.url ?? '').endsWith('/embeddings')) {
      const inputs: string[] = Array.isArray(body.input) ? body.input.map(String) : [String(body.input ?? '')];
      // 用少量“概念桶”模拟多语言 embedding：同一桶里的中英文词共享维度。
      const conceptGroups = [
        ['备份', 'backup'],
        ['磁盘', 'disk'],
        ['失败', 'failed', 'failure', 'error'],
        ['部署', 'deploy', 'deployment'],
        ['告警', 'alert', 'alarm'],
        ['docker'],
        ['视频', 'video'],
        ['模型', 'model'],
        ['简洁', 'concise', 'short', 'brief'],
        ['中文', 'chinese', 'mandarin'],
      ];
      const data = inputs.map((text, index) => ({
        index,
        object: 'embedding',
        embedding: conceptGroups.map((group) =>
          group.some((word) => text.toLowerCase().includes(word.toLowerCase())) ? 1 : 0,
        ),
      }));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data, model: body.model ?? 'fake-embed' }));
      return;
    }

    const index = this.requests.length;
    this.requests.push({ body, headers: req.headers });
    const intent = this.planner(body, index);

    if (intent.kind === 'error') {
      res.writeHead(intent.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: intent.message } }));
      return;
    }

    const wantsStream = body.stream === true;

    if (intent.kind === 'raw_sse') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      for (const chunk of intent.chunks) res.write(chunk);
      res.end();
      return;
    }

    if (intent.kind === 'json' || !wantsStream) {
      const content =
        intent.kind === 'json' ? intent.content : intent.kind === 'reply' ? intent.text : (intent.text ?? '');
      const reasoning =
        intent.kind === 'json' || intent.kind === 'reply' || intent.kind === 'tool'
          ? intent.reasoning
          : undefined;
      const reasoningField =
        intent.kind === 'json' || intent.kind === 'reply' || intent.kind === 'tool'
          ? intent.reasoningField ?? 'reasoning'
          : 'reasoning';
      const usage = intent.usage;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: `fake-${index}`,
          object: 'chat.completion',
          model: body.model ?? 'fake',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content,
                ...(reasoning ? { [reasoningField]: reasoning } : {}),
              },
              finish_reason: 'stop',
            },
          ],
          usage: usage ?? { prompt_tokens: 10, completion_tokens: 5 },
        }),
      );
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    const send = (payload: unknown): void => {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };
    const deltaChunk = (delta: Record<string, unknown>, finish: string | null = null): void => {
      send({
        id: `fake-${index}`,
        object: 'chat.completion.chunk',
        model: body.model ?? 'fake',
        choices: [{ index: 0, delta, finish_reason: finish }],
      });
    };

    if (intent.kind === 'reply') {
      if (intent.reasoning) {
        const reasoningField = intent.reasoningField ?? 'reasoning';
        for (const part of splitText(intent.reasoning, 4)) {
          deltaChunk({ [reasoningField]: part });
        }
      }
      const size = intent.chunkSize ?? 6;
      for (const part of splitText(intent.text, size)) {
        if (intent.delayMs) await sleep(intent.delayMs);
        deltaChunk({ content: part });
      }
      deltaChunk({}, 'stop');
      send({ id: `fake-${index}`, choices: [], usage: intent.usage ?? { prompt_tokens: 10, completion_tokens: 5 } });
    } else if (intent.kind === 'tool') {
      if (intent.reasoning) {
        const reasoningField = intent.reasoningField ?? 'reasoning';
        for (const part of splitText(intent.reasoning, 4)) {
          deltaChunk({ [reasoningField]: part });
        }
      }
      if (intent.text) {
        for (const part of splitText(intent.text, 4)) deltaChunk({ content: part });
      }
      intent.calls.forEach((call, callIndex) => {
        deltaChunk({
          tool_calls: [
            {
              index: callIndex,
              id: call.id,
              type: 'function',
              function: { name: call.name, arguments: '' },
            },
          ],
        });
        // 参数分两片发送，模拟真实流式行为
        const half = Math.ceil(call.arguments.length / 2);
        deltaChunk({
          tool_calls: [{ index: callIndex, function: { arguments: call.arguments.slice(0, half) } }],
        });
        deltaChunk({
          tool_calls: [{ index: callIndex, function: { arguments: call.arguments.slice(half) } }],
        });
      });
      deltaChunk({}, 'tool_calls');
      send({ id: `fake-${index}`, choices: [], usage: intent.usage ?? { prompt_tokens: 10, completion_tokens: 5 } });
    }

    res.write('data: [DONE]\n\n');
    res.end();
  }
}
