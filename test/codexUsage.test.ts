// DESIGN: v2-test-design.md#codex-usage
import { expect } from 'chai';
import { codexRateLimitsToQuota, formatProviderStatus, isCodexOfficialModel, parseCodexUsage } from '../src/calc';
import { CodexLocalParser } from '../src/providers/codex/localParser';
import { CodexPricingProvider } from '../src/providers/codex/pricing';
import { LocalUsageService } from '../src/services/localUsageService';
import { DashboardPanel } from '../src/presenters/dashboard';
import { Scheduler } from '../src/services/scheduler';
import { StatusBarPresenter } from '../src/presenters/statusBar';
import { makeT } from '../src/i18n';
import { Store, defaultState } from '../src/store';

describe('Codex weekly-only usage', () => {
  const now = Date.now();
  const weekly = { used_percent: 15, window_minutes: 10080, resets_at: (now + 86400000) / 1000 };
  it('includes the first post-reset request in Codex weekly totals', async () => {
    const service = new LocalUsageService();
    service.setProvider({ id: 'codex', pricing: new CodexPricingProvider(), localUsage: {
      scanSessions: async () => [now - 1001, now - 1000].map(timestamp => ({
        timestamp, inputOther: 100, output: 20, inputCacheRead: 10, inputCacheCreation: 0, messageId: String(timestamp),
      })),
    } } as any);
    const usage = await service.getLocalUsage({ weeklyStartMs: now - 1000, weeklyResetAtMs: now + 86400000 });
    expect(usage.requests7d).to.equal(1);
    expect(usage.tokensIn7d).to.equal(100);
    expect(usage.cost7d).to.equal(usage.costThisCycle).and.to.be.greaterThan(0);
    expect(usage.requests5h).to.equal(2);
  });
  it('maps a primary weekly window without inventing a five-hour limit', () => {
    const q = codexRateLimitsToQuota({ primary: weekly }, now);
    expect(q.weeklyUsedPct).to.equal(15);
    expect(q.weeklyResetAt).to.equal(weekly.resets_at * 1000);
    expect(q.has5hLimit).to.equal(false);
    expect(q.windowLimit).to.equal(0);
  });
  it('preserves Plus five-hour and weekly windows, including legacy records', () => {
    for (const primary of [{ used_percent: 12, window_minutes: 300 }, { used_percent: 12 }]) {
      const q = codexRateLimitsToQuota({ primary, secondary: weekly }, now);
      expect(q.has5hLimit).to.equal(true);
      expect(q.windowUsedPct).to.equal(12);
      expect(q.weeklyUsedPct).to.equal(15);
    }
  });
  it('does not infer a weekly quota from an unknown explicit window length', () => {
    expect(codexRateLimitsToQuota({ primary: { used_percent: 12, window_minutes: 60 } }, now).weeklyLimit).to.equal(0);
    expect(codexRateLimitsToQuota({}, now).has5hLimit).to.equal(false);
  });
  it('maps weekly-only API usage using the window duration', () => {
    const q = parseCodexUsage({ rate_limit: { primary_window: {
      used_percent: 15, limit_window_seconds: 604800, reset_after_seconds: 86400,
    } } }, now);
    expect(q?.weeklyUsedPct).to.equal(15);
    expect(q?.has5hLimit).to.equal(false);
  });

  it('exposes five-hour row visibility in dashboard updates', () => {
    const usage = (DashboardPanel.prototype as any).buildKimiUsageData.call({}, {
      ...defaultState(), activeProvider: 'codex', quota: { has5hLimit: false, weeklyLimit: 100 },
    });
    expect(usage.has5hLimit).to.equal(false);
  });
  it('computes nonzero estimated costs from current Codex token events', async () => {
    const parser = new CodexLocalParser();
    const entries = (parser as any).parseText(JSON.stringify({
      type: 'event_msg', timestamp: new Date(now).toISOString(), payload: {
        type: 'token_count', info: { last_token_usage: { input_tokens: 10000, cached_input_tokens: 8000, output_tokens: 1000 } },
      },
    }), now);
    const service = new LocalUsageService();
    service.setProvider({ localUsage: { scanSessions: async () => entries }, pricing: new CodexPricingProvider() } as any);
    const usage = await service.getLocalUsage();
    expect(usage.entries).to.have.length(1);
    expect(usage.costToday).to.be.greaterThan(0);
    expect(usage.cost7d).to.be.greaterThan(0);
  });
});


describe('dashboard cost refresh', () => {
  it('publishes newly scanned cost entries during short ticks', async () => {
    const store = new Store();
    const entries = [{ timestamp: Date.now(), inputOther: 1000, output: 100, inputCacheRead: 0, inputCacheCreation: 0, cost: 0.01, messageId: 'new' }];
    const usage = { entries, cost5h: 0.01, cost7d: 0.01, costToday: 0.01, costThisCycle: 0.01 };
    await (Scheduler.prototype as any).doShortTick.call({
      store, stateWindowAnchors: () => ({}), config: { dataRetentionDays: 365, apiHistoryMaxEntries: 10 },
      localUsageService: { getLocalUsage: async () => usage, getRateLimits: async () => null },
    });
    expect(store.getState().usageEntries).to.deep.equal(entries);
  });
});

it('omits the five-hour status cell for weekly-only quotas', () => {
  const quota = codexRateLimitsToQuota({primary: {used_percent: 15, window_minutes: 10080}}, Date.now());
  const text = formatProviderStatus({...defaultState(), activeProvider: 'codex', quota}, 'X', 'Codex', 'percent');
  expect(text).to.include('15.00%');
  expect(text).not.to.include('5️⃣');
});

describe('weekly-only local statistics', () => {
  it('keeps existing recent costs inside the five-hour analysis window', async () => {
    const now = Date.now();
    const quota = codexRateLimitsToQuota({ primary: { used_percent: 15, window_minutes: 10080 } }, now);
    const service = new LocalUsageService();
    service.setProvider({
      pricing: new CodexPricingProvider(),
      localUsage: { scanSessions: async () => [{ timestamp: now - 3600000, inputOther: 10000, output: 1000, inputCacheRead: 0, inputCacheCreation: 0, cost: 0, messageId: 'recent' }] },
    } as any);
    const usage = await service.getLocalUsage({ windowResetAtMs: quota.windowResetAt });
    expect(usage.cost5h).to.be.greaterThan(0);
  });

  it('uses a rolling analysis window even when old quota anchors are cached', () => {
    const store = new Store();
    const now = Date.now();
    const quota = codexRateLimitsToQuota({ primary: { used_percent: 15, window_minutes: 10080 } }, now);
    store.dispatch({ type: 'API_SUCCESS', payload: quota });
    store.dispatch({ type: 'WINDOW_ANCHORS_SET', payload: {
      providerId: 'codex', window5hStartMs: now, window5hResetAtMs: now + 18000000,
      window7dStartMs: now - 86400000, window7dResetAtMs: now + 6 * 86400000, updatedAt: now, source: 'api',
    } });
    const target = { store, currentProviderId: () => 'codex' };
    const anchors = (Scheduler.prototype as any).stateWindowAnchors.call(target, now);
    expect(anchors.window5hStartMs).to.equal(now - 18000000);
    expect(anchors.window7dStartMs).to.equal(now - 86400000);
    const starts = (DashboardPanel.prototype as any).resolveDashboardWindowStarts.call({}, store.getState(), now);
    expect(starts.window5hStart).to.equal(now - 18000000);
  });

  for (const locale of ['en', 'zh-CN'] as const) {
    it(`hides every five-hour tooltip row while preserving weekly and daily usage (${locale})`, async () => {
      const store = new Store();
      store.dispatch({ type: 'UI_SET_LANGUAGE', payload: locale });
      store.dispatch({ type: 'API_SUCCESS', payload: codexRateLimitsToQuota({ primary: { used_percent: 15, window_minutes: 10080 } }, Date.now()) });
      store.dispatch({ type: 'LOCAL_ESTIMATE', payload: { requests5h: 1, requests7d: 1, cost5h: 1, cost7d: 2, costToday: 1 } });
      const presenter = new StatusBarPresenter(store);
      const t = makeT(locale);
      try {
        const tooltip = await (presenter as any).buildTooltip(store.getState());
        expect(tooltip.value).not.to.include(t('tooltip.window5h'));
        expect(tooltip.value).not.to.include(t('tooltip.table.row.5h'));
        expect(tooltip.value).to.include(t('tooltip.window7d'));
        expect(tooltip.value).to.include(t('tooltip.table.row.7d'));
        expect(tooltip.value).to.include(t('tooltip.table.row.today'));
      } finally { presenter.dispose(); }
    });
  }
});

describe('Codex third-party model isolation', () => {
  it('classifies official OpenAI models separately from third-party models', () => {
    for (const m of [undefined, '', 'gpt-6.3-astra', 'gpt-5.3-codex', 'gpt5.5', 'GPT-5.5', 'codex-mini-latest', 'o3-mini']) {
      expect(isCodexOfficialModel(m)).to.equal(true, String(m));
    }
    for (const m of ['k3.2-flash', 'kimi-for-coding', 'k3', 'glm-5.3', 'deepseek-chat']) {
      expect(isCodexOfficialModel(m)).to.equal(false, m);
    }
  });

  it('excludes third-party costs from official-only aggregates while keeping entries', async () => {
    const now = Date.now();
    const service = new LocalUsageService();
    service.setProvider({ id: 'codex', pricing: new CodexPricingProvider(), localUsage: {
      scanSessions: async () => [
        { timestamp: now - 1000, inputOther: 1000000, output: 100000, inputCacheRead: 0, inputCacheCreation: 0, messageId: 'official', model: 'gpt-6.3-astra' },
        { timestamp: now - 500, inputOther: 1000000, output: 100000, inputCacheRead: 0, inputCacheCreation: 0, messageId: 'third', model: 'k3.2-flash' },
      ],
    } } as any);
    const usage = await service.getLocalUsage({ weeklyStartMs: now - 86400000, windowResetAtMs: now + 3600000 });
    expect(usage.entries).to.have.length(2);
    expect(usage.officialCostThisCycle).to.be.greaterThan(0);
    expect(usage.officialCost5h).to.be.closeTo(usage.officialCostThisCycle, 1e-9);
    expect(usage.costThisCycle).to.be.greaterThan(usage.officialCostThisCycle);
    expect(usage.cost5h).to.be.greaterThan(usage.officialCost5h);
  });

  it('sets officialCost equal to total cost for non-Codex providers', async () => {
    const now = Date.now();
    const service = new LocalUsageService();
    service.setProvider({ id: 'kimi', pricing: new CodexPricingProvider(), localUsage: {
      scanSessions: async () => [
        { timestamp: now - 1000, inputOther: 10000, output: 1000, inputCacheRead: 0, inputCacheCreation: 0, messageId: 'a', model: 'k3.2-flash' },
      ],
    } } as any);
    const usage = await service.getLocalUsage({ weeklyStartMs: now - 86400000, windowResetAtMs: now + 3600000 });
    expect(usage.officialCostThisCycle).to.equal(usage.costThisCycle);
    expect(usage.officialCost5h).to.equal(usage.cost5h);
  });

  it('uses official-only cost for short-tick quota estimates', async () => {
    const store = new Store();
    store.dispatch({ type: 'LOCAL_ESTIMATE', payload: {
      weeklyPct: 20, weeklyP: 20, weeklyC: 10, weeklyK: 1,
      windowPct: 10, windowP: 10, windowC: 5, windowK: 2,
    } as any });
    const now = Date.now();
    const entries = [{ timestamp: now, inputOther: 100, output: 10, inputCacheRead: 0, inputCacheCreation: 0, cost: 1000, messageId: 'mix' }];
    const usage = {
      entries, cost5h: 1000, cost7d: 1000, costToday: 1000, costThisCycle: 1000,
      officialCost5h: 5, officialCostThisCycle: 10,
    };
    await (Scheduler.prototype as any).doShortTick.call({
      store, stateWindowAnchors: () => ({}), config: { dataRetentionDays: 365, apiHistoryMaxEntries: 10 },
      localUsageService: { getLocalUsage: async () => usage, getRateLimits: async () => null },
    });
    const le = store.getState().localEstimate!;
    expect(le.weeklyPct).to.be.closeTo(20, 1e-9);
    expect(le.windowPct).to.be.closeTo(10, 1e-9);
  });

  it('calibrates API estimators with official-only cost in processQuotaData', async () => {
    const store = new Store();
    const now = Date.now();
    const quota = codexRateLimitsToQuota({ primary: { used_percent: 30, window_minutes: 10080, resets_at: (now + 86400000) / 1000 } }, now);
    const context = {
      store,
      currentProviderId: () => 'codex',
      anchorsFromResets: () => ({ providerId: 'codex', window5hStartMs: now - 3600000, window5hResetAtMs: now + 3600000, window7dStartMs: now - 86400000, window7dResetAtMs: now + 86400000, updatedAt: now, source: 'api' }),
      localUsageService: { getLocalUsage: async () => ({ entries: [{}], cost5h: 500, costThisCycle: 500, officialCost5h: 20, officialCostThisCycle: 40 }), getRateLimits: async () => null },
      cacheService: { write: async () => undefined, writeWindowAnchors: async () => undefined },
      config: { dataRetentionDays: 365, apiHistoryMaxEntries: 10 },
    };
    await (Scheduler.prototype as any).processQuotaData.call(context, quota, now, 'api', false, undefined, undefined);
    const le = store.getState().localEstimate!;
    expect(le.weeklyC).to.be.closeTo(40, 1e-9);
    expect(le.windowC).to.be.closeTo(20, 1e-9);
  });

  it('ignores rate_limits snapshots with null windows when tracking latestRateLimits', () => {
    const parser = new CodexLocalParser();
    const now = Date.now();
    const ts = new Date(now).toISOString();
    const later = new Date(now + 60000).toISOString();
    const info = { total_token_usage: { input_tokens: 1000, output_tokens: 10 }, last_token_usage: { input_tokens: 1000, output_tokens: 10 } };
    const officialRl = { limit_id: 'codex', primary: { used_percent: 34, window_minutes: 10080, resets_at: (now + 86400000) / 1000 } };
    const lines = [
      JSON.stringify({ type: 'turn_context', timestamp: ts, payload: { model: 'gpt-6.3-astra' } }),
      JSON.stringify({ type: 'event_msg', timestamp: ts, payload: { type: 'token_count', info, rate_limits: officialRl } }),
      JSON.stringify({ type: 'turn_context', timestamp: later, payload: { model: 'k3.2-flash' } }),
      JSON.stringify({ type: 'event_msg', timestamp: later, payload: { type: 'token_count', info, rate_limits: { limit_id: 'codex', primary: null, secondary: null } } }),
    ].join('\n');
    (parser as any).parseText(lines, now + 60000);
    expect((parser as any).latestRateLimits?.primary?.used_percent).to.equal(34);
  });
});

describe('Codex quota fallback safeguards', () => {
  it('keeps only valid Codex snapshots and weekly samples', () => {
    const now = Date.now();
    const primary = { used_percent: 34, window_minutes: 10080, resets_at: Math.floor(now / 1000) + 86400 };
    for (const [model, limit_id, window] of [
      ['gpt-5', 'other', primary], ['k3.2-flash', 'codex', primary], ['gpt-5', 'codex', {}],
      ...[null, '', '16bad', -1, 101, true].map(used_percent => ['gpt-5', 'codex', { ...primary, used_percent }]),
    ]) {
      const parser = new CodexLocalParser() as any;
      const lines = [{ type: 'turn_context', payload: { model } },
        { type: 'event_msg', timestamp: new Date(now).toISOString(),
          payload: { type: 'token_count', rate_limits: { limit_id, primary: window } } }];
      parser.parseText(lines.map(line => JSON.stringify(line)).join('\n'), now);
      expect(parser.latestRateLimits).to.equal(null);
      expect(parser.weeklySamples).to.have.length(0);
      parser.dispose();
    }
  });

  for (const short of [undefined, 0, 18]) {
    it('maps primary weekly and optional secondary short window ' + short, async () => {
      const store = new Store();
      store.dispatch({ type: 'SET_PROVIDER', payload: 'codex' });
      const context = { store, stateWindowAnchors: () => ({ providerId: 'codex' }),
        config: { dataRetentionDays: 365, apiHistoryMaxEntries: 10 },
        localUsageService: { getLocalUsage: async () => ({ entries: [{}], costThisCycle: 12, cost5h: 3 }),
          getRateLimits: async () => ({ primary: { used_percent: 34, window_minutes: 10080 },
            secondary: short === undefined ? undefined : { used_percent: short, window_minutes: 300 } }) } };
      await (Scheduler.prototype as any).doShortTick.call(context);
      expect(store.getState().localEstimate).to.include({ weeklyPct: 34, windowPct: short ?? 0 });
      expect(store.getState().quota).to.include({ has5hLimit: short !== undefined, weeklyUsedPct: 34 });
      expect(store.getState().lastSuccessfulFetchAt).to.equal(null);
    });
  }

  it('refreshes an uncalibrated local snapshot without claiming API success', async () => {
    const store = new Store();
    let used = 34;
    const context = { store, stateWindowAnchors: () => ({ providerId: 'codex' }),
      config: { dataRetentionDays: 365, apiHistoryMaxEntries: 10 },
      localUsageService: { getLocalUsage: async () => ({ entries: [{}], costThisCycle: 12, cost5h: 3 }),
        getRateLimits: async () => ({ primary: { used_percent: used, window_minutes: 10080 } }) } };
    await (Scheduler.prototype as any).doShortTick.call(context);
    used = 0;
    await (Scheduler.prototype as any).doShortTick.call(context);
    expect(store.getState().quota?.weeklyUsedPct).to.equal(0);
    expect(store.getState().lastSuccessfulFetchAt).to.equal(null);
  });

  it('keeps costs separate without a quota or calibration', async () => {
    const store = new Store();
    for (let i = 0; i < 2; i++) {
      await (Scheduler.prototype as any).doShortTick.call({ store, stateWindowAnchors: () => ({}),
        config: { dataRetentionDays: 365, apiHistoryMaxEntries: 10 },
        localUsageService: { getLocalUsage: async () => ({ entries: [{}], costThisCycle: 12, cost5h: 3 }),
          getRateLimits: async () => null } });
      expect(store.getState().localEstimate).to.include({ weeklyPct: 0, windowPct: 0, calibratedAt: null });
    }
  });
});
