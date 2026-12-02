// DESIGN: v2-test-design.md#deepseek-compact-tooltip
import { expect } from 'chai';
import * as sinon from 'sinon';
import * as calc from '../src/calc';
import { StatusBarPresenter } from '../src/presenters/statusBar';
import { Store } from '../src/store';
import { getProvider } from '../src/providers/registry';
import { DeepseekWebApi } from '../src/providers/deepseek/webApi';

function fixture() {
  const store = new Store(); store.dispatch({ type: 'SET_PROVIDER', payload: 'deepseek' });
  store.dispatch({ type: 'API_SUCCESS', payload: { balance: { currency: 'CNY', total: 70, granted: 5, toppedUp: 65, isAvailable: true },
    accountBilling: { currency: 'CNY', spent: 30, available: 70, initialAmount: 100 }, has5hLimit: false, has7dLimit: false } as any });
  store.dispatch({ type: 'LOCAL_ESTIMATE', payload: { requestsToday: 2, requests7d: 5, requests5h: 2, requestsThisCycle: 5,
    tokensToday: 1000, tokensOutToday: 2000, tokensCacheReadToday: 6000, tokensCacheCreateToday: 1000, costToday: 1.25,
    tokensIn7d: 2000, tokensOut7d: 4000, tokensCacheRead7d: 12000, tokensCacheCreate7d: 2000, cost7d: 2.50 } });
  return store;
}
const format = (...args: any[]) => (calc as any).formatDeepseekTooltipSections(...args);

describe('DeepSeek compact tooltip', () => {
  afterEach(() => sinon.restore());
  it('uses amount tables and graphic bars with compact 1D/7D totals, counting cache tokens once', () => {
    const state = fixture().getState();
    for (const locale of ['en', 'zh-CN']) {
      const text = format(state, locale, '¥');
      expect((text.match(/data:image\/svg\+xml;base64,/g) || [])).to.have.length(3);
      expect(text).to.include('¥30.00'); expect(text).to.include('¥70.00'); expect(text).to.include('¥100.00');
      expect(text).to.include('1D'); expect(text).to.include('7D'); expect(text).to.include('10.0k'); expect(text).to.include('20.0k');
      expect(text).to.include('30.00%');
      expect(text).not.to.include('initial amount -'); expect(text).not.to.include('初始金额－');
      expect(text).not.to.include('5h'); expect(text).not.to.include('Reset'); expect(text).not.to.include('重置');
      const images = [...text.matchAll(/base64,([^" ]+)/g)].map(match => Buffer.from(match[1], 'base64').toString('utf8'));
      for (const svg of images) { expect(svg).to.include('<svg'); expect(svg).not.to.match(/NaN|Infinity/); }
    }
  });
  it('puts the account heading and progress bar in one table row and separates legend from daily and weekly rows', () => {
    for (const locale of ['en', 'zh-CN']) {
      const text = format(fixture().getState(), locale, '¥');
      const heading = locale === 'en' ? 'Account funds' : '账号资金';
      expect(text).to.match(new RegExp('<tr><td[^>]*><strong>' + heading + '</strong></td><td[^>]*><img'));
      expect(text).to.match(/<tr><td[^>]*>1D<\/td><td[^>]*><img/);
      expect(text).to.match(/<tr><td[^>]*>7D<\/td><td[^>]*><img/);
      expect(text).to.match(/Cache<\/p>|缓存<\/p>/);
    }
  });
  it('shows only current-day matching-currency website fees and their own update time, without fake token data', () => {
    const startMs = calc.deepseekCalendarWindows().dayStart;
    const snapshot = { startMs, currency: 'CNY', result: { status: 'ready', fetchedAt: startMs + 3600000,
      points: [{ tMs: startMs, cumulativeRmb: 0 }, { tMs: startMs + 3600000, cumulativeRmb: 6.02 }] } };
    const state = fixture().getState();
    const text = format(state, 'en', '¥', snapshot);
    expect(text).to.include('Website · 1D'); expect(text).to.include('¥6.02'); expect(text).to.include('color:#f44336');
    expect(text).to.include(calc.formatDeepseekCurveTime(snapshot.result.fetchedAt, false));
    expect(format(state, 'en', '¥', { ...snapshot, startMs: startMs - 86400000 })).not.to.include('¥6.02');
    expect(format(state, 'en', '¥', { ...snapshot, currency: 'USD' })).not.to.include('$6.02');
    expect(format(state, 'en', '¥', { ...snapshot, result: { status: 'auth' } })).to.include('Reconnect website');
  });
  it('loads website costs after the local tooltip, reuses the shared cache client and discards replies after disposal', async () => {
    const provider = getProvider('deepseek')!;
    sinon.stub(provider.auth as any, 'resolveWebToken').resolves('web-fixture');
    let resolve!: (value: any) => void;
    const fetch = sinon.stub(DeepseekWebApi.prototype, 'fetchCostCurve').returns(new Promise(r => { resolve = r; }));
    const store = fixture(); const presenter = new StatusBarPresenter(store, provider);
    try {
      await new Promise(r => setImmediate(r));
      expect(fetch.calledOnce).to.equal(true);
      const start = calc.deepseekCalendarWindows().dayStart;
      expect(fetch.firstCall.args.slice(2)).to.deep.equal([start, start + 86400000]);
      expect((presenter as any).itemWeekly.tooltip.value).to.include('1D');
      expect((presenter as any).itemWeekly.tooltip.value).not.to.include('¥6.02');
      resolve({ status: 'ready', fetchedAt: Date.now(), points: [{ tMs: start, cumulativeRmb: 6.02 }] });
      await new Promise(r => setImmediate(r));
      expect((presenter as any).itemWeekly.tooltip.value).to.include('¥6.02');
      expect((presenter as any).deepseekWebApi).to.equal((DeepseekWebApi as any).getInstance());
      let late!: (value: any) => void;
      fetch.returns(new Promise(r => { late = r; }));
      (presenter as any).render(store.getState()); await new Promise(r => setImmediate(r));
      presenter.dispose(); const previous = (presenter as any).itemWeekly.tooltip.value;
      late({ status: 'ready', fetchedAt: Date.now(), points: [{ tMs: start, cumulativeRmb: 999 }] });
      await new Promise(r => setImmediate(r));
      expect((presenter as any).itemWeekly.tooltip.value).to.equal(previous);
    } finally { presenter.dispose(); }
  });
  for (const replacement of [undefined, 'web-second']) {
  it(`clears the previous account amount immediately when the website session ${replacement ? 'changes' : 'disappears'} during a pending refresh`, async () => {
    const provider = getProvider('deepseek')!;
    let token: string | undefined = 'web-first';
    sinon.stub(provider.auth as any, 'resolveWebToken').callsFake(async () => token);
    const pending: Array<(value: any) => void> = [];
    sinon.stub(DeepseekWebApi.prototype, 'fetchCostCurve').callsFake(() => new Promise(resolve => pending.push(resolve)));
    const store = fixture(); const presenter = new StatusBarPresenter(store, provider);
    const start = calc.deepseekCalendarWindows().dayStart;
    try {
      await new Promise(resolve => setImmediate(resolve));
      pending[0]({ status: 'ready', fetchedAt: Date.now(), points: [{ tMs: start, cumulativeRmb: 6.02 }] });
      await new Promise(resolve => setImmediate(resolve));
      expect((presenter as any).itemWeekly.tooltip.value).to.include('¥6.02');
      (presenter as any).render(store.getState()); await new Promise(resolve => setImmediate(resolve));
      token = replacement;
      pending[1]({ status: 'ready', fetchedAt: Date.now(), points: [{ tMs: start, cumulativeRmb: 99.99 }] });
      await new Promise(resolve => setImmediate(resolve));
      const tooltip = (presenter as any).itemWeekly.tooltip.value;
      expect(tooltip).not.to.include('¥6.02'); expect(tooltip).not.to.include('¥99.99');
      expect(tooltip).to.include(replacement ? 'Website unavailable' : 'Connect website');
    } finally { presenter.dispose(); }
  });
  }
  it('does not query website costs without credentials, on credential read failures or while paused', async () => {
    const fetch = sinon.stub(DeepseekWebApi.prototype, 'fetchCostCurve');
    for (const scenario of ['missing', 'error', 'paused']) {
      const store = fixture();
      if (scenario === 'paused') store.dispatch({ type: 'UI_SET_PAUSED', payload: true });
      const provider = getProvider('deepseek')!;
      const auth = sinon.stub(provider.auth as any, 'resolveWebToken');
      if (scenario === 'error') auth.rejects(new Error('private-fixture')); else auth.resolves(scenario === 'paused' ? 'web-fixture' : undefined);
      const presenter = new StatusBarPresenter(store, provider);
      try {
        await new Promise(r => setImmediate(r));
        expect(fetch.called).to.equal(false);
        const text = (presenter as any).itemWeekly.tooltip.value;
        expect(text).to.include('1D'); expect(text).not.to.include('private-fixture');
        if (scenario === 'error') expect(text).to.include('Website unavailable');
        if (scenario === 'paused') expect(auth.called).to.equal(false);
      } finally { presenter.dispose(); }
    }
  });
  it('preserves available balances without inventing a spending budget and handles empty or invalid local data', () => {
    const state = fixture().getState(); delete state.quota!.accountBilling;
    state.quota!.balance!.currency = 'USD';
    const text = format(state, 'en', '$');
    expect(text).to.include('$70.00'); expect(text).not.to.include('30.00%');
    const empty = { ...state, quota: null, localEstimate: null };
    expect(format(empty, 'en', '$')).not.to.match(/NaN|Infinity/);
    state.localEstimate!.tokensToday = NaN; state.localEstimate!.costToday = Infinity;
    expect(format(state, 'en', '$')).not.to.match(/NaN|Infinity/);
    state.quota!.accountBilling = { currency: 'USD', spent: 0, available: 0, initialAmount: 0 };
    expect(format(state, 'en', '$')).not.to.match(/NaN|Infinity/);
  });
  it('keeps a useful graphical tooltip offline without account quota rows or long calibration prose', async () => {
    const store = fixture(); const state = store.getState();
    const presenter = new StatusBarPresenter(store, getProvider('deepseek'));
    try {
      let text = (await (presenter as any).buildTooltip(state)).value;
      expect(text).to.include('data:image/svg+xml;base64,'); expect(text).to.include('1D'); expect(text).to.include('7D');
      expect(text).to.include('command:aiStatusHub.showDashboard'); expect(text).to.include('command:aiStatusHub.refresh');
      expect(text).not.to.include('Manual calibration saves'); expect(text).not.to.include('手动校正保存');
      expect(text).not.to.include('Quota Summary'); expect(text).not.to.include('5h window');
      expect(text).not.to.include('Local and copied logs only.');
      text = (await (presenter as any).buildTooltip({ ...state, quota: null, authStatus: 'expired', dataSource: 'local-only' })).value;
      expect(text).to.include('1D'); expect(text).to.include('command:aiStatusHub.signIn');
      expect(text).not.to.include('initial amount -');
    } finally { presenter.dispose(); }
  });
});
