// DESIGN: v2-provider-abstraction.md#autodl-provider
import { IProvider, IPricingProvider } from '../base/types';
import { ClaudeLocalParser } from '../claude/localParser';
import { officialDeepseekPricing } from '../deepseek/pricing';
import { AUTODL_DASHBOARD_URL, AUTODL_MODEL, calculateCost, isAutoDLFlash, isDeepseekPeak } from '../../calc';
import { ConfigService } from '../../config';
import { makeT } from '../../i18n';
import { AutoDLAuthProvider } from './auth';

const currency = { code: 'CNY', symbol: '¥' };
const pricing: IPricingProvider = {
  currency,
  defaultModelName: AUTODL_MODEL,
  getPricing(model, timestamp = Date.now()) {
    const config = ConfigService.getInstance();
    const usd = config.currencyForProvider('autodl').code === 'USD';
    return officialDeepseekPricing(isAutoDLFlash(model) ? 'deepseekFlash' : '', usd,
      isDeepseekPeak(timestamp, config.deepseekOffPeakDates), 0.5);
  },
  calculateCost,
};

export function createAutoDLProvider(): IProvider {
  const t = makeT(ConfigService.getInstance().effectiveLanguage);
  const name = t('provider.autodl');
  return {
    id: 'autodl', displayName: name, currency, pricing,
    localUsage: new ClaudeLocalParser('autodl'),
    auth: new AutoDLAuthProvider(),
    api: { async fetchQuota() { return { ok: false, error: t('usage.quotaUnavailable') }; } },
    ui: { mainIcon: '⚡', statusBarName: name, dashboardTitle: name, displayName: name,
      officialUrl: AUTODL_DASHBOARD_URL, extensionDisplayName: 'AI Status Hub' },
  };
}
