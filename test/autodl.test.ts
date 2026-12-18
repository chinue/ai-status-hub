// DESIGN: v2-test-design.md#autodl
import { expect } from 'chai';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import * as sinon from 'sinon';
import { Script } from 'vm';
import { ConfigService } from '../src/config';
import { formatAutoDLTooltip, normalizeStatusBarProviders } from '../src/calc';
import { ClaudeLocalParser } from '../src/providers/claude/localParser';
import { getProvider } from '../src/providers/registry';
import { DashboardPanel } from '../src/presenters/dashboard';
import { CacheService } from '../src/services/cacheService';
import { LocalUsageService } from '../src/services/localUsageService';
import { Scheduler } from '../src/services/scheduler';
import { defaultState, Store } from '../src/store';

describe('AutoDL', () => {
  afterEach(() => sinon.restore());

  it('collects only Flash 4.1 from c--, including subagents, without double-counting official usage', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autodl-'));
    const auto = new ClaudeLocalParser('autodl', root);
    const official = new ClaudeLocalParser('deepseek', root);
    const log = (model: string, requestId: string) => JSON.stringify({
      type: 'assistant', timestamp: new Date().toISOString(), requestId,
      message: { model, usage: { input_tokens: 4, output_tokens: 9, cache_read_input_tokens: 20 } },
    });
    try {
      const project = path.join(root, 'c--');
      const agents = path.join(project, 'session', 'subagents');
      await fs.mkdir(agents, { recursive: true });
      await fs.mkdir(path.join(root, 'other'));
      await fs.writeFile(path.join(project, 'session.jsonl'), [
        log('DeepSeek-V4.1-Flash-1017', 'a'), log('deepseek-v4-pro', 'pro'),
        log('deepseek-v4-flash', 'legacy'), log('ark/deepseek-v4.1-flash', 'ark'),
      ].join('\n'));
      await fs.writeFile(path.join(agents, 'agent.jsonl'),
        [log('DeepSeek-V4.1-Flash-1017', 'a'), log('autodl/deepseek-v4.1-flash', 'b')].join('\n'));
      await fs.writeFile(path.join(root, 'other', 'session.jsonl'),
        log('DeepSeek-V4.1-Flash-1017', 'official'));
      const entries = await auto.scanSessions();
      expect(entries.map(entry => entry.messageId).sort()).to.deep.equal(['a', 'b']);
      expect(entries[0]).to.include({ model: 'DeepSeek-V4.1-Flash', inputOther: 4, output: 9, inputCacheRead: 20 });
      expect((await official.scanSessions()).map(entry => entry.messageId).sort()).to.deep.equal(['legacy', 'official', 'pro']);
    } finally {
      auto.dispose();
      official.dispose();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('uses half the published rates and applies the configured off-peak dates', () => {
    const config = ConfigService.getInstance();
    sinon.stub(config, 'deepseekOffPeakDates').get(() => ['2026-12-07']);
    sinon.stub(config, 'currencyForProvider').returns({ code: 'CNY', symbol: '¥' });
    const pricing = getProvider('autodl')!.pricing;
    const model = pricing.defaultModelName;
    expect(pricing.getPricing(model, Date.parse('2026-12-07T09:00:00+08:00')))
      .to.deep.equal({ inputPerMillion: 0.5, outputPerMillion: 2, cacheReadPerMillion: 0.01, cacheCreatePerMillion: 0.5 });
    expect(pricing.getPricing(model, Date.parse('2026-12-08T09:00:00+08:00')))
      .to.deep.equal({ inputPerMillion: 1, outputPerMillion: 4, cacheReadPerMillion: 0.02, cacheCreatePerMillion: 1 });
    expect(pricing.getPricing('deepseek-v4-pro').inputPerMillion).to.equal(0);
  });

  for (const [project, version] of [
    ['d--code-Git-rea2', 'DeepSeek-V4.1-Flash-1017'],
    ['d--code-Git-rea2', 'DeepSeek-V4.1-Flash-1214'],
    ['d--code-Git-wz-wzopt-ds41', 'DeepSeek-V4.1-Flash-1214'],
  ]) {
    it(`routes ${project} requests for ${version} by requested model`, async () => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autodl-mixed-'));
      const auto = new ClaudeLocalParser('autodl', root);
      const official = new ClaudeLocalParser('deepseek', root);
      const autoRequest = version + '[1m]';
      const log = (requestId: string, model: string, requestedModel?: string) => JSON.stringify({
        type: 'assistant', timestamp: new Date().toISOString(), requestId, requestedModel, sessionId: 'mixed',
        message: { model, usage: { input_tokens: 5, output_tokens: 9 } },
      });
      try {
        const main = path.join(root, project);
        const unrelated = path.join(root, 'other');
        await fs.mkdir(main);
        await fs.mkdir(unrelated);
        const file = path.join(main, 'session.jsonl');
        await fs.writeFile(file, [
          log('official', 'deepseek-flash', 'deepseek-flash[1m]'),
          log('ccs', 'ccs-claude-deepseek--deepseek-flash', 'ccs-claude-deepseek--deepseek-flash[1m]'),
          log('auto', version, autoRequest),
          log('auto', version, autoRequest),
          log('sameVersionOfficial', version, 'deepseek-flash[1m]'),
          log('noRequestModel', version),
          log('ark', 'deepseek-v4-1-flash-economy', autoRequest),
        ].join('\n') + '\n');
        await fs.writeFile(path.join(unrelated, 'session.jsonl'), log('unrelated', version, autoRequest));
        expect((await auto.scanSessions()).map(entry => entry.messageId)).to.deep.equal(['auto']);
        expect((await official.scanSessions()).map(entry => entry.messageId).sort()).to.deep.equal([
          'ccs', 'noRequestModel', 'official', 'sameVersionOfficial', 'unrelated',
        ]);
        await fs.appendFile(file, log('autoLater', version, autoRequest) + '\n');
        expect((await auto.scanSessions()).map(entry => entry.messageId).sort()).to.deep.equal(['auto', 'autoLater']);
      } finally {
        auto.dispose();
        official.dispose();
        await fs.rm(root, { recursive: true, force: true });
      }
    });
  }

  it('isolates Flash 1214 routing from fresh snapshots published by older windows', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autodl-snapshot-'));
    const cacheFile = path.join(root, 'cache.json');
    const legacy = new CacheService(cacheFile);
    const cfg = ConfigService.getInstance();
    const model = 'DeepSeek-V4.1-Flash-1214';
    const timestamp = Date.now();
    try {
      const project = path.join(root, 'd--code-Git-rea2');
      await fs.mkdir(project);
      await fs.writeFile(path.join(project, 'session.jsonl'), JSON.stringify({
        type: 'assistant', timestamp: new Date(timestamp).toISOString(), requestedModel: model + '[1m]',
        message: { id: 'flash', model, usage: { input_tokens: 441, output_tokens: 4, cache_read_input_tokens: 267264 } },
      }));
      for (const id of ['autodl', 'deepseek'] as const) {
        const version = 'local-usage-v5';
        const key = JSON.stringify([version, id, [], 365, cfg.claudeLogSessionProviders,
          cfg.claudeLogModelProviders, cfg.claudeLogGlmVolcengineCutover]);
        await legacy.collectLocalUsage(key, async () => ({
          entries: id === 'autodl' ? [] : [{ timestamp, model, messageId: 'flash', inputOther: 441,
            output: 4, inputCacheRead: 267264, inputCacheCreation: 0, cost: 0 }],
          rateLimits: null,
        }), 0);
        const service = new LocalUsageService([], new CacheService(cacheFile));
        service.setProvider({ ...getProvider(id)!, localUsage: new ClaudeLocalParser(id, root) });
        try {
          const usage = await service.getLocalUsage();
          expect(usage.requestsToday, id).to.equal(id === 'autodl' ? 1 : 0);
          if (id === 'autodl') expect(usage.costToday).to.be.greaterThan(0);
        } finally { service.dispose(); }
      }
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });

  it('waits for final AutoDL usage instead of charging a preliminary prompt estimate', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autodl-final-usage-'));
    const parser = new ClaudeLocalParser('autodl', root);
    const timestamp = new Date().toISOString();
    const model = 'DeepSeek-V4.1-Flash-1017';
    const preliminary = { input_tokens: 1206602, output_tokens: 0, cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0, claude_cache_creation_5_m_tokens: 0, claude_cache_creation_1_h_tokens: 0 };
    const final = { input_tokens: 1585, output_tokens: 118, cache_read_input_tokens: 505216, cache_creation_input_tokens: 0 };
    const log = (requestId: string, usage: unknown, stop_reason?: string) => JSON.stringify({
      type: 'assistant', timestamp, requestId, requestedModel: model + '[1m]',
      message: { model, usage, stop_reason },
    }) + '\n';
    try {
      for (const project of ['c--', 'd--code-Git-rea2']) {
        await fs.mkdir(path.join(root, project));
        await fs.writeFile(path.join(root, project, 'session.jsonl'), log(project, preliminary));
      }
      expect(await parser.scanSessions()).to.deep.equal([]);
      for (const project of ['c--', 'd--code-Git-rea2']) {
        await fs.appendFile(path.join(root, project, 'session.jsonl'), log(project, final, 'tool_use')
          + log(project, final, 'tool_use') + log(project, preliminary));
      }
      const entries = await parser.scanSessions();
      expect(entries).to.have.length(2);
      for (const entry of entries) expect(entry).to.include({ inputOther: 1585, output: 118, inputCacheRead: 505216 });
    } finally {
      parser.dispose();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('is selectable and renders local calendar costs without a billing link', () => {
    expect(normalizeStatusBarProviders(['autodl'])).to.deep.equal(['autodl']);
    const state = { ...defaultState(), activeProvider: 'autodl' };
    const panel = DashboardPanel.prototype as any;
    const html = panel.getHtml.call({ store: { getState: () => state } }, 'nonce', 'en');
    const totals = html.match(/<div id="deepseek-calendar-totals"[\s\S]*?<\/div>/)![0];
    expect(totals).to.include('id="deepseek-cost-day"').and.include('id="deepseek-cost-week"');
    expect(totals).to.include('id="deepseek-cost-day-official"');
    expect(totals).not.to.include('<a ');
    expect(html).to.include('data-tab="w5h">1D</button>');
    const script = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].pop()![1];
    expect(() => new Script(script)).not.to.throw();
    const now = Date.parse('2026-12-08T10:00:00+08:00');
    expect(panel.resolveDashboardWindowStarts.call({}, state, now).window5hStart)
      .to.equal(Date.parse('2026-12-08T00:00:00+08:00'));
  });

  it('publishes natural-day costs without a quota request, including an empty refresh', async () => {
    sinon.useFakeTimers(Date.parse('2026-12-08T15:00:00+08:00'));
    const config = ConfigService.getInstance();
    sinon.stub(config, 'deepseekOffPeakDates').get(() => []);
    sinon.stub(config, 'currencyForProvider').returns({ code: 'CNY', symbol: '¥' });
    const provider = getProvider('autodl')!;
    const service = new LocalUsageService([]);
    service.setProvider(provider);
    const usage = { model: provider.pricing.defaultModelName, inputOther: 1000000, output: 0,
      inputCacheRead: 0, inputCacheCreation: 0, cost: 0 };
    const scanner = sinon.stub(provider.localUsage, 'scanSessions').resolves([
      { ...usage, timestamp: Date.parse('2026-12-07T23:59:59+08:00') },
      { ...usage, timestamp: Date.parse('2026-12-08T09:00:00+08:00') },
      { ...usage, timestamp: Date.parse('2026-12-08T15:00:01+08:00') },
    ]);
    const store = new Store();
    store.dispatch({ type: 'SET_PROVIDER', payload: 'autodl' });
    const resolveToken = sinon.spy(provider.auth, 'resolveToken');
    const scheduler = Object.assign(Object.create(Scheduler.prototype), {
      store, config, generation: 0, localUsageService: service, authService: provider.auth,
    });
    try {
      await scheduler.doLongTick();
      expect(resolveToken.called).to.equal(false);
      expect(store.getState().localEstimate).to.include({ cost5h: 1, cost7d: 1.5, requestsToday: 1 });
      expect(formatAutoDLTooltip(store.getState(), 'zh-CN', '¥')).to.include('查看 AutoDL 账单');
      scanner.resolves([]);
      await scheduler.doShortTick();
      expect(store.getState().localEstimate).to.include({ cost5h: 0, cost7d: 0, requestsToday: 0 });
    } finally {
      service.dispose();
    }
  });
});
