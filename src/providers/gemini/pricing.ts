// DESIGN: v2-provider-abstraction.md#gemini-pricing
// AGENTS: keep-minimal

import { IPricingProvider, Currency, TokenPricing, TokenUsage } from '../base/types';
import { ConfigService } from '../../config';
import { pricingModelKey } from '../../calc';
import { ClaudePricingProvider } from '../claude/pricing';

const USD: Currency = { code: 'USD', symbol: '$' };

export const DEFAULT_GEMINI_PRICING: Record<string, TokenPricing> = {
  gemini4Neon: {
    inputPerMillion: 2.00,
    outputPerMillion: 12.00,
    cacheReadPerMillion: 0.20,
    cacheCreatePerMillion: 0,
  },
  gemini4Carbon: {
    inputPerMillion: 2.00,
    outputPerMillion: 12.00,
    cacheReadPerMillion: 0.20,
    cacheCreatePerMillion: 0,
  },
  gemini4Hydrogen: {
    inputPerMillion: 0.75,
    outputPerMillion: 3.75,
    cacheReadPerMillion: 0.075,
    cacheCreatePerMillion: 0,
  },
  geminiHelium: {
    inputPerMillion: 0.75,
    outputPerMillion: 3.75,
    cacheReadPerMillion: 0.075,
    cacheCreatePerMillion: 0,
  },
  gemini3_1Pro: {
    inputPerMillion: 2.00,
    outputPerMillion: 12.00,
    cacheReadPerMillion: 0.20,
    cacheCreatePerMillion: 0,
  },
  gemini3Flash: {
    inputPerMillion: 0.75,
    outputPerMillion: 3.75,
    cacheReadPerMillion: 0.075,
    cacheCreatePerMillion: 0,
  },
  gemini2_5Pro: {
    inputPerMillion: 1.25,
    outputPerMillion: 10.00,
    cacheReadPerMillion: 0.125,
    cacheCreatePerMillion: 0,
  },
  gemini2_5Flash: {
    inputPerMillion: 0.30,
    outputPerMillion: 2.50,
    cacheReadPerMillion: 0.03,
    cacheCreatePerMillion: 0,
  },
  gemini2_5FlashLite: {
    inputPerMillion: 0.10,
    outputPerMillion: 0.40,
    cacheReadPerMillion: 0.01,
    cacheCreatePerMillion: 0,
  },
  gemini2_0Flash: {
    inputPerMillion: 0.10,
    outputPerMillion: 0.40,
    cacheReadPerMillion: 0.025,
    cacheCreatePerMillion: 0,
  },
  gemini2_0FlashLite: {
    inputPerMillion: 0.075,
    outputPerMillion: 0.30,
    cacheReadPerMillion: 0.0075,
    cacheCreatePerMillion: 0,
  },
};

export class GeminiPricingProvider implements IPricingProvider {
  readonly currency = USD;
  readonly defaultModelName = 'gemini-2.5-pro';
  private readonly claudePricing = new ClaudePricingProvider();

  getPricing(modelName: string): TokenPricing {
    const m = modelName.toLowerCase();
    // Antigravity sessions can also invoke Claude models; reuse Claude USD rates for accurate cost estimates.
    if (m.includes('claude') || m.includes('fable') || m.includes('mythos') || m.includes('opus') || m.includes('sonnet') || m.includes('haiku')) {
      return this.claudePricing.getPricing(modelName);
    }
    const key = pricingModelKey(modelName, 'gemini');
    const defaults = DEFAULT_GEMINI_PRICING[key] ?? DEFAULT_GEMINI_PRICING.gemini2_5Pro;
    return ConfigService.getInstance().getPricing(modelName, 'gemini', defaults, key);
  }

  calculateCost(usage: TokenUsage, pricing: TokenPricing): number {
    const inputCost = (usage.inputOther * pricing.inputPerMillion) / 1_000_000;
    const outputCost = (usage.output * pricing.outputPerMillion) / 1_000_000;
    const cacheReadCost = (usage.inputCacheRead * pricing.cacheReadPerMillion) / 1_000_000;
    const cacheCreateCost = (usage.inputCacheCreation * pricing.cacheCreatePerMillion) / 1_000_000;
    return inputCost + outputCost + cacheReadCost + cacheCreateCost;
  }
}
