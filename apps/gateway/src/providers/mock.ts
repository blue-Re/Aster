import type {
  ChatProvider,
  ProviderCompletion,
  ProviderRequest,
  ProviderStreamEvent,
} from './types.js';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function messageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (!part || typeof part !== 'object') return '';
      const item = part as { type?: string; text?: string };
      if (item.type === 'text') return item.text ?? '';
      if (item.type === 'image_url') return '[image]';
      return '';
    })
    .filter(Boolean)
    .join(' ');
}

/** 离线诊断用 provider：不连接任何真实模型，确定性地回显输入。 */
export class MockProvider implements ChatProvider {
  async *stream(request: ProviderRequest, signal?: AbortSignal): AsyncGenerator<ProviderStreamEvent> {
    const last = request.messages[request.messages.length - 1];
    const lastUser = [...request.messages].reverse().find((message) => message.role === 'user');
    const reply =
      last?.role === 'tool'
        ? `工具返回了：${String(last.content).slice(0, 200)}\n\n（离线诊断模式，未连接真实模型）`
        : `这是离线诊断模式的回答，当前没有连接真实模型。\n\n收到的消息：${messageText(lastUser?.content).slice(0, 200)}`;

    for (let i = 0; i < reply.length; i += 8) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      yield { type: 'text', text: reply.slice(i, i + 8) };
      await sleep(5);
    }
    yield { type: 'done', content: reply, toolCalls: [], usage: {} };
  }

  async complete(request: ProviderRequest): Promise<ProviderCompletion> {
    return { content: `（离线诊断模式）收到 ${request.messages.length} 条消息`, usage: {} };
  }
}
