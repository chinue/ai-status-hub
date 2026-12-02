// DESIGN: v2-test-design.md#deepseek-official-cost-curve
import { expect } from 'chai';
import * as sinon from 'sinon';
import * as calc from '../src/calc';
import { DeepseekWebApi } from '../src/providers/deepseek/webApi';
import { DashboardPanel } from '../src/presenters/dashboard';
import { Store } from '../src/store';

const day = Date.parse('2026-12-01T00:00:00+08:00');
const hour = 3600000;
const wrap = (payload: any) => ({ code: 0, data: { biz_code: 0, biz_data: payload } });
const payload = () => ({ start: day / 1000, end: (day + 24 * hour) / 1000, bucket: 3600,
  data: [{ currency: 'CNY', series: [
    { api_key: 'one', model: 'deepseek-flash', buckets: [{ time: day / 1000, cost: '0.1' }, { time: day / 1000 + 3600, cost: '0.3' }] },
    { api_key: 'two', model: 'deepseek-pro', buckets: [{ time: day / 1000, cost: '0.2' }] },
  ] }, { currency: 'USD', series: [{ buckets: [{ time: day / 1000, cost: '999' }] }] }] });
const parse = (...args: any[]) => (calc as any).parseDeepseekCostCurve(...args);

describe('DeepSeek official cost curve', () => {
  afterEach(() => sinon.restore());
  it('aggregates models and keys by currency and places cumulative points at bucket ends', () => {
    const result = parse(wrap(payload()), 'CNY', day, day + 24 * hour, day + 30 * hour);
    expect(result.bucketSeconds).to.equal(3600);
    expect(result.points[0]).to.deep.equal({ tMs: day, cumulativeRmb: 0 });
    expect(result.points[1].tMs).to.equal(day + hour);
    expect(result.points[1].cumulativeRmb).to.be.closeTo(0.3, 1e-10);
    expect(result.points[2].cumulativeRmb).to.be.closeTo(0.6, 1e-10);
    expect(result.points[result.points.length - 1].tMs).to.equal(day + 24 * hour);
  });
  it('uses daily buckets for weeks, clips ongoing buckets to now, and leaves the future blank', () => {
    const raw = payload(); raw.bucket = 86400;
    raw.data = [{ currency: 'CNY', series: [{ api_key: 'one', model: 'deepseek-flash', buckets: [{ time: day / 1000, cost: '2' }] }] }];
    const result = parse(wrap(raw), 'CNY', day, day + 24 * hour, day + 2 * hour);
    expect(result.points).to.deep.equal([{ tMs: day, cumulativeRmb: 0 }, { tMs: day + 2 * hour, cumulativeRmb: 2 },
      { tMs: day + 24 * hour, cumulativeRmb: null }]);
    expect(parse(wrap({ ...payload(), data: [] }), 'CNY', day, day + 24 * hour, day + hour)).to.equal(null);
  });
  it('rejects business errors, malformed buckets, range mismatch and unknown currency without fake zeros', () => {
    expect(parse({ code: 40003 }, 'CNY', day, day + 24 * hour)).to.equal(null);
    for (const bad of [null, '', true, '-1', 'NaN', Infinity]) {
      const raw = payload(); (raw.data[0].series[0].buckets[0] as any).cost = bad;
      expect(parse(wrap(raw), 'CNY', day, day + 24 * hour)).to.equal(null);
    }
    expect(parse(wrap({ ...payload(), bucket: 0 }), 'CNY', day, day + 24 * hour)).to.equal(null);
    expect(parse(wrap(payload()), 'CNY', day - hour, day + 24 * hour)).to.equal(null);
    expect(parse(wrap(payload()), 'EUR', day, day + 24 * hour)).to.equal(null);
  });
  it('deduplicates concurrent fetches, caches briefly and sends only website credentials to the fixed endpoint', async () => {
    const clock = sinon.useFakeTimers(day + 30 * hour);
    try {
      const fetcher = sinon.stub().resolves({ ok: true, status: 200, json: async () => wrap(payload()) });
      const api: any = new DeepseekWebApi(fetcher as any);
      const [a, b] = await Promise.all([api.fetchCostCurve('web-fixture', 'CNY', day, day + 24 * hour), api.fetchCostCurve('web-fixture', 'CNY', day, day + 24 * hour)]);
      expect(a.status).to.equal('ready'); expect(b).to.deep.equal(a); expect(fetcher.callCount).to.equal(1);
      const [url, opts] = fetcher.firstCall.args;
      expect(url).to.include('https://platform.deepseek.com/api/v0/usage/by_api_key/cost?');
      expect(url).to.include('tz=28800'); expect(opts.headers.Authorization).to.equal('Bearer web-fixture');
      expect(opts.redirect).to.equal('error');
      await api.fetchCostCurve('web-fixture', 'CNY', day, day + 24 * hour); expect(fetcher.callCount).to.equal(1);
      await clock.tickAsync(60001);
      await api.fetchCostCurve('web-fixture', 'CNY', day, day + 24 * hour); expect(fetcher.callCount).to.equal(2);
      await api.fetchCostCurve('different-web', 'CNY', day, day + 24 * hour); expect(fetcher.callCount).to.equal(3);
    } finally { clock.restore(); }
  });
  it('contains auth, business, JSON and timeout failures and does not expose tokens', async () => {
    for (const response of [{ ok: false, status: 401 }, { ok: true, status: 200, json: async () => ({ code: 40003 }) },
      { ok: true, status: 200, json: async () => { throw new Error('web-private'); } }]) {
      const result = await (new DeepseekWebApi(sinon.stub().resolves(response) as any) as any).fetchCostCurve('web-private', 'CNY', day, day + 24 * hour);
      expect(['auth', 'error']).to.include(result.status); expect(JSON.stringify(result)).not.to.include('web-private');
    }
    const clock = sinon.useFakeTimers();
    try {
      const fetcher = (_url: string, opts: any) => new Promise((_resolve, reject) => opts.signal.addEventListener('abort', () => reject(new Error('aborted'))));
      const promise = (new DeepseekWebApi(fetcher as any) as any).fetchCostCurve('fixture', 'CNY', day, day + 24 * hour);
      await clock.tickAsync(15000); expect((await promise).status).to.equal('error'); expect(clock.countTimers()).to.equal(0);
    } finally { clock.restore(); }
  });
  it('keeps official history selectable even without local request logs', () => {
    const store = new Store(); store.dispatch({ type: 'SET_PROVIDER', payload: 'deepseek' });
    DashboardPanel.createOrShow(store);
    const panel = (DashboardPanel as any).instance;
    try {
      const message = panel.buildDashboardMessage(store.getState());
      expect(message.costCurveOptions.options5h).not.to.have.length(0);
      expect(message.costCurveOptions.options7d).not.to.have.length(0);
    } finally { panel.dispose(); }
  });
  it('posts website results after local data and suppresses an older overlapping request', async () => {
    const store = new Store(); store.dispatch({ type: 'SET_PROVIDER', payload: 'deepseek' });
    let webToken: string | undefined = 'web-fixture';
    const auth = { resolveToken: async () => 'api', resolveWebToken: async () => webToken, invalidate() {} };
    DashboardPanel.createOrShow(store, auth as any);
    const panel = (DashboardPanel as any).instance;
    const post = sinon.spy(panel.panel.webview, 'postMessage');
    const requests: Array<(value: any) => void> = [];
    sinon.stub(DeepseekWebApi.prototype as any, 'fetchCostCurve').callsFake(() => new Promise(r => requests.push(r)));
    const result = { status: 'ready', points: [{ tMs: day, cumulativeRmb: 1 }], bucketSeconds: 3600 };
    try {
      panel.sendCostCurve('5h', day, day + 24 * hour);
      await new Promise(r => setImmediate(r));
      panel.sendCostCurve('5h', day + 24 * hour, day + 48 * hour);
      await new Promise(r => setImmediate(r));
      requests[1](result); await new Promise(r => setImmediate(r));
      requests[0](result); await new Promise(r => setImmediate(r));
      const ready = post.getCalls().map(c => c.args[0]).filter(m => m.type === 'officialCostCurve' && m.status === 'ready');
      expect(ready).to.have.length(1); expect(ready[0].startMs).to.equal(day + 24 * hour);
      panel.sendCostCurve('5h', day, day + 24 * hour); await new Promise(r => setImmediate(r));
      webToken = undefined;
      requests[2](result); await new Promise(r => setImmediate(r));
      expect(post.getCalls().filter(c => c.args[0].status === 'ready')).to.have.length(1);
    } finally { panel.dispose(); }
  });
  it('does not call the website without a saved session and leaves a useful status next to local data', async () => {
    const store = new Store(); store.dispatch({ type: 'SET_PROVIDER', payload: 'deepseek' });
    DashboardPanel.createOrShow(store);
    const panel = (DashboardPanel as any).instance;
    const post = sinon.spy(panel.panel.webview, 'postMessage');
    const fetch = sinon.stub(DeepseekWebApi.prototype as any, 'fetchCostCurve');
    try {
      panel.sendCostCurve('5h', day, day + 24 * hour);
      expect(post.firstCall.args[0].type).to.equal('costCurve');
      await new Promise(r => setImmediate(r));
      expect(fetch.called).to.equal(false); expect(post.lastCall.args[0].status).to.equal('missing');
    } finally { panel.dispose(); }
  });
  it('posts the local curve immediately while website data is pending and discards responses after switching providers', async () => {
    const store = new Store(); store.dispatch({ type: 'SET_PROVIDER', payload: 'deepseek' });
    const auth = { resolveToken: async () => 'api-fixture', resolveWebToken: async () => 'web-fixture', invalidate() {} };
    DashboardPanel.createOrShow(store, auth as any);
    const panel = (DashboardPanel as any).instance;
    const post = sinon.spy(panel.panel.webview, 'postMessage');
    let resolve!: (value: any) => void;
    const fetch = sinon.stub(DeepseekWebApi.prototype as any, 'fetchCostCurve').returns(new Promise(r => { resolve = r; }));
    try {
      panel.sendCostCurve('5h', day, day + 24 * hour);
      expect(post.firstCall.args[0].type).to.equal('costCurve');
      await Promise.resolve(); await Promise.resolve();
      expect(fetch.calledOnce).to.equal(true);
      const other = new Store(); DashboardPanel.createOrShow(other);
      resolve({ status: 'ready', points: [{ tMs: day, cumulativeRmb: 0 }], bucketSeconds: 3600 });
      await new Promise(r => setImmediate(r));
      expect(post.getCalls().some(c => c.args[0].type === 'officialCostCurve' && c.args[0].status === 'ready')).to.equal(false);
    } finally { panel.dispose(); }
  });
});
