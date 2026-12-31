// DESIGN: v2-phase2-implementation.md#storets
// AGENTS: pure-reducer | no-mutation
import { AppState, Action, AuthStatus } from './types';
import { trimApiHistory } from './calc';

export const defaultState = (): AppState => ({
  quota: null,
  lastFetchAt: null,
  lastSuccessfulFetchAt: null,
  error: null,
  authStatus: 'unknown',
  dataSource: 'no-data',
  isLoading: false,
  localEstimate: null,
  usageEntries: [],
  estHistory: [],
  windowAnchors: null,
  activeProvider: 'codex',
  ui: {
    displayMode: 'percent',
    language: 'auto',
    isPaused: false,
  },
});

function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'INIT':
      return state;

    case 'CACHE_LOADED':
      return {
        ...state,
        quota: action.payload,
        lastFetchAt: action.fetchedAt ?? null,
        lastSuccessfulFetchAt: action.fetchedAt ?? null,
        dataSource: 'cache',
        // Preserve existing error so API failures are not hidden by cache restore
        error: state.error,
      };

    case 'API_SUCCESS': {
      const now = Date.now();
      return {
        ...state,
        quota: action.payload,
        lastFetchAt: now,
        lastSuccessfulFetchAt: now,
        dataSource: action.source ?? 'api',
        error: null,
        authStatus: state.authStatus === 'missing' || state.authStatus === 'failed' || state.authStatus === 'expired' ? 'authenticated' : state.authStatus,
        isLoading: false,
      };
    }

    case 'API_ERROR':
      return {
        ...state,
        error: action.payload.error,
        isLoading: false,
        // Record the attempt time so dashboard age indicator updates even on failure
        lastFetchAt: Date.now(),
        authStatus: action.payload.authFailed
          ? (state.authStatus === 'authenticated' ? 'expired' : 'failed')
          : state.authStatus,
      };

    case 'LOCAL_ESTIMATE': {
      const payload = action.payload;
      const current = state.localEstimate;
      const entries = payload.entries ?? state.usageEntries;

      // 如果 localEstimate 已存在，且 payload 中每个字段的值都与当前值严格相等，
      // 且 entries 没有变化，则返回原 state 引用，Store 会跳过所有 listener（避免不必要的 UI 刷新）
      if (
        current && !action.localQuota &&
        Object.keys(payload).every((k) => k === 'entries' || (payload as any)[k] === (current as any)[k]) &&
        entries === state.usageEntries
      ) {
        return state;
      }

      const next: AppState = {
        ...state,
        quota: state.dataSource === 'local-only' || !state.quota ? action.localQuota ?? state.quota : state.quota,
        usageEntries: entries,
        localEstimate: current
          ? { ...current, ...payload }
          : {
              weeklyPct: 0,
              windowPct: 0,
              weeklyP: 0,
              weeklyC: 0,
              weeklyK: 0,
              windowP: 0,
              windowC: 0,
              windowK: 0,
              calibratedAt: null,
              cost5h: 0,
              cost7d: 0,
              costToday: 0,
              requestsToday: 0,
              tokensToday: 0,
              tokensOutToday: 0,
              tokensCacheReadToday: 0,
              tokensCacheCreateToday: 0,
              tokensIn5h: 0,
              tokensOut5h: 0,
              tokensCacheRead5h: 0,
              tokensCacheCreate5h: 0,
              requests5h: 0,
              tokensIn7d: 0,
              tokensOut7d: 0,
              tokensCacheRead7d: 0,
              tokensCacheCreate7d: 0,
              requests7d: 0,
              tokensThisCycle: 0,
              tokensOutThisCycle: 0,
              tokensCacheReadThisCycle: 0,
              tokensCacheCreateThisCycle: 0,
              costThisCycle: 0,
              requestsThisCycle: 0,
              ...payload,
            },
      };
      // When we have a local estimate but no API quota yet, upgrade dataSource
      if (!state.quota && next.localEstimate) {
        next.dataSource = action.localQuota || state.dataSource === 'no-data' ? 'local-only' : state.dataSource;
      }
      return next;
    }

    case 'AUTH_STATUS':
      return { ...state, authStatus: action.payload };

    case 'UI_SET_DISPLAY_MODE':
      return { ...state, ui: { ...state.ui, displayMode: action.payload } };

    case 'CODEX_RESET':
      return { ...state, codexReset: action.payload };
    case 'UI_SET_LANGUAGE':
      return { ...state, ui: { ...state.ui, language: action.payload } };

    case 'UI_SET_PAUSED':
      return { ...state, ui: { ...state.ui, isPaused: action.payload } };

    case 'SET_PROVIDER':
      return { ...state, activeProvider: action.payload };

    case 'LOADING_START':
      return { ...state, isLoading: true };

    case 'LOADING_END':
      return { ...state, isLoading: false };

    case 'API_HISTORY': {
      const cap = Number.isFinite(action.payload.maxEntries) ? Math.max(1, Math.floor(action.payload.maxEntries)) : 10_000;
      const entry = action.payload.entry;
      const prev = state.estHistory;
      // Fast O(N) path for monotonic short-tick appends (avoids sorting 10k items every 5s).
      if (entry.source !== 'api' && prev.length > 0 && entry.timestamp >= prev[prev.length - 1].timestamp) {
        let hasApi = false;
        let firstShort = -1;
        let shortCount = 0;
        for (let i = 0; i < prev.length; i++) {
          if (prev[i].source === 'api') hasApi = true;
          else { if (firstShort === -1) firstShort = i; shortCount++; }
        }
        const maxShort = hasApi ? Math.min(200, Math.floor(cap * 0.2)) : cap;
        if (shortCount < maxShort && prev.length < cap) {
          return { ...state, estHistory: [...prev, entry] };
        }
        if (shortCount === maxShort && firstShort >= 0 && prev.length <= cap) {
          const next = prev.slice(0, firstShort).concat(prev.slice(firstShort + 1));
          next.push(entry);
          return { ...state, estHistory: next };
        }
      }
      return { ...state, estHistory: trimApiHistory([...prev, entry], cap) };
    }

    case 'API_HISTORY_LOAD':
      return { ...state, estHistory: action.payload };

    case 'WINDOW_ANCHORS_SET':
      return { ...state, windowAnchors: action.payload };

    case 'SIGN_OUT':
      return {
        ...defaultState(),
        activeProvider: state.activeProvider,
        ui: state.ui,
        estHistory: state.estHistory,
      };

    default:
      return state;
  }
}

export class Store {
  private state: AppState;
  private listeners = new Set<(s: AppState) => void>();

  constructor() {
    this.state = defaultState();
  }

  dispatch(action: Action): void {
    const next = reducer(this.state, action);
    if (next !== this.state) {
      this.state = next;
      this.listeners.forEach((fn) => {
        try { fn(this.state); } catch (e) { console.error('Store listener error', e); }
      });
    }
  }

  getState(): AppState { return this.state; }

  subscribe(fn: (s: AppState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}
