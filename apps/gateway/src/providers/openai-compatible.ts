import { config } from '../config/index.js';
import { ProviderError, isAbortError } from '../runtime/errors.js';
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

function providerErrorFromResponse(status: number, bodyText: string): ProviderError {
  let detail = bodyText.slice(0, 500);
  try {
    const parsed = JSON.parse(bodyText);
    detail =
      parsed?.error?.message ??
      parsed?.detail ??
      parsed?.message ??
      (typeof parsed?.error === 'string' ? parsed.error : detail);
  } catch {
    // 保留原始文本
  }
  const retryable = status === 408 || status === 429 || status >= 500;
  return new ProviderError(`模型服务返回 ${status}：${String(detail).trim() || '无详细信息'}`, status, retryable);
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
      body.reasoning_effort = request.reasoningEffort;
    }
    if (request.tools && request.tools.length > 0) body.tools = request.tools;
    return body;
  }

  async *stream(request: ProviderRequest, signal?: AbortSignal): AsyncGenerator<ProviderStreamEvent> {
    for (let attempt = 0; ; attempt += 1) {
      let emittedText = false;
      try {
        for await (const event of this.streamOnce(request, signal)) {
          if (event.type === 'text') emittedText = true;
          yield event;
        }
        return;
      } catch (error) {
        if (signal?.aborted) throw error;
        const retryable =
          error instanceof ProviderError &&
          error.retryable &&
          !emittedText &&
          attempt < RETRY_DELAYS_MS.length;
        if (!retryable) throw error;
        await sleep(RETRY_DELAYS_MS[attempt]);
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
        if (idleTimedOut) throw new ProviderError(`模型服务响应超时（${config.modelIdleTimeoutMs} ms）`, undefined, true);
        throw new ProviderError(
          `无法连接模型服务 ${url}：${error instanceof Error ? error.message : String(error)}`,
          undefined,
          true,
        );
      }

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw providerErrorFromResponse(response.status, text);
      }

      const contentType = response.headers.get('content-type') ?? '';
      if (!contentType.includes('text/event-stream')) {
        // 服务端忽略了 stream 参数，按完整 JSON 处理
        const json = (await response.json()) as any;
        const message = json?.choices?.[0]?.message ?? {};
        const content = typeof message.content === 'string' ? message.content : '';
        if (content) yield { type: 'text', text: content };
        yield {
          type: 'done',
          content,
          toolCalls: normalizeToolCalls(message.tool_calls),
          finishReason: json?.choices?.[0]?.finish_reason,
          usage: readUsage(json?.usage),
        };
        return;
      }

      if (!response.body) throw new ProviderError('模型服务返回了空响应体');

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let content = '';
      let finishReason: string | undefined;
      let usage: ProviderUsage | undefined;
      let sawDone = false;
      const toolCalls = new Map<number, { id: string; name: string; arguments: string }>();

      const handleEvent = (rawEvent: string): void => {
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
            continue;
          }
          if (chunk.usage) usage = readUsage(chunk.usage) ?? usage;
          if (chunk.error) {
            const message = typeof chunk.error === 'string' ? chunk.error : chunk.error?.message ?? JSON.stringify(chunk.error);
            throw new ProviderError(`模型服务返回错误：${message}`);
          }
          const choice = chunk.choices?.[0];
          if (!choice) continue;
          if (choice.finish_reason) finishReason = choice.finish_reason;
          const delta = choice.delta ?? {};
          if (typeof delta.content === 'string' && delta.content.length > 0) {
            content += delta.content;
            // 注意：这里通过返回值让外层 yield，见下方 pending 机制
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
      };

      // 为了在 handleEvent 内 yield 文本增量，改成逐事件处理的内联循环
      while (!sawDone) {
        let readResult: ReadableStreamReadResult<Uint8Array>;
        try {
          readResult = await reader.read();
        } catch (error) {
          if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
          if (idleTimedOut) {
            throw new ProviderError(`模型输出中断：超过 ${config.modelIdleTimeoutMs} ms 没有新数据`, undefined, true);
          }
          if (isAbortError(error)) throw error;
          throw new ProviderError(`读取模型输出失败：${error instanceof Error ? error.message : String(error)}`, undefined, true);
        }
        if (readResult.done) break;
        armIdleTimer();
        buffer += decoder.decode(readResult.value, { stream: true });
        buffer = buffer.replace(/\r\n/g, '\n');

        let boundary = buffer.indexOf('\n\n');
        while (boundary !== -1) {
          const rawEvent = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          boundary = buffer.indexOf('\n\n');

          const before = content.length;
          handleEvent(rawEvent);
          if (content.length > before) {
            yield { type: 'text', text: content.slice(before) };
          }
          if (sawDone) break;
        }
      }

      const calls: ToolCallPayload[] = [...toolCalls.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, tc], index) => ({
          id: tc.id || `call_${Date.now()}_${index}`,
          type: 'function' as const,
          function: { name: tc.name, arguments: tc.arguments || '{}' },
        }))
        .filter((call) => call.function.name);

      yield { type: 'done', content, toolCalls: calls, finishReason, usage };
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
      if (isAbortError(error)) throw new ProviderError(`模型调用超时（${config.internalModelTimeoutMs} ms）`, undefined, true);
      throw new ProviderError(`无法连接模型服务 ${url}：${error instanceof Error ? error.message : String(error)}`, undefined, true);
    }

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw providerErrorFromResponse(response.status, text);
    }

    const json = (await response.json()) as any;
    const message = json?.choices?.[0]?.message ?? {};
    const content = typeof message.content === 'string' ? message.content : '';
    return { content, usage: readUsage(json?.usage) };
  }
}
