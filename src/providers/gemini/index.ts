// DESIGN: v2-provider-abstraction.md#gemini-provider
// AGENTS: keep-minimal

import { IProvider } from '../base/types';
import { AgyCliRunner } from './agyCli';
import { GeminiAuthProvider } from './auth';
import { GeminiApiProvider } from './api';
import { GeminiLocalParser } from './localParser';
import { GeminiPricingProvider } from './pricing';
import { geminiUIProvider } from './ui';

export function createGeminiProvider(): IProvider {
  const agyCli = new AgyCliRunner();
  const auth = new GeminiAuthProvider({ agyCli });
  return {
    id: 'gemini',
    displayName: 'Gemini',
    currency: { code: 'USD', symbol: '$' },
    auth,
    api: new GeminiApiProvider(undefined, process.env, agyCli, ok => auth.setAgyAuthenticated(ok)),
    localUsage: new GeminiLocalParser(),
    pricing: new GeminiPricingProvider(),
    ui: geminiUIProvider,
  };
}
