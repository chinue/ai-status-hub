// DESIGN: v2-test-design.md#autodl-website
import { expect } from 'chai';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import { DashboardPanel } from '../src/presenters/dashboard';
import { StatusBarPresenter } from '../src/presenters/statusBar';
import { defaultState, Store } from '../src/store';
import { getProvider } from '../src/providers/registry';
import { MemorySecretStorage } from './mocks/vscode';

const start = Date.parse('2026-12-08T00:00:00+08:00');
const end = start + 86400000;
const now = start + 12 * 3600000;
const reply = (data: unknown) => ({ status: 200, ok: true, json: async () => data });
const success = (data: unknown) => ({ code: 'Success', data });
const row = (model_name: string, t: number, assets: number | string) => ({ model_name, created_at: t / 1000, assets });

describe('AutoDL website', () => {
  afterEach(() => sinon.restore());

  it('reads the website balance in CNY using the pasted header verbatim', async () => {
    const { AutoDLWebApi } = require('../src/providers/autodl/webApi');
    const fetcher = sinon.stub().resolves(reply(success({ available_balance: '-1234', wallet_assets: 5000 })));
    expect(await new AutoDLWebApi(fetcher).fetchBalance('raw-web-token')).to.deep.equal({ status: 'ready', balance: -1.234 });
    expect(fetcher.firstCall.args[0]).to.equal('https://www.autodl.art/api/v1/mllm/user/info');
    expect(fetcher.firstCall.args[1]).to.include({ method: 'GET', redirect: 'error' });
    expect(fetcher.firstCall.args[1].headers.Authorization).to.equal('raw-web-token');
    expect(fetcher.firstCall.args[1].agent.options.rejectUnauthorized).to.equal(true);
    expect(fetcher.firstCall.args[1].agent.options.proxyEnv === process.env).to.equal(true);
  });

  it('uses the website time query and totals only Flash 4.1 in the requested period', async () => {
    sinon.useFakeTimers(now);
    const { AutoDLWebApi } = require('../src/providers/autodl/webApi');
    const fetcher = sinon.stub().resolves(reply(success({ list: [
      row('deepseek-v4.1-flash', start + 7200000, '2000000000'),
      row('DeepSeek-V4.1-Flash-1017', start, 250000000),
      row('deepseek-v4-pro', start, 900000000),
      row('DeepSeek-V4.1-Flash-1017', start - 1000, 900000000),
      row('DeepSeek-V4.1-Flash-1017', now + 3600000, 900000000),
      row('DeepSeek-V4.1-Flash-1017', end, 900000000),
    ] })));
    const result = await new AutoDLWebApi(fetcher).fetchCostCurve('Bearer fixture', start, end);
    expect(result.status).to.equal('ready');
    expect(result.points).to.deep.equal([
      { tMs: start, cumulativeRmb: 0 }, { tMs: start + 3600000, cumulativeRmb: 0.25 },
      { tMs: start + 10800000, cumulativeRmb: 2.25 }, { tMs: now, cumulativeRmb: 2.25 },
      { tMs: end, cumulativeRmb: null },
    ]);
    expect(fetcher.firstCall.args[0]).to.equal('https://www.autodl.art/api/v1/mllm/dashboard/assets_data');
    expect(fetcher.firstCall.args[1].headers.Authorization).to.equal('Bearer fixture');
    expect(JSON.parse(fetcher.firstCall.args[1].body)).to.deep.equal({
      start_time: '2026-12-08 00:00', end_time: '2026-12-09 00:00',
    });
  });

  it('distinguishes expired authorization, invalid data and a successful zero-cost interval', async () => {
    sinon.useFakeTimers(now);
    const { AutoDLWebApi } = require('../src/providers/autodl/webApi');
    const fetcher = sinon.stub()
      .onFirstCall().resolves(reply({ code: 'AuthorizeFailed', data: null }))
      .onSecondCall().resolves(reply(success({ list: [row('DeepSeek-V4.1-Flash', start, 'invalid')] })))
      .onThirdCall().resolves(reply(success({ list: [] })));
    const api = new AutoDLWebApi(fetcher);
    expect((await api.fetchBalance('expired')).status).to.equal('auth');
    expect((await api.fetchCostCurve('one', start, end)).status).to.equal('error');
    expect((await api.fetchCostCurve('two', start, end)).points).to.deep.include({ tMs: now, cumulativeRmb: 0 });
  });

  it('coalesces concurrent reads and refreshes after cache invalidation', async () => {
    const { AutoDLWebApi } = require('../src/providers/autodl/webApi');
    const fetcher = sinon.stub().resolves(reply(success({ available_balance: 1234 })));
    const api = new AutoDLWebApi(fetcher);
    await Promise.all([api.fetchBalance('one'), api.fetchBalance('one')]);
    await api.fetchBalance('one');
    expect(fetcher.callCount).to.equal(1);
    api.invalidateCache();
    await api.fetchBalance('one');
    await api.fetchBalance('two');
    expect(fetcher.callCount).to.equal(3);
  });

  it('validates masked input before saving its own secret and preserves a working token on failure', async () => {
    const { AutoDLAuthProvider, AUTODL_WEB_SECRET } = require('../src/providers/autodl/auth');
    const balance = sinon.stub().onFirstCall().resolves({ status: 'ready', balance: 0 }).onSecondCall().resolves({ status: 'auth' });
    const auth = new AutoDLAuthProvider({ fetchBalance: balance, invalidateCache: () => {} });
    const secrets = new MemorySecretStorage();
    auth.initSecrets(secrets);
    await secrets.store('aiStatusHub.deepseek.webToken', 'unrelated');
    const guide = sinon.stub(vscode.window, 'showInformationMessage').callsFake(async (_message: any, ...args: any[]) => args[2]);
    sinon.stub(vscode.window, 'showErrorMessage').resolves(undefined);
    const input = sinon.stub(vscode.window, 'showInputBox')
      .onFirstCall().resolves(' Authorization: Bearer first ')
      .onSecondCall().resolves('rejected');
    expect(await auth.startLoginFlow()).to.equal(true);
    expect(input.firstCall.args[0]).to.include({ password: true, ignoreFocusOut: true });
    expect(guide.firstCall.args[1].detail).to.match(/info.*user\/info/);
    expect(balance.firstCall.args[0]).to.equal('Bearer first');
    expect(await auth.startLoginFlow()).to.equal(false);
    expect(await secrets.get(AUTODL_WEB_SECRET)).to.equal('Bearer first');
    expect(await auth.signOut()).to.equal(true);
    expect(await auth.resolveWebToken()).to.equal(undefined);
    expect(await secrets.get('aiStatusHub.deepseek.webToken')).to.equal('unrelated');
  });

  it('renders settings for token entry and both local and website totals', () => {
    const state = { ...defaultState(), activeProvider: 'autodl' };
    for (const [locale, label] of [['en', 'Connect AutoDL billing'], ['zh-CN', '连接 AutoDL 账单']]) {
      const html = (DashboardPanel.prototype as any).getHtml.call({ store: { getState: () => state } }, 'nonce', locale);
      expect(html).to.include('id="autodl-available"');
      expect(html).to.include(`<button id="autodl-connect" class="autodl-connect" title="${label}" aria-label="${label}">🌏</button>`);
      expect(html).to.include('.ccu-tab, .autodl-connect { background: transparent; }');
      expect(html).to.include('id="deepseek-cost-day-official"').and.include('id="deepseek-cost-week-official"');
      expect(html).to.include('id="autodl-spending-fill" style="width:0%"');
    }
  });

  it('queries 30 UTC+8 calendar dates and totals only the tracked model', async () => {
    sinon.useFakeTimers(now);
    const { AutoDLWebApi } = require('../src/providers/autodl/webApi');
    const monthStart = start - 29 * 86400000;
    const fetcher = sinon.stub().resolves(reply(success({ list: [
      row('DeepSeek-V4.1-Flash-1017', monthStart, '85120000000'),
      row('DeepSeek-V4.1-Flash-1017', monthStart - 1000, '90000000000'),
      row('deepseek-v4-pro', start, '90000000000'),
    ] })));
    expect(await new AutoDLWebApi(fetcher).fetchRecentSpend('fixture', start))
      .to.equal(85.12);
    expect(JSON.parse(fetcher.firstCall.args[1].body)).to.deep.equal({
      start_time: '2026-11-09 00:00', end_time: '2026-12-09 00:00',
    });
  });

  it('renders an empty progress graphic and avoids a fabricated percentage when either amount is unavailable', () => {
    const { formatAutoDLBilling } = require('../src/calc');
    const billing = formatAutoDLBilling({ status: 'ready', balance: 31.06 }, 85.12, 'en');
    expect(billing.summary).to.equal('🌸 ¥85.12 · 💰 ¥31.06 · 🏠 ¥116.18');
    expect(billing.usedText).to.equal('73.27%');
    expect(billing.usedPct).to.be.closeTo(73.2656, 0.0001);
    const missing = formatAutoDLBilling({ status: 'ready', balance: 31.06 }, undefined, 'en');
    expect(missing.summary).to.equal('🌸 — · 💰 ¥31.06 · 🏠 —');
    expect(missing.usedPct).to.equal(undefined);
    expect(formatAutoDLBilling({ status: 'ready', balance: 0 }, 0, 'en').usedPct).to.equal(undefined);
    expect(formatAutoDLBilling({ status: 'ready', balance: 31.06 }, 0, 'en').usedPct).to.equal(0);
  });

  it('updates the status bar from website data before the daily curves finish', async () => {
    const { AutoDLWebApi } = require('../src/providers/autodl/webApi');
    const provider = getProvider('autodl')!;
    sinon.stub(provider.auth as any, 'resolveWebToken').resolves('fixture');
    const api = AutoDLWebApi.getInstance();
    let resolveBalance!: (result: unknown) => void;
    sinon.stub(api, 'fetchBalance').returns(new Promise(resolve => { resolveBalance = resolve; }));
    sinon.stub(api, 'fetchRecentSpend').resolves(85.12);
    sinon.stub(api, 'fetchCostCurve').returns(new Promise(() => {}));
    const store = new Store();
    store.dispatch({ type: 'SET_PROVIDER', payload: 'autodl' });
    const presenter = new StatusBarPresenter(store, provider);
    const item = (presenter as any).itemWeekly;
    try {
      await new Promise(resolve => setImmediate(resolve));
      expect(item.tooltip.value).to.include('data:image/svg+xml;base64,');
      expect(item.tooltip.value).not.to.include('73.27%');
      expect(item.text).to.equal('⚡ AutoDL: 💰—');
      resolveBalance({ status: 'ready', balance: 31.06 });
      await new Promise(resolve => setImmediate(resolve));
      expect(item.text).to.equal('⚡ AutoDL: 💰¥31.06 · 73.27%');
      expect(item.tooltip.value).to.include('🌸 ¥85.12 · 💰 ¥31.06 · 🏠 ¥116.18').and.include('73.27%');
      expect(item.tooltip.value).to.include('command:aiStatusHub.signIn').and.include('https://www.autodl.art/large-model/dashboard');
      expect(item.tooltip.value).not.to.match(/published peak|官方峰谷/);
    } finally { presenter.dispose(); }
  });

  it('posts account balance and website charges independently of the local dashboard update', async () => {
    sinon.useFakeTimers({ now, toFake: ['Date'] });
    const { AutoDLWebApi } = require('../src/providers/autodl/webApi');
    const api = AutoDLWebApi.getInstance();
    sinon.stub(api, 'fetchBalance').resolves({ status: 'ready', balance: 3.1 });
    sinon.stub(api, 'fetchRecentSpend').resolves(5.25);
    sinon.stub(api, 'fetchCostCurve').resolves({ status: 'ready', points: [{ tMs: now, cumulativeRmb: 1.25 }] });
    const postMessage = sinon.stub().resolves(true);
    const state = { ...defaultState(), activeProvider: 'autodl' };
    const panel = Object.assign(Object.create(DashboardPanel.prototype), {
      store: { getState: () => state },
      panel: { visible: true, webview: { postMessage } },
      webAuth: { resolveWebToken: async () => 'fixture' },
      currentCostRequests: { '5h': 0, '7d': 0 },
      autoDLBalanceRequest: 0, curveGeneration: 0,
      buildDashboardMessage: () => ({ usage: 'local-fixture' }),
    });
    panel.sendUpdate(state);
    expect(postMessage.firstCall.args[0]).to.deep.equal({ type: 'update', data: { usage: 'local-fixture' } });
    await new Promise(resolve => setImmediate(resolve));
    const results = postMessage.getCalls().map(call => call.args[0]);
    expect(results).to.deep.include({ type: 'autoDLBalance', status: 'ready', text: '¥3.10' });
    expect(results.find(message => message.type === 'autoDLSpending')?.billing).to.include({ spentText: '¥5.25', totalText: '¥8.35' });
    expect(results.filter(message => message.type === 'officialCurrentCost' && message.status === 'ready')
      .map(message => [message.window, message.text])).to.deep.equal([['5h', '¥1.25'], ['7d', '¥1.25']]);
  });

  it('clears website UI and discards a balance reply after the session changes', async () => {
    const { AutoDLWebApi } = require('../src/providers/autodl/webApi');
    sinon.stub(AutoDLWebApi.getInstance(), 'fetchRecentSpend').resolves(5.25);
    let resolveBalance!: (result: { status: string; balance: number }) => void;
    sinon.stub(AutoDLWebApi.getInstance(), 'fetchBalance')
      .returns(new Promise(resolve => { resolveBalance = resolve; }));
    const postMessage = sinon.stub().resolves(true);
    const store = { getState: () => ({ ...defaultState(), activeProvider: 'autodl' }) };
    const panel = Object.assign(Object.create(DashboardPanel.prototype), {
      store, panel: { webview: { postMessage } },
      webAuth: { resolveWebToken: async () => 'fixture' },
      autoDLBalanceRequest: 0, curveGeneration: 0,
    });
    const original = (DashboardPanel as any).instance;
    try {
      (DashboardPanel as any).instance = panel;
      const request = panel.sendAutoDLBalance();
      await Promise.resolve();
      (DashboardPanel as any).clearAutoDLWebsite(store);
      resolveBalance({ status: 'ready', balance: 7 });
      await request;
      expect(postMessage.getCalls().map(call => call.args[0].type)).to.deep.equal(['autoDLBalance', 'autoDLReset']);
    } finally {
      (DashboardPanel as any).instance = original;
    }
  });
});
