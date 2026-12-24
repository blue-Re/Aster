import type { ReasoningEffort } from '@aster/contracts';

export type ToolCallPayload = {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
};

export type ProviderContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export type ProviderMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | ProviderContentPart[] | null;
  tool_calls?: ToolCallPayload[];
  tool_call_id?: string;
  name?: string;
};

export type ProviderTool = {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

export type ProviderRequest = {
  model: string;
  messages: ProviderMessage[];
  tools?: ProviderTool[];
  temperature?: number;
  maxTokens?: number;
  /** 模型声明的推理档位；undefined / auto 时不发送控制字段 */
  reasoningEffort?: ReasoningEffort;
};

export type ProviderUsage = {
  promptTokens?: number;
  completionTokens?: number;
};

export type ProviderStreamEvent =
  | { type: 'reasoning'; text: string }
  | { type: 'text'; text: string }
  | {
      type: 'done';
      content: string;
      reasoning?: string;
      toolCalls: ToolCallPayload[];
      finishReason?: string;
      usage?: ProviderUsage;
    };

export type ProviderCompletion = {
  content: string;
  usage?: ProviderUsage;
};

export interface ChatProvider {
  /** 流式对话。失败重试由实现方负责（仅在尚未输出文本时重试可重试错误）。 */
  stream(request: ProviderRequest, signal?: AbortSignal): AsyncIterable<ProviderStreamEvent>;
  /** 非流式一次性补全（用于摘要、记忆提炼等内部调用）。 */
  complete(request: ProviderRequest, signal?: AbortSignal): Promise<ProviderCompletion>;
}

export type ProviderProfile = {
  providerType: 'mock' | 'openai_compatible';
  modelName: string;
  baseUrl?: string | null;
  apiKeyEnv?: string | null;
  /** 安全存储里的明文密钥（仅内存，由 OS Keychain / 本地密钥文件解出） */
  apiKey?: string | null;
};
