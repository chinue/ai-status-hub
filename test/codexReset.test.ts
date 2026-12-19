// DESIGN: v2-test-design.md#codex-reset
import * as sinon from 'sinon';
import { Store } from '../src/store';
import { watchCodexReset, CODEX_RESET_URL } from '../src/providers/codex/reset';
import { StatusBarPresenter } from '../src/presenters/statusBar';
import { codexRateLimitsToQuota } from '../src/calc';
import { expect } from 'chai';
import { parseCodexReset, formatCodexReset } from '../src/calc';

describe('AIHOT Codex reset', () => {
  const start = '2026-12-20T02:00:00+08:00';
  const end = '2026-12-20T08:00:00+08:00';
  const page = (type = 'direct_reset', status = 'announced', from = start) => {
    const table = [{ _1: 2 }, 'loaderData', { _3: 4 }, 'codex-reset',
      { _5: 6, _7: 8 }, 'product', 'codex', 'current', { _9: 10, _11: 12, _13: 14 },
      'type', type, 'status', status, 'estimate', { _15: 16, _17: 18 }, 'from', from, 'through', end];
    return 'window.__reactRouterContext.streamController.enqueue(' + JSON.stringify(JSON.stringify(table)) + ');';
  };
  it('renders an active forecast in both languages and expires at its end', () => {
    const event = parseCodexReset(page());
    expect(event).to.deep.equal({ from: Date.parse(start), through: Date.parse(end) });
    expect(formatCodexReset(event, 'zh-CN', Date.parse(start))).to.include('预计提前重置');
    expect(formatCodexReset(event, 'en', Date.parse(start))).to.include('Estimated early reset');
    expect(formatCodexReset(event, 'en', Date.parse(end))).to.equal('');
  });
  it('ignores cards, completed events and invalid pages', () => {
    for (const html of [page('banked'), page(undefined, 'confirmed'), page(undefined, undefined, 'bad'), 'invalid', page().replace('[', '!')]) {
      expect(parseCodexReset(html)).to.equal(null);
    }
  });
});

describe('Codex reset tooltip', () => {
  it('updates without a dashboard, expires and respects pause and disposal', async () => {
    const clock = sinon.useFakeTimers({ now: Date.now() });
    const store = new Store();
    const event = { from: Date.now(), through: Date.now() + 60000 };
    const load = sinon.stub().resolves(event);
    store.dispatch({ type: 'UI_SET_LANGUAGE', payload: 'zh-CN' });
    store.dispatch({ type: 'API_SUCCESS', payload: codexRateLimitsToQuota({ primary: { used_percent: 15, window_minutes: 10080 } }, Date.now()) });
    const bar = new StatusBarPresenter(store);
    const tooltip = () => (bar as any).itemWeekly.tooltip.value as string;
    let stop: (() => void) | undefined;
    try {
      stop = watchCodexReset(store, load);
      await clock.tickAsync(1);
      expect(tooltip()).to.include(CODEX_RESET_URL).and.include('预计提前重置');
      expect(tooltip().indexOf('预计提前重置')).to.be.greaterThan(tooltip().indexOf('重置时间'));
      store.dispatch({ type: 'UI_SET_PAUSED', payload: true });
      await clock.tickAsync(60000);
      expect(tooltip()).not.to.include(CODEX_RESET_URL);
      expect(load.callCount).to.equal(1);
      store.dispatch({ type: 'UI_SET_PAUSED', payload: false });
      await clock.tickAsync(1);
      expect(load.callCount).to.equal(2);
      stop();
      await clock.tickAsync(600001);
      expect(load.callCount).to.equal(2);
    } finally { stop?.(); bar.dispose(); clock.restore(); }
  });
});
