export type ProviderPreset = {
  id: string;
  label: string;
  baseUrl: string;
  apiKeyEnv: string;
  modelHint: string;
};

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    modelHint: 'deepseek-chat',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    apiKeyEnv: 'OPENAI_API_KEY',
    modelHint: '以服务商文档为准',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKeyEnv: 'OPENROUTER_API_KEY',
    modelHint: 'provider/model-name',
  },
  {
    id: 'siliconflow',
    label: '硅基流动 SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    apiKeyEnv: 'SILICONFLOW_API_KEY',
    modelHint: 'deepseek-ai/DeepSeek-V3',
  },
  {
    id: 'dashscope',
    label: '通义千问 DashScope（兼容模式）',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    apiKeyEnv: 'DASHSCOPE_API_KEY',
    modelHint: 'qwen-plus',
  },
  {
    id: 'ollama',
    label: '本机 Ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    apiKeyEnv: '',
    modelHint: 'qwen2.5:3b',
  },
  {
    id: 'custom',
    label: '自定义（OpenAI-compatible）',
    baseUrl: '',
    apiKeyEnv: '',
    modelHint: '模型名称',
  },
];
