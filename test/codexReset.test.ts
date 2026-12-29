// DESIGN: v2-test-design.md#codex-reset
import * as sinon from 'sinon';
import { Store } from '../src/store';
import { watchCodexReset, CODEX_RESET_URL } from '../src/providers/codex/reset';
import { watchAntigravityReset, ANTIGRAVITY_RESET_URL } from '../src/providers/gemini/reset';
import { StatusBarPresenter } from '../src/presenters/statusBar';
import { codexRateLimitsToQuota, parseCodexReset, parseAntigravityReset, formatCodexReset } from '../src/calc';
import { expect } from 'chai';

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

describe('AIHOT Antigravity reset', () => {
  const start = '2026-12-30T08:00:00+08:00';
  const end = '2026-12-30T13:30:00+08:00';
  const page = (product = 'antigravity', type = 'direct_reset', status = 'announced', hasCurrent = true) => {
    const table = hasCurrent
      ? [{ _1: 2 }, 'loaderData', { _3: 4 }, 'antigravity-reset',
        { _5: 6, _7: 8 }, 'product', product, 'current', { _9: 10, _11: 12, _13: 14 },
        'type', type, 'status', status, 'estimate', { _15: 16, _17: 18 }, 'from', start, 'through', end]
      : [{ _1: 2 }, 'loaderData', { _3: 4 }, 'antigravity-reset',
        { _5: 6 }, 'product', product];
    return 'window.__reactRouterContext.streamController.enqueue(' + JSON.stringify(JSON.stringify(table)) + ');';
  };

  it('parses an active antigravity announcement and ignores empty or mismatched pages', () => {
    expect(parseAntigravityReset(page())).to.deep.equal({ from: Date.parse(start), through: Date.parse(end) });
    expect(parseAntigravityReset(page('antigravity', 'direct_reset', 'announced', false))).to.equal(null);
    expect(parseAntigravityReset(page('codex'))).to.equal(null);
    expect(parseAntigravityReset(page('antigravity', 'banked'))).to.equal(null);
    expect(parseAntigravityReset(page('antigravity', 'direct_reset', 'confirmed'))).to.equal(null);
  });

  it('shows the Antigravity reset link in the Gemini status-bar tooltip (both 7d and 5h-only)', async () => {
    const clock = sinon.useFakeTimers({ now: Date.now() });
    const store = new Store();
    const event = { from: Date.now(), through: Date.now() + 60000 };
    const load = sinon.stub().resolves(event);
    store.dispatch({ type: 'SET_PROVIDER', payload: 'gemini' });
    store.dispatch({ type: 'UI_SET_LANGUAGE', payload: 'zh-CN' });
    store.dispatch({ type: 'API_SUCCESS', payload: {
      has5hLimit: true, has7dLimit: true,
      windowLimit: 100, windowUsed: 10, windowRemaining: 90, windowUsedPct: 10, windowResetAt: Date.now() + 3600000,
      weeklyLimit: 100, weeklyUsed: 20, weeklyUsedPct: 20, weeklyResetAt: Date.now() + 86400000,
      parallelLimit: 0,
    } });
    const bar = new StatusBarPresenter(store);
    const tooltip = () => (bar as any).itemWeekly.tooltip.value as string;
    let stop: (() => void) | undefined;
    try {
      stop = watchAntigravityReset(store, load);
      await clock.tickAsync(1);
      expect(tooltip()).to.include(ANTIGRAVITY_RESET_URL).and.include('预计提前重置');
      store.dispatch({ type: 'API_SUCCESS', payload: {
        has5hLimit: true, has7dLimit: false,
        windowLimit: 100, windowUsed: 10, windowRemaining: 90, windowUsedPct: 10, windowResetAt: Date.now() + 3600000,
        weeklyLimit: 0, weeklyUsed: 0, weeklyUsedPct: 0, weeklyResetAt: 0,
        parallelLimit: 0,
      } });
      await clock.tickAsync(1);
      expect(tooltip()).to.include(ANTIGRAVITY_RESET_URL).and.include('预计提前重置');
    } finally { stop?.(); bar.dispose(); clock.restore(); }
  });

  it('collects only confirmed early resets for codex/gemini, ignores rebounds, and deduplicates within 60s', () => {
    const { collectWeeklyResetTimestamps } = require('../src/calc');
    const start = 1_700_000_000_000;
    const end = start + 7 * 86400_000;
    const api = (ts: number, pct: number) => ({ timestamp: ts, source: 'api', apiWeeklyPct: pct });
    const baseState = {
      activeProvider: 'gemini',
      windowAnchors: { providerId: 'gemini', window7dStartMs: start + 2 * 86400_000, window7dResetAtMs: end, window5hStartMs: start, window5hResetAtMs: start + 3600_000, updatedAt: start, source: 'api' },
      estHistory: [
        api(start + 100_000, 50),
        api(start + 200_000, 0),   // transient dip
        api(start + 300_000, 48),  // rebounds >= 80% of 50
        api(start + 2 * 86400_000 + 30_000, 0), // duplicate within 60s of anchor
      ],
    };
    expect(collectWeeklyResetTimestamps(baseState, start, end)).to.deep.equal([start + 2 * 86400_000]);
    expect(collectWeeklyResetTimestamps({ ...baseState, activeProvider: 'claude' }, start, end)).to.deep.equal([]);
  });
});
