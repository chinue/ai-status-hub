import { expect } from 'chai';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { ApiHistoryService, mergeApiHistoryEntries } from '../src/services/apiHistoryService';
import { Store } from '../src/store';
import type { EstHistoryEntry } from '../src/types';

function makeEntry(timestamp: number, pct: number, source: 'api' | 'short' = 'api'): EstHistoryEntry {
  return {
    timestamp,
    source,
    apiWeeklyPct: pct,
    apiWindowPct: pct,
    estimatedWeeklyPct: pct,
    estimatedWindowPct: pct,
    localCost7d: 0,
    localCost5h: 0,
    weeklyP: 0,
    weeklyC: 0,
    weeklyK: 0,
    windowP: 0,
    windowC: 0,
    windowK: 0,
    windowStartMs: 0,
    weeklyStartMs: 0,
  };
}

describe('ApiHistoryService', () => {
  it('merges, deduplicates by timestamp+source, sorts ascending, and prioritizes official api entries', () => {
    const merged = mergeApiHistoryEntries(
      [makeEntry(2000, 10), makeEntry(1000, 5), makeEntry(2000, 11, 'short')],
      [makeEntry(3000, 20), makeEntry(2000, 12)],
      3,
    );
    expect(merged.map(e => [e.timestamp, e.source, e.apiWeeklyPct])).to.deep.equal([
      [1000, 'api', 5],
      [2000, 'api', 12],
      [3000, 'api', 20],
    ]);

    const manyShorts = Array.from({ length: 500 }, (_, i) => makeEntry(10_000 + i, 0, 'short'));
    const preserved = mergeApiHistoryEntries([makeEntry(1000, 42, 'api')], manyShorts, 100);
    expect(preserved.filter(e => e.source === 'api').map(e => e.apiWeeklyPct)).to.deep.equal([42]);
    expect(preserved.filter(e => e.source === 'short')).to.have.length(20);
    expect(preserved.filter(e => e.source === 'short')[0].timestamp).to.equal(10_480);

    // Small cap with 0 api entries must not return an empty array.
    expect(mergeApiHistoryEntries([], [makeEntry(1000, 0, 'short'), makeEntry(2000, 0, 'short')], 1).map(e => e.timestamp))
      .to.deep.equal([2000]);

    // Both api and short over limits: keep newest 80 api + newest 20 short in ascending order.
    const manyApi = Array.from({ length: 95 }, (_, i) => makeEntry(1000 + i, i, 'api'));
    const both = mergeApiHistoryEntries(manyApi, manyShorts.slice(0, 50), 100);
    expect(both).to.have.length(100);
    expect(both.filter(e => e.source === 'api')).to.have.length(80);
    expect(both.filter(e => e.source === 'short')).to.have.length(20);
  });

  it('merges entries from multiple simulated windows without overwriting or duplicating', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ash-api-hist-'));
    const file = path.join(dir, 'history.jsonl');
    try {
      const storeA = new Store();
      const storeB = new Store();
      const svcA = new ApiHistoryService(file);
      const svcB = new ApiHistoryService(file);
      svcA.setStore(storeA);
      svcB.setStore(storeB);

      storeA.dispatch({ type: 'API_HISTORY', payload: { maxEntries: 100, entry: makeEntry(1000, 10) } });
      await svcA.persistIfEnabled();

      // Window B does not have entry 1000 in memory, only 2000
      storeB.dispatch({ type: 'API_HISTORY', payload: { maxEntries: 100, entry: makeEntry(2000, 20) } });
      await svcB.persistIfEnabled();

      // Window A saves again with duplicate 1000 and new 3000
      storeA.dispatch({ type: 'API_HISTORY', payload: { maxEntries: 100, entry: makeEntry(3000, 30) } });
      await svcA.persistIfEnabled();

      const loaded = await svcA.readFromDisk();
      expect(loaded.map(e => [e.timestamp, e.apiWeeklyPct])).to.deep.equal([
        [1000, 10],
        [2000, 20],
        [3000, 30],
      ]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('serializes concurrent in-process persistIfEnabled calls without losing entries or colliding on tmp files', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ash-api-hist-conc-'));
    const file = path.join(dir, 'history.jsonl');
    try {
      const store = new Store();
      const svc = new ApiHistoryService(file);
      svc.setStore(store);

      const writes = [1, 2, 3, 4, 5].map(i => {
        store.dispatch({ type: 'API_HISTORY', payload: { maxEntries: 100, entry: makeEntry(1000 * i, i * 10) } });
        return svc.persistIfEnabled();
      });
      await Promise.all(writes);

      const loaded = await svc.readFromDisk();
      expect(loaded.map(e => e.timestamp)).to.deep.equal([1000, 2000, 3000, 4000, 5000]);
      const leftovers = (await fs.readdir(dir)).filter(name => name.endsWith('.tmp'));
      expect(leftovers).to.deep.equal([]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('preserves optional apiMonthlyPct across disk round-trip and merges with legacy entries', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ash-api-hist-monthly-'));
    const file = path.join(dir, 'history.jsonl');
    try {
      const store = new Store();
      const svc = new ApiHistoryService(file);
      svc.setStore(store);

      store.dispatch({ type: 'API_HISTORY', payload: { maxEntries: 100, entry: makeEntry(1000, 0) } });
      store.dispatch({ type: 'API_HISTORY', payload: { maxEntries: 100, entry: { ...makeEntry(2000, 0), apiMonthlyPct: 3.45 } } });
      await svc.persistIfEnabled();

      const loaded = await svc.readFromDisk();
      expect(loaded[0].apiMonthlyPct).to.equal(undefined);
      expect(loaded[1].apiMonthlyPct).to.equal(3.45);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
