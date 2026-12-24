import type { TranslationKey } from './i18n';

export type ProviderPreset = {
  id: string;
  labelKey: TranslationKey;
  baseUrl: string;
  apiKeyEnv: string;
  modelHintKey: TranslationKey;
};

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'deepseek',
    labelKey: 'providers.deepseek.name',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    modelHintKey: 'providers.deepseek.modelHint',
  },
  {
    id: 'openai',
    labelKey: 'providers.openai.name',
    baseUrl: 'https://api.openai.com/v1',
    apiKeyEnv: 'OPENAI_API_KEY',
    modelHintKey: 'providers.openaiHint',
  },
  {
    id: 'openrouter',
    labelKey: 'providers.openrouter.name',
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKeyEnv: 'OPENROUTER_API_KEY',
    modelHintKey: 'providers.openrouter.modelHint',
  },
  {
    id: 'siliconflow',
    labelKey: 'providers.siliconflow.name',
    baseUrl: 'https://api.siliconflow.cn/v1',
    apiKeyEnv: 'SILICONFLOW_API_KEY',
    modelHintKey: 'providers.siliconflow.modelHint',
  },
  {
    id: 'dashscope',
    labelKey: 'providers.dashscope.name',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    apiKeyEnv: 'DASHSCOPE_API_KEY',
    modelHintKey: 'providers.dashscope.modelHint',
  },
  {
    id: 'ollama',
    labelKey: 'providers.ollama.name',
    baseUrl: 'http://127.0.0.1:11434/v1',
    apiKeyEnv: '',
    modelHintKey: 'providers.ollama.modelHint',
  },
  {
    id: 'custom',
    labelKey: 'providers.custom.name',
    baseUrl: '',
    apiKeyEnv: '',
    modelHintKey: 'providers.custom.modelHint',
  },
];
