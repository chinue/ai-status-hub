import { expect } from 'chai';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import { ConfigService } from '../src/config';
import { claudeLogProvider, pricingModelKey } from '../src/calc';
import { ClaudePricingProvider } from '../src/providers/claude/pricing';
import { CodexPricingProvider } from '../src/providers/codex/pricing';
import { KimiPricingProvider, kimiModelFamily } from '../src/providers/kimi/pricing';
import { LocalUsageService } from '../src/services/localUsageService';
import { createCodexProvider } from '../src/providers/codex';
import manifest from '../package.json';

const fields = ['inputPerMillion', 'outputPerMillion', 'cacheReadPerMillion', 'cacheCreatePerMillion'];
const cases: Array<[string, string, string, number[]]> = [
  ['claude', 'claude-fable-5-1', 'claudeFable5_1', [10, 50, 0.25, 12.5]],
  ['claude', 'claude-mythos-5-1', 'claudeFable5_1', [10, 50, 0.25, 12.5]],
  ['claude', 'claude-mythos-5', 'claudeFable', [10, 50, 1, 12.5]],
  ['claude', 'claude-fable-5', 'claudeFable', [10, 50, 1, 12.5]],
  ['claude', 'claude-opus-5-5', 'claudeOpus5_5', [4, 20, 0.2, 5]],
  ['claude', 'claude-sonnet-5-5', 'claudeSonnet5_5', [2, 10, 0.1, 2.5]],
  ['claude', 'claude-sonnet-5', 'claudeSonnet5', [2, 10, 0.2, 2.5]],
  ['claude', 'claude-sonnet-4-6', 'claudeSonnet', [3, 15, 0.3, 3.75]],
  ['claude', 'claude-haiku-5-5', 'claudeHaiku5_5', [0.1, 0.5, 0.01, 0.125]],
  ['claude', 'claude-haiku-4-5', 'claudeHaiku', [1, 5, 0.1, 1.25]],
  ['codex', 'gpt-6.2-astra', 'gpt6_2Astra', [8, 40, 0.4, 10]],
  ['codex', 'gpt-6.2-sol', 'gpt6_2Sol', [2, 10, 0.1, 2.5]],
  ['codex', 'gpt-6.1-terra', 'gpt6_1Terra', [1, 5, 0.05, 1.25]],
  ['codex', 'gpt-5.6-terra', 'gpt5_6Terra', [2, 12, 0.2, 2.5]],
  ['codex', 'gpt-5.6-luna', 'gpt5_6Luna', [0.2, 1.2, 0.02, 0.25]],
  ['claude', 'claude-fable-5-2', 'claudeFable5_2', [8, 40, 0.2, 10]],
  ['codex', 'gpt-6.3-astra', 'gpt6_3Astra', [8, 40, 0.4, 10]],
  ['codex', 'gpt-6.1-sol', 'gpt6_1Sol', [2, 10, 0.1, 2.5]],
  ['codex', 'gpt-6-sol', 'gpt6Sol', [2, 10, 0.2, 2.5]],
  ['codex', 'gpt-6-astra', 'gpt6Astra', [10, 50, 1, 12.5]],
  ['codex', 'gpt-6-luna', 'gpt6Luna', [0.1, 0.5, 0.01, 0.125]],
  ['codex', 'gpt-5.6-sol', 'gpt5_6Sol', [5, 30, 0.5, 6.25]],
  ['codex', 'gpt-5.6', 'gpt5_6Sol', [5, 30, 0.5, 6.25]],
  ['kimi', 'kimi-k3.2-flash', 'k3_2Flash', [2, 8, 0.04, 2]],
  ['kimi', 'kimi-k3.1-pro', 'k3_1Pro', [13, 68, 1.3, 13]],
  ['kimi', 'kimi-k3.1-pro-highspeed', 'k3_1ProHighspeed', [26, 136, 1.3, 26]],
  ['kimi', 'kimi-k2.7-code', 'k2_7Code', [6.5, 27, 1.3, 6.5]],
  ['kimi', 'kimi-k2.7-code-highspeed', 'k2_7CodeHighspeed', [13, 54, 2.6, 13]],
  ['kimi', 'kimi-k3', 'k3', [20, 100, 2, 20]],
  ['kimi', 'kimi-k2.6', 'k2_6', [6.5, 27, 1.1, 6.5]],
];

describe('official model pricing', () => {
  const config = ConfigService.getInstance();
  let overrides: Record<string, unknown>;
  beforeEach(() => {
    overrides = {};
    const properties = manifest.contributes.configuration.properties as Record<string, { default?: unknown }>;
    sinon.stub(vscode.workspace, 'getConfiguration').returns({
      inspect: (key: string) => ({ globalValue: overrides[key] }),
      get: (key: string, fallback: unknown) => overrides[key] ?? properties[`aiStatusHub.${key}`]?.default ?? fallback,
    } as any);
  });
  afterEach(() => { sinon.restore(); config.setActiveProviderId('codex'); });

  for (const [provider, model, key, rates] of cases) {
    it(`resolves ${model} to its registered prices and computes cost`, () => {
      config.setActiveProviderId(provider);
      expect(pricingModelKey(model)).to.equal(key);
      if (provider === 'kimi') expect(kimiModelFamily(model)).to.equal(key);
      const pricingProvider = provider === 'kimi' ? new KimiPricingProvider()
        : provider === 'claude' ? new ClaudePricingProvider() : new CodexPricingProvider();
      const pricing = pricingProvider.getPricing(model);
      expect(pricing).to.deep.equal(Object.fromEntries(fields.map((field, i) => [field, rates[i]])));
      expect(pricingProvider.calculateCost({ inputOther: 1e6, output: 1e6, inputCacheRead: 1e6, inputCacheCreation: 1e6 }, pricing))
        .to.be.closeTo(rates.reduce((sum, rate) => sum + rate, 0), 1e-9);
    });
  }

  it('converts Kimi CNY into Codex USD and excludes configured GPT aliases', async () => {
    overrides['pricing.codex.cnyPerUsd'] = 8;
    overrides['pricing.kimi.models.k3_2Flash.inputPerMillion'] = 4;
    overrides['codexLog.thirdPartyModels'] = ['Gateway/GPT-5'];
    const provider = createCodexProvider();
    const rates = provider.pricing.getPricing('k3.2-flash');
    expect(fields.map(key => (rates as any)[key])).to.deep.equal([0.5, 1, 0.005, 0.25]);
    const service = new LocalUsageService();
    sinon.stub(provider.localUsage, 'scanSessions').resolves(['gateway/gpt-5', 'k3.2-flash'].map(model => ({
      timestamp: Date.now(), inputOther: 1e6, output: 0, inputCacheRead: 0, inputCacheCreation: 0,
      messageId: model, model, cost: 0,
    })));
    service.setProvider(provider);
    const usage = await service.getLocalUsage();
    expect(usage.officialCost5h).to.equal(0);
    expect(usage.cost5h).to.be.greaterThan(0.5);
  });

  it('routes bare K3.2 Flash logs to Kimi', () => {
    expect(claudeLogProvider('k3.2-flash')).to.equal('kimi');
  });

  it('supports display names, provider prefixes, snapshots and version boundaries', () => {
    for (const [name, key] of [
      ['Claude Sonnet 5.5', 'claudeSonnet5_5'], ['claude-haiku-5-5-20261001', 'claudeHaiku5_5'],
      ['gpt-6.3-20261214', 'gpt6_3Astra'], ['GPT-6.2', 'gpt6_2Astra'],
      ['openai/gpt-6-1-terra-20261101', 'gpt6_1Terra'], ['GPT 5.6 Luna', 'gpt5_6Luna'],
      ['opus-router/gpt-6.2-sol', 'gpt6_2Sol'], ['openai:gpt-6.3-astra', 'gpt6_3Astra'],
      ['sol-gateway/gpt-6-astra', 'gpt6Astra'], ['claude-mythos-5-2', 'claudeFable5_2'],
      ['GPT-6.3 Astra', 'gpt6_3Astra'], ['gpt-6.3', 'gpt6_3Astra'],
      ['openai/gpt-6-3-astra-20261214', 'gpt6_3Astra'], ['gpt-6.30-astra', 'gpt6Astra'],
      ['Claude Fable 5.1', 'claudeFable5_1'], ['GPT-6.1 Sol', 'gpt6_1Sol'],
      ['kimi-code/k3.2-flash', 'k3_2Flash'], ['Kimi K3.2 Flash', 'k3_2Flash'],
      ['k3-2-flash-20261222', 'k3_2Flash'], ['kimi-k3.2-flashback', 'k3'],
      ['kimi-code/k3.1-pro-highspeed', 'k3_1ProHighspeed'], ['kimi-code/k2.7-code', 'k2_7Code'],
      ['claude-opus-5-50', 'claudeOpus'], ['claude-sonnet-5-50', 'claudeSonnet'],
    ]) expect(pricingModelKey(name)).to.equal(key);
  });

  it('prices GPT-5.6 Sol by usage date and respects explicit overrides', () => {
    const provider = new CodexPricingProvider();
    const start = Date.UTC(2026, 7, 21);
    const end = Date.UTC(2026, 10, 22);
    const rates = (ts: number) => provider.getPricing('gpt-5.6-sol', ts);
    expect(rates(start - 1).inputPerMillion).to.equal(5);
    expect(rates(start)).to.deep.equal({ inputPerMillion: 4, outputPerMillion: 20,
      cacheReadPerMillion: 0.4, cacheCreatePerMillion: 5 });
    expect(rates(end - 1).inputPerMillion).to.equal(4);
    expect(rates(end).inputPerMillion).to.equal(5);
    overrides['pricing.models.gpt5_6Sol.inputPerMillion'] = 0;
    expect(rates(start).inputPerMillion).to.equal(0);
    overrides['pricing.customModels'] = { 'gpt-5.6-sol': '7,8,9,10' };
    expect(rates(start).inputPerMillion).to.equal(7);
  });

  it('keeps both GPT-5.6 Sol rates in one local scan', async () => {
    const end = Date.UTC(2026, 10, 22);
    sinon.useFakeTimers({ now: end + 1000, toFake: ['Date'] });
    const provider = createCodexProvider();
    sinon.stub(provider.localUsage, 'scanSessions').resolves([end - 1, end].map(timestamp => ({
      timestamp, messageId: String(timestamp), model: 'gpt-5.6', inputOther: 1e6, output: 0,
      inputCacheRead: 0, inputCacheCreation: 0, cost: 0,
    })));
    const service = new LocalUsageService([]);
    service.setProvider(provider);
    expect((await service.getLocalUsage()).entries.map(e => e.cost)).to.have.members([4, 5]);
  });

  it('preserves custom prices and provider-specific overrides', () => {
    config.setActiveProviderId('codex');
    overrides['pricing.codex.models.gpt6_1Sol.inputPerMillion'] = 0;
    expect(config.getPricing('gpt-6.1-sol').inputPerMillion).to.equal(0);
    overrides['pricing.customModels'] = { 'gpt-6.1-sol': '7,8,9,10' };
    expect(config.getPricing('gpt-6.1-sol')).to.deep.equal({
      inputPerMillion: 7, outputPerMillion: 8, cacheReadPerMillion: 9, cacheCreatePerMillion: 10,
    });
  });
});
