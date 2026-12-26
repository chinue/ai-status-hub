// DESIGN: v2-provider-abstraction.md#codex-pricing
// AGENTS: keep-minimal | no-disk-IO

import { IPricingProvider, Currency, TokenPricing, TokenUsage } from '../base/types';
import { isGpt56SolPromotion, pricingModelKey } from '../../calc';
import { DEFAULT_KIMI_PRICING } from '../kimi/pricing';
import { ConfigService } from '../../config';

export class CodexPricingProvider implements IPricingProvider {
  readonly currency: Currency = { code: 'USD', symbol: '$' };
  readonly defaultModelName = 'gpt-5';

  getPricing(modelName: string, timestamp?: number): TokenPricing {
    const key = pricingModelKey(modelName);
    const config = ConfigService.getInstance();
    if (Object.prototype.hasOwnProperty.call(DEFAULT_KIMI_PRICING, key)) {
      const defaults = DEFAULT_KIMI_PRICING[key as keyof typeof DEFAULT_KIMI_PRICING];
      const cny = config.getPricing(modelName, 'kimi', defaults, key);
      const rate = config.codexCnyPerUsd;
      return {
        inputPerMillion: cny.inputPerMillion / rate, outputPerMillion: cny.outputPerMillion / rate,
        cacheReadPerMillion: cny.cacheReadPerMillion / rate, cacheCreatePerMillion: cny.cacheCreatePerMillion / rate,
      };
    }
    const promo = key === 'gpt5_6Sol' && isGpt56SolPromotion(timestamp)
      ? { inputPerMillion: 4, outputPerMillion: 20, cacheReadPerMillion: 0.4, cacheCreatePerMillion: 5 }
      : undefined;
    return config.getPricing(modelName, 'codex', promo, key);
  }

  calculateCost(usage: TokenUsage, pricing: TokenPricing): number {
    const cost = (
      (usage.inputOther / 1_000_000) * pricing.inputPerMillion +
      (usage.output / 1_000_000) * pricing.outputPerMillion +
      (usage.inputCacheRead / 1_000_000) * pricing.cacheReadPerMillion +
      (usage.inputCacheCreation / 1_000_000) * pricing.cacheCreatePerMillion
    );
    return isFinite(cost) && cost >= 0 ? cost : 0;
  }
}
