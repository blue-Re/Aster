import { config } from '../config/index.js';
import { ProviderError, isAbortError, type ProviderErrorCategory } from '../runtime/errors.js';
import type {
  ChatProvider,
  ProviderCompletion,
  ProviderMessage,
  ProviderProfile,
  ProviderRequest,
  ProviderStreamEvent,
  ProviderUsage,
  ToolCallPayload,
} from './types.js';

export function normalizeBaseUrl(baseUrl: string): string {
  let base = baseUrl.trim().replace(/\/+$/, '');
  if (base.endsWith('/chat/completions')) base = base.slice(0, -'/chat/completions'.length);
  if (base.endsWith('/v1')) return base;
  return `${base}/v1`;
}

function mapMessage(message: ProviderMessage): Record<string, unknown> {
  const out: Record<string, unknown> = { role: message.role };
  if (message.role === 'assistant' && message.tool_calls && message.tool_calls.length > 0) {
    out.content = message.content ?? null;
    out.tool_calls = message.tool_calls;
  } else {
    out.content = message.content ?? '';
  }
  if (message.role === 'tool') {
    out.tool_call_id = message.tool_call_id;
    if (message.name) out.name = message.name;
  }
  return out;
}

function readUsage(raw: unknown): ProviderUsage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const record = raw as Record<string, unknown>;
  const promptTokens = Number(record.prompt_tokens ?? record.input_tokens);
  const completionTokens = Number(record.completion_tokens ?? record.output_tokens);
  const usage: ProviderUsage = {};
  if (Number.isFinite(promptTokens) && promptTokens > 0) usage.promptTokens = promptTokens;
  if (Number.isFinite(completionTokens) && completionTokens > 0) usage.completionTokens = completionTokens;
  return usage.promptTokens !== undefined || usage.completionTokens !== undefined ? usage : undefined;
}

function readReasoning(raw: Record<string, unknown>): string {
  for (const key of ['reasoning', 'reasoning_content']) {
    const value = raw[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return '';
}

function normalizeToolCalls(raw: unknown): ToolCallPayload[] {
  if (!Array.isArray(raw)) return [];
  const calls: ToolCallPayload[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, any>;
    const name = record.function?.name;
    if (typeof name !== 'string' || !name) continue;
    calls.push({
      id: typeof record.id === 'string' && record.id ? record.id : `call_${Math.random().toString(36).slice(2, 10)}`,
      type: 'function',
      function: {
        name,
        arguments: typeof record.function?.arguments === 'string' ? record.function.arguments : JSON.stringify(record.function?.arguments ?? {}),
      },
    });
  }
  return calls;
}

export type HttpErrorClassification = {
  category: ProviderErrorCategory;
  retryable: boolean;
  hint: string;
  code: string;
};

function classifyHttpFailure(status: number, detail: string): HttpErrorClassification {
  const normalized = detail.toLowerCase();
  if (status === 401 || status === 403) {
    return { category: 'auth', retryable: false, hint: 'API Key 无效或没有权限', code: `http_${status}` };
  }
  if (status === 404) {
    return {
      category: 'not_found',
      retryable: false,
      hint: '模型不存在，或 Base URL 路径不正确',
      code: 'http_404',
    };
  }
  if (status === 429) {
    return { category: 'rate_limit', retryable: true, hint: '请求过于频繁或额度不足', code: 'http_429' };
  }
  if (status === 408 || status === 504) {
    return { category: 'timeout', retryable: true, hint: '模型服务响应超时', code: `http_${status}` };
  }
  if (status >= 500) {
    return { category: 'server', retryable: true, hint: '模型服务暂时不可用', code: `http_${status}` };
  }
  if (
    status === 413 ||
    /context[ _-]?length|maximum context|too many tokens|max[ _-]?tokens.*exceed|输入.*过长|上下文.*(超|长)/i.test(normalized)
  ) {
    return {
      category: 'context_length',
      retryable: false,
      hint: '上下文超过模型限制，请缩短历史、降低输出预算或开启新对话',
      code: 'context_length_exceeded',
    };
  }
  return {
    category: 'invalid_request',
    retryable: false,
    hint: '请求参数不被模型服务接受，请检查模型名、能力和参数',
    code: `http_${status}`,
  };
}

function parseRetryAfter(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(60_000, Math.round(seconds * 1000));
  const timestamp = Date.parse(value);
  if (Number.isFinite(timestamp)) return Math.min(60_000, Math.max(0, timestamp - Date.now()));
  return undefined;
}

export function providerErrorFromResponse(
  status: number,
  bodyText: string,
  headers?: Headers,
): ProviderError {
  let detail = bodyText.slice(0, 500);
  let upstreamCode = '';
  try {
    const parsed = JSON.parse(bodyText);
    detail =
      parsed?.error?.message ??
      parsed?.detail ??
      parsed?.message ??
      (typeof parsed?.error === 'string' ? parsed.error : detail);
    upstreamCode = String(parsed?.error?.code ?? parsed?.code ?? '').trim();
  } catch {
    // 保留原始文本
  }
  const cleanDetail = String(detail).trim();
  const classification = classifyHttpFailure(status, cleanDetail);
  const retryAfterMs = parseRetryAfter(headers?.get('retry-after'));
  return new ProviderError(
    `${classification.hint}（HTTP ${status}）${cleanDetail ? `：${cleanDetail}` : ''}`,
    status,
    classification.retryable,
    {
      category: classification.category,
      code: upstreamCode || classification.code,
      retryAfterMs,
    },
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const RETRY_DELAYS_MS = [500, 1500];

export class OpenAICompatibleProvider implements ChatProvider {
  constructor(private readonly profile: ProviderProfile) {}

  private endpoint(): string {
    if (!this.profile.baseUrl) {
      throw new ProviderError('模型没有配置 Base URL');
    }
    return `${normalizeBaseUrl(this.profile.baseUrl)}/chat/completions`;
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const apiKey = this.profile.apiKey || (this.profile.apiKeyEnv ? process.env[this.profile.apiKeyEnv] : undefined);
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    return headers;
  }

  private body(request: ProviderRequest, stream: boolean): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: request.model,
      messages: request.messages.map(mapMessage),
      stream,
    };
    if (stream) body.stream_options = { include_usage: true };
    if (typeof request.temperature === 'number') body.temperature = request.temperature;
    if (typeof request.maxTokens === 'number' && request.maxTokens > 0) body.max_tokens = request.maxTokens;
    if (request.reasoningEffort && request.reasoningEffort !== 'auto') {
      // Ollama 等布尔型 thinking 模型通过兼容层把 low/medium/high 映射为开启；
      // 应用内的 on 是布尔开关的语义，这里映射到 high，避免发送非标准字面量 "on"。
      body.reasoning_effort = request.reasoningEffort === 'on' ? 'high' : request.reasoningEffort;
    }
    if (request.tools && request.tools.length > 0) body.tools = request.tools;
    return body;
  }

  async *stream(request: ProviderRequest, signal?: AbortSignal): AsyncGenerator<ProviderStreamEvent> {
    for (let attempt = 0; ; attempt += 1) {
      let emittedOutput = false;
      try {
        for await (const event of this.streamOnce(request, signal)) {
          if (event.type === 'text' || event.type === 'reasoning') emittedOutput = true;
          yield event;
        }
        return;
      } catch (error) {
        if (signal?.aborted) throw error;
        const retryable =
          error instanceof ProviderError &&
          error.retryable &&
          !emittedOutput &&
          attempt < RETRY_DELAYS_MS.length;
        if (!retryable) throw error;
        const wait = Math.min(5_000, Math.max(RETRY_DELAYS_MS[attempt], error.retryAfterMs ?? 0));
        await sleep(wait);
      }
    }
  }

  private async *streamOnce(request: ProviderRequest, signal?: AbortSignal): AsyncGenerator<ProviderStreamEvent> {
    const url = this.endpoint();
    const controller = new AbortController();
    let idleTimedOut = false;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;

    const armIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        idleTimedOut = true;
        controller.abort();
      }, config.modelIdleTimeoutMs);
      idleTimer.unref?.();
    };

    const onExternalAbort = () => controller.abort();
    signal?.addEventListener('abort', onExternalAbort, { once: true });
    armIdleTimer();

    try {
      let response: Response;
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: this.headers(),
          body: JSON.stringify(this.body(request, true)),
          signal: controller.signal,
        });
      } catch (error) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        if (idleTimedOut) throw new ProviderError(`模型服务响应超时（${config.modelIdleTimeoutMs} ms）`, undefined, true, { category: 'timeout', code: 'response_timeout' });
        throw new ProviderError(
          `无法连接模型服务 ${url}：${error instanceof Error ? error.message : String(error)}`,
          undefined,
          true,
          { category: 'network', code: 'network_error' },
        );
      }

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw providerErrorFromResponse(response.status, text, response.headers);
      }

      const contentType = response.headers.get('content-type') ?? '';
      if (!contentType.includes('text/event-stream')) {
        // 服务端忽略了 stream 参数，按完整 JSON 处理
        let json: any;
        try {
          json = await response.json();
        } catch (error) {
          throw new ProviderError(
            `模型响应不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
            response.status,
            false,
            { category: 'protocol', code: 'invalid_json' },
          );
        }
        if (!Array.isArray(json?.choices) || json.choices.length === 0) {
          throw new ProviderError(
            '模型响应缺少 choices，可能不是 OpenAI-compatible 对话接口',
            response.status,
            false,
            { category: 'protocol', code: 'invalid_chat_response' },
          );
        }
        const message = json.choices[0]?.message ?? {};
        const content = typeof message.content === 'string' ? message.content : '';
        const reasoning = readReasoning(message);
        if (reasoning) yield { type: 'reasoning', text: reasoning };
        if (content) yield { type: 'text', text: content };
        yield {
          type: 'done',
          content,
          reasoning,
          toolCalls: normalizeToolCalls(message.tool_calls),
          finishReason: json?.choices?.[0]?.finish_reason,
          usage: readUsage(json?.usage),
        };
        return;
      }

      if (!response.body) throw new ProviderError('模型服务返回了空响应体', response.status, false, { category: 'protocol', code: 'empty_body' });

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let content = '';
      let reasoning = '';
      let finishReason: string | undefined;
      let usage: ProviderUsage | undefined;
      let sawDone = false;
      const toolCalls = new Map<number, { id: string; name: string; arguments: string }>();

      const handleEvent = (rawEvent: string): { reasoningDelta: string; textDelta: string } => {
        let reasoningDelta = '';
        let textDelta = '';
        for (const line of rawEvent.split('\n')) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payload = trimmed.slice(5).trim();
          if (!payload) continue;
          if (payload === '[DONE]') {
            sawDone = true;
            continue;
          }
          let chunk: any;
          try {
            chunk = JSON.parse(payload);
          } catch {
            throw new ProviderError(
              `模型流式响应不是合法 JSON：${payload.slice(0, 120)}`,
              undefined,
              false,
              { category: 'protocol', code: 'invalid_sse_json' },
            );
          }
          if (chunk.usage) usage = readUsage(chunk.usage) ?? usage;
          if (chunk.error) {
            const message = typeof chunk.error === 'string' ? chunk.error : chunk.error?.message ?? JSON.stringify(chunk.error);
            throw new ProviderError(`模型服务返回错误：${message}`, undefined, false, { category: 'protocol', code: 'stream_error_event' });
          }
          const choice = chunk.choices?.[0];
          if (!choice) continue;
          if (choice.finish_reason) finishReason = choice.finish_reason;
          const delta = choice.delta ?? {};
          const reasoningPart = readReasoning(delta);
          if (reasoningPart) {
            reasoning += reasoningPart;
            reasoningDelta += reasoningPart;
          }
          if (typeof delta.content === 'string' && delta.content.length > 0) {
            content += delta.content;
            textDelta += delta.content;
          }
          for (const tc of delta.tool_calls ?? []) {
            const index = typeof tc.index === 'number' ? tc.index : 0;
            const acc = toolCalls.get(index) ?? { id: '', name: '', arguments: '' };
            if (tc.id) acc.id = tc.id;
            if (tc.function?.name) acc.name += tc.function.name;
            if (tc.function?.arguments) acc.arguments += tc.function.arguments;
            toolCalls.set(index, acc);
          }
        }
        return { reasoningDelta, textDelta };
      };

      // 为了在 handleEvent 内 yield 文本增量，改成逐事件处理的内联循环
      while (!sawDone) {
        let readResult: ReadableStreamReadResult<Uint8Array>;
        try {
          readResult = await reader.read();
        } catch (error) {
          if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
          if (idleTimedOut) {
            throw new ProviderError(`模型输出中断：超过 ${config.modelIdleTimeoutMs} ms 没有新数据`, undefined, true, { category: 'timeout', code: 'stream_idle_timeout' });
          }
          if (isAbortError(error)) throw error;
          throw new ProviderError(`读取模型输出失败：${error instanceof Error ? error.message : String(error)}`, undefined, true, { category: 'network', code: 'stream_read_error' });
        }
        if (readResult.done) {
          const tail = (buffer + decoder.decode()).trim();
          if (tail) {
            const delta = handleEvent(tail);
            if (delta.reasoningDelta) yield { type: 'reasoning', text: delta.reasoningDelta };
            if (delta.textDelta) yield { type: 'text', text: delta.textDelta };
          }
          break;
        }
        armIdleTimer();
        buffer += decoder.decode(readResult.value, { stream: true });
        buffer = buffer.replace(/\r\n/g, '\n');

        let boundary = buffer.indexOf('\n\n');
        while (boundary !== -1) {
          const rawEvent = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          boundary = buffer.indexOf('\n\n');

          const delta = handleEvent(rawEvent);
          if (delta.reasoningDelta) yield { type: 'reasoning', text: delta.reasoningDelta };
          if (delta.textDelta) yield { type: 'text', text: delta.textDelta };
          if (sawDone) break;
        }
      }

      if (!sawDone && !finishReason) {
        throw new ProviderError(
          '模型输出连接意外中断，未收到结束标记',
          undefined,
          true,
          { category: 'network', code: 'stream_interrupted' },
        );
      }

      const calls: ToolCallPayload[] = [...toolCalls.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, tc], index) => ({
          id: tc.id || `call_${Date.now()}_${index}`,
          type: 'function' as const,
          function: { name: tc.name, arguments: tc.arguments || '{}' },
        }))
        .filter((call) => call.function.name);

      yield { type: 'done', content, reasoning, toolCalls: calls, finishReason, usage };
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
      signal?.removeEventListener('abort', onExternalAbort);
    }
  }

  async complete(request: ProviderRequest, signal?: AbortSignal): Promise<ProviderCompletion> {
    const url = this.endpoint();
    const timeout = AbortSignal.timeout(config.internalModelTimeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(this.body(request, false)),
        signal: combined,
      });
    } catch (error) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      if (isAbortError(error)) throw new ProviderError(`模型调用超时（${config.internalModelTimeoutMs} ms）`, undefined, true, { category: 'timeout', code: 'request_timeout' });
      throw new ProviderError(`无法连接模型服务 ${url}：${error instanceof Error ? error.message : String(error)}`, undefined, true, { category: 'network', code: 'network_error' });
    }

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw providerErrorFromResponse(response.status, text, response.headers);
    }

    let json: any;
    try {
      json = await response.json();
    } catch (error) {
      throw new ProviderError(
        `模型响应不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
        response.status,
        false,
        { category: 'protocol', code: 'invalid_json' },
      );
    }
    if (!Array.isArray(json?.choices) || json.choices.length === 0) {
      throw new ProviderError(
        '模型响应缺少 choices，可能不是 OpenAI-compatible 对话接口',
        response.status,
        false,
        { category: 'protocol', code: 'invalid_chat_response' },
      );
    }
    const message = json.choices[0]?.message ?? {};
    const content = typeof message.content === 'string' ? message.content : '';
    return { content, usage: readUsage(json?.usage) };
  }
}
