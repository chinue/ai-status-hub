// DESIGN: v2-test-design.md#deepseek-current-website-cost
import { expect } from 'chai';
import * as sinon from 'sinon';
import { Script } from 'vm';
import * as calc from '../src/calc';
import { DashboardPanel } from '../src/presenters/dashboard';
import { DeepseekWebApi } from '../src/providers/deepseek/webApi';
import { Store, defaultState } from '../src/store';

describe('DeepSeek current website costs', () => {
  afterEach(() => sinon.restore());
  it('formats the last actual official cumulative amount including zero, without adding samples or faking errors as zero', () => {
    const format = (calc as any).formatDeepseekWebsiteTotal;
    expect(format({ status: 'ready', points: [{ cumulativeRmb: 1 }, { cumulativeRmb: 6.02 }, { cumulativeRmb: null }] }, '¥')).to.equal('¥6.02');
    expect(format({ status: 'ready', points: [{ cumulativeRmb: 0 }] }, '$')).to.equal('$0.00');
    for (const status of ['auth', 'missing', 'error', 'empty', 'loading']) expect(format({ status }, '¥')).to.equal(undefined);
    expect(format({ status: 'ready', points: [{ cumulativeRmb: NaN }] }, '¥')).to.equal(undefined);
  });
  it('loads current 1D and 7D independently after the local update, even while charts are collapsed', async () => {
    const store = new Store(); store.dispatch({ type: 'SET_PROVIDER', payload: 'deepseek' });
    const auth = { resolveToken: async () => 'api', resolveWebToken: async () => 'web', invalidate() {} };
    DashboardPanel.createOrShow(store, auth as any);
    const panel = (DashboardPanel as any).instance; panel.panel.visible = true;
    const post = sinon.spy(panel.panel.webview, 'postMessage');
    const pending: Array<(result: any) => void> = [];
    const fetch = sinon.stub(DeepseekWebApi.prototype, 'fetchCostCurve').callsFake(() => new Promise(resolve => pending.push(resolve)));
    try {
      panel.sendUpdate(store.getState());
      expect(post.firstCall.args[0].type).to.equal('update');
      await new Promise(resolve => setImmediate(resolve));
      expect(fetch.callCount).to.equal(2);
      const windows = calc.deepseekCalendarWindows();
      expect(fetch.firstCall.args.slice(2)).to.deep.equal([windows.dayStart, windows.dayEnd]);
      expect(fetch.secondCall.args.slice(2)).to.deep.equal([windows.weekStart, windows.weekEnd]);
      pending[0]({ status: 'ready', points: [{ tMs: windows.dayStart, cumulativeRmb: 6.02 }] });
      await new Promise(resolve => setImmediate(resolve));
      const current = post.getCalls().map(call => call.args[0]).filter(message => message.type === 'officialCurrentCost' && message.status === 'ready');
      expect(current).to.have.length(1); expect(current[0].window).to.equal('5h'); expect(current[0].text).to.equal('¥6.02');
      expect(current[0]).not.to.have.property('points');
      pending[1]({ status: 'auth' }); await new Promise(resolve => setImmediate(resolve));
      expect(post.lastCall.args[0]).to.include({ type: 'officialCurrentCost', window: '7d', status: 'auth' });
    } finally { panel.dispose(); }
  });
  it('refreshes cached daily and weekly website results immediately and shares requests already in flight', async () => {
    const store = new Store();
    store.dispatch({ type: 'SET_PROVIDER', payload: 'deepseek' });
    const token = 'manual-refresh-fixture';
    const auth = { resolveToken: async () => 'api', resolveWebToken: async () => token, invalidate() {} };
    DashboardPanel.createOrShow(store, auth);
    const panel = (DashboardPanel as any).instance;
    panel.panel.visible = true;
    const post = sinon.spy(panel.panel.webview, 'postMessage');
    const api = DeepseekWebApi.getInstance();
    const windows = calc.deepseekCalendarWindows();
    const read = sinon.stub(api as any, 'readCostCurve');
    const initialWeek = { status: 'ready', points: [{ tMs: windows.weekStart, cumulativeRmb: 4 }] };
    const pending = new Map<number, (result: any) => void>();
    read.onFirstCall().resolves({ status: 'empty' });
    read.onSecondCall().resolves(initialWeek);
    read.callsFake((_: string, _currency: string, startMs: number) => new Promise(resolve => pending.set(startMs, resolve)));
    try {
      await api.fetchCostCurve(token, 'CNY', windows.dayStart, windows.dayEnd);
      await api.fetchCostCurve(token, 'CNY', windows.weekStart, windows.weekEnd);
      panel.sendUpdate(store.getState());
      await new Promise(resolve => setImmediate(resolve));
      expect(read.callCount).to.equal(2);

      DashboardPanel.refreshDeepseekWebsiteCosts(store);
      await new Promise(resolve => setImmediate(resolve));
      expect([...pending.keys()]).to.deep.equal([windows.dayStart, windows.weekStart]);
      DashboardPanel.refreshDeepseekWebsiteCosts(store);
      panel.sendCostCurve('5h', windows.dayStart, windows.dayEnd);
      await new Promise(resolve => setImmediate(resolve));
      expect(read.callCount).to.equal(4);

      pending.get(windows.dayStart)!({ status: 'ready', points: [{ tMs: windows.dayStart, cumulativeRmb: 1 }] });
      pending.get(windows.weekStart)!({ status: 'ready', points: [{ tMs: windows.weekStart, cumulativeRmb: 5 }] });
      await new Promise(resolve => setImmediate(resolve));
      const results = post.getCalls().map(call => call.args[0]).filter(message => message.status === 'ready');
      expect(results).to.deep.include({ type: 'officialCurrentCost', window: '5h',
        startMs: windows.dayStart, endMs: windows.dayEnd, status: 'ready', text: '¥1.00' });
      expect(results).to.deep.include({ type: 'officialCurrentCost', window: '7d',
        startMs: windows.weekStart, endMs: windows.weekEnd, status: 'ready', text: '¥5.00' });
      expect(results.some(message => message.type === 'officialCostCurve' && message.points[0].cumulativeRmb === 1)).to.equal(true);
    } finally { panel.dispose(); }
  });
  it('rejects a response for the previous natural day if midnight passes while fetching', async () => {
    const clock = sinon.useFakeTimers(Date.parse('2026-12-02T23:59:59+08:00'));
    const store = new Store(); store.dispatch({ type: 'SET_PROVIDER', payload: 'deepseek' });
    DashboardPanel.createOrShow(store, { resolveToken: async () => 'api', resolveWebToken: async () => 'web', invalidate() {} } as any);
    const panel = (DashboardPanel as any).instance; panel.panel.visible = true;
    const post = sinon.spy(panel.panel.webview, 'postMessage');
    const pending: Array<(result: any) => void> = [];
    sinon.stub(DeepseekWebApi.prototype, 'fetchCostCurve').callsFake(() => new Promise(resolve => pending.push(resolve)));
    try {
      panel.sendUpdate(store.getState()); await clock.tickAsync(0);
      expect(pending).to.have.length(2);
      await clock.tickAsync(2000);
      for (const resolve of pending) resolve({ status: 'ready', points: [{ tMs: Date.now(), cumulativeRmb: 99 }] });
      await clock.tickAsync(0);
      expect(post.getCalls().some(call => call.args[0].type === 'officialCurrentCost' && call.args[0].status === 'ready')).to.equal(false);
    } finally { panel.dispose(); clock.restore(); }
  });
  it('keeps amount text nodes unchanged while refreshing and only writes new values once', () => {
    const html = (DashboardPanel.prototype as any).getHtml.call({ store: { getState: () => ({ ...defaultState(), activeProvider: 'deepseek' }) } }, 'nonce', 'en') as string;
    const nodes = new Map<string, any>();
    const writes: Array<{ id: string; value: string }> = [];
    const sandbox: any = { document: { getElementById(id: string) {
      if (!nodes.has(id)) {
        let content = '';
        nodes.set(id, { style: {}, get textContent() { return content; }, set textContent(value: string) { content = value; writes.push({ id, value }); } });
      }
      return nodes.get(id);
    } }, labels: {}, vscode: { postMessage() {} } };
    new Script(html.slice(html.indexOf('    function renderOfficialCurrentCost('), html.indexOf('      // Memory breakdown'))
      + '\n}\nglobalThis.update = renderCurrentUsage; globalThis.official = renderOfficialCurrentCost;').runInNewContext(sandbox);
    const usage = { isBalanceProvider: true, providerType: 'deepseek', cost5hText: '¥4.89', cost7dText: '¥15.66', officialCostDayStartMs: 1000, officialCostWeekStartMs: 0 };
    sandbox.update(usage, 'percent');
    sandbox.official({ window: '5h', startMs: 1000, status: 'ready', text: '¥6.02' });
    sandbox.official({ window: '7d', startMs: 0, status: 'ready', text: '¥19.92' });
    writes.length = 0;
    for (let i = 0; i < 3; i++) {
      sandbox.update(usage, 'percent');
      sandbox.official({ window: '5h', startMs: 1000, status: 'loading' });
      sandbox.official({ window: '7d', startMs: 0, status: 'loading' });
      expect(nodes.get('deepseek-cost-day-official').textContent).to.equal('¥6.02');
      expect(nodes.get('deepseek-cost-week-official').textContent).to.equal('¥19.92');
      sandbox.official({ window: '5h', startMs: 1000, status: 'ready', text: '¥6.02' });
      sandbox.official({ window: '7d', startMs: 0, status: 'ready', text: '¥19.92' });
    }
    expect(writes.filter(write => write.id.startsWith('deepseek-cost-'))).to.deep.equal([]);
    sandbox.official({ window: '5h', startMs: 1000, status: 'ready', text: '¥6.03' });
    expect(writes.filter(write => write.id.startsWith('deepseek-cost-'))).to.deep.equal([{ id: 'deepseek-cost-day-official', value: '¥6.03' }]);
    sandbox.official({ window: '5h', startMs: 1000, status: 'auth' });
    sandbox.official({ window: '5h', startMs: 1000, status: 'loading' });
    expect(nodes.get('deepseek-cost-day-official').textContent).to.equal('—');
  });
  it('renders red suffixes while keeping local amounts, ignores historical replies and clears unavailable or expired periods', () => {
    for (const locale of ['en', 'zh-CN']) {
      const state = { ...defaultState(), activeProvider: 'deepseek' };
      const html = (DashboardPanel.prototype as any).getHtml.call({ store: { getState: () => state } }, 'nonce', locale) as string;
      expect(html).to.include('id="deepseek-cost-day-official"');
      expect(html).to.include('.deepseek-official-cost { color: #f44336; }');
      const nodes = new Map<string, any>();
      const sandbox: any = { document: { getElementById(id: string) { if (!nodes.has(id)) nodes.set(id, { style: {}, textContent: '' }); return nodes.get(id); } },
        labels: {}, vscode: { postMessage() {} } };
      const start = html.indexOf('    function renderOfficialCurrentCost(');
      const end = html.indexOf('      // Memory breakdown');
      new Script(html.slice(start, end) + '\n}\nglobalThis.update = renderCurrentUsage; globalThis.official = renderOfficialCurrentCost;').runInNewContext(sandbox);
      const usage = { isBalanceProvider: true, providerType: 'deepseek', cost5hText: '¥4.89', cost7dText: '¥15.66', officialCostDayStartMs: 1000, officialCostWeekStartMs: 0 };
      sandbox.update(usage, 'percent');
      sandbox.official({ window: '5h', startMs: 1000, status: 'ready', text: '¥6.02' });
      sandbox.official({ window: '7d', startMs: 0, status: 'ready', text: '¥19.92' });
      expect(nodes.get('deepseek-cost-day').textContent + '/' + nodes.get('deepseek-cost-day-official').textContent).to.equal('¥4.89/¥6.02');
      expect(nodes.get('deepseek-cost-week').textContent + '/' + nodes.get('deepseek-cost-week-official').textContent).to.equal('¥15.66/¥19.92');
      sandbox.update(usage, 'percent'); expect(nodes.get('deepseek-cost-day-official').textContent).to.equal('¥6.02');
      sandbox.official({ window: '5h', startMs: -86400000, status: 'ready', text: '¥999' });
      expect(nodes.get('deepseek-cost-day-official').textContent).to.equal('¥6.02');
      sandbox.official({ window: '5h', startMs: 1000, status: 'auth' });
      expect(nodes.get('deepseek-cost-day-official').textContent).to.equal('—');
      expect(nodes.get('deepseek-cost-day').textContent).to.equal('¥4.89');
      sandbox.update({ ...usage, officialCostWeekStartMs: 2000 }, 'percent');
      expect(nodes.get('deepseek-cost-week-official').textContent).to.equal('—');
    }
  });
});
