import { MockProvider } from './mock.js';
import { OpenAICompatibleProvider } from './openai-compatible.js';
import type { ChatProvider, ProviderProfile } from './types.js';

export function getProvider(profile: ProviderProfile): ChatProvider {
  if (profile.providerType === 'mock' || profile.modelName === 'mock') {
    return new MockProvider();
  }
  return new OpenAICompatibleProvider(profile);
}
