// DESIGN: v2-phase2-implementation.md#servicesschedulerts
// AGENTS: fmt->calc.ts | err->try-catch | no-disk-IO
// 💠 Generic: scheduler logic is provider-agnostic.

import { Store } from '../store';
import { IAuthProvider, IQuotaApiProvider, RateLimits } from '../providers/base/types';
import { CacheService } from './cacheService';
import { LocalUsageService } from './localUsageService';
import type { ApiHistoryService } from './apiHistoryService';
import { ConfigService } from '../config';
import { log } from '../utils';
import { DataSource, QuotaData, WindowAnchorData, WindowAnchorSource } from '../types';
import {
  deepseekCalendarWindows,
  usesDailyCostWindows,
  codexRateLimitsToQuota,
  codexWeeklyStart,
  createLinearEstimator,
  resolveLocalWindowStart,
  resolveResetTime,
} from '../calc';

const WINDOW_5H_MS = 5 * 3600 * 1000;
const WINDOW_7D_MS = 7 * 24 * 3600 * 1000;

export class Scheduler {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private generation = 0;
  private tickInFlight = false;
  private refreshPending = false;
  private refreshLocalPending = false;
  private tickTimeout: NodeJS.Timeout | null = null;
  private lastLongTick = 0;
  private readonly config = ConfigService.getInstance();

  private get longMs(): number {
    return this.config.refreshIntervalSecondsFor(this.currentProviderId()) * 1000;
  }

  constructor(
    private store: Store,
    private authService: IAuthProvider,
    private apiService: IQuotaApiProvider,
    private cacheService: CacheService,
    private localUsageService: LocalUsageService,
    private apiHistoryService?: ApiHistoryService,
  ) {}

  private currentProviderId(): string {
    return this.store.getState().activeProvider || 'codex';
  }

  private anchorsFromResets(
    providerId: string,
    window5hResetAtMs: number,
    window7dResetAtMs: number,
    updatedAt: number,
    source: WindowAnchorSource,
  ): WindowAnchorData {
    if (usesDailyCostWindows(providerId)) {
      const w = deepseekCalendarWindows(updatedAt);
      return { providerId, window5hStartMs: w.dayStart, window5hResetAtMs: w.dayEnd,
        window7dStartMs: w.weekStart, window7dResetAtMs: w.weekEnd, updatedAt, source };
    }
    return {
      providerId,
      window5hStartMs: Math.round(providerId === 'glm'
        ? updatedAt - WINDOW_5H_MS
        : providerId === 'gemini'
          ? resolveLocalWindowStart(window5hResetAtMs, WINDOW_5H_MS, updatedAt)
          : window5hResetAtMs - WINDOW_5H_MS),
      window5hResetAtMs: Math.round(window5hResetAtMs),
      window7dStartMs: Math.round(providerId === 'gemini'
        ? resolveLocalWindowStart(window7dResetAtMs, WINDOW_7D_MS, updatedAt)
        : window7dResetAtMs - WINDOW_7D_MS),
      window7dResetAtMs: Math.round(window7dResetAtMs),
      updatedAt: Math.round(updatedAt),
      source,
    };
  }

  private fallbackWindowAnchors(providerId: string, now: number): WindowAnchorData {
    return this.anchorsFromResets(providerId, now, now, now, 'fallback');
  }

  private stateWindowAnchors(now: number): WindowAnchorData {
    const state = this.store.getState();
    const providerId = this.currentProviderId();
    if (usesDailyCostWindows(providerId)) {
      const w = deepseekCalendarWindows(now);
      return { providerId, window5hStartMs: w.dayStart, window5hResetAtMs: w.dayEnd,
        window7dStartMs: w.weekStart, window7dResetAtMs: w.weekEnd, updatedAt: now, source: 'fallback' };
    }
    if (state.windowAnchors?.providerId === providerId) {
      const saved = state.windowAnchors;
      const win5hReset = state.quota?.has5hLimit === false
        ? now
        : (saved.window5hResetAtMs > 0 ? resolveResetTime(saved.window5hResetAtMs, WINDOW_5H_MS, now).resetAt : now);
      const win7dReset = state.quota?.has7dLimit === false
        ? now
        : (saved.window7dResetAtMs > 0 ? resolveResetTime(saved.window7dResetAtMs, WINDOW_7D_MS, now).resetAt : now);
      const win5hStart = state.quota?.has5hLimit === false || providerId === 'glm'
        ? now - WINDOW_5H_MS
        : (win5hReset !== saved.window5hResetAtMs ? win5hReset - WINDOW_5H_MS : saved.window5hStartMs);
      const win7dStart = state.quota?.has7dLimit === false
        ? now - WINDOW_7D_MS
        : (win7dReset !== saved.window7dResetAtMs ? win7dReset - WINDOW_7D_MS : saved.window7dStartMs);
      return {
        ...saved,
        window5hStartMs: win5hStart,
        window5hResetAtMs: win5hReset,
        window7dStartMs: win7dStart,
        window7dResetAtMs: win7dReset,
      };
    }
    if (state.quota) {
      return this.anchorsFromResets(
        providerId,
        state.quota.has5hLimit === false || (providerId === 'gemini' && state.quota.windowResetAt <= 0)
          ? now : resolveResetTime(state.quota.windowResetAt, WINDOW_5H_MS, now).resetAt,
        state.quota.has7dLimit === false || (providerId === 'gemini' && state.quota.weeklyResetAt <= 0)
          ? now : resolveResetTime(state.quota.weeklyResetAt, WINDOW_7D_MS, now).resetAt,
        now,
        'fallback',
      );
    }
    return this.fallbackWindowAnchors(providerId, now);
  }

  private async resolveWindowAnchorsFromFallbackChain(now: number, generation = this.generation): Promise<WindowAnchorData> {
    const providerId = this.currentProviderId();
    if (usesDailyCostWindows(providerId)) return this.stateWindowAnchors(now);
    const stateAnchors = this.store.getState().windowAnchors;
    if (stateAnchors?.providerId === providerId) {
      return this.stateWindowAnchors(now);
    }

    const diskAnchors = await this.cacheService.readWindowAnchors(providerId);
    const quota = this.store.getState().quota;
    const anchors = {
      ...(diskAnchors ?? this.fallbackWindowAnchors(providerId, now)),
      ...(providerId === 'glm' ? { window5hStartMs: now - WINDOW_5H_MS } : {}),
      ...(quota?.has5hLimit === false
        ? { window5hStartMs: now - WINDOW_5H_MS, window5hResetAtMs: now } : {}),
      ...(quota?.has7dLimit === false
        ? { window7dStartMs: now - WINDOW_7D_MS, window7dResetAtMs: now } : {}),
    };
    if (generation === this.generation) this.store.dispatch({ type: 'WINDOW_ANCHORS_SET', payload: anchors });
    return anchors;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    // Ensure first tick is a long tick so we fetch API data immediately
    this.lastLongTick = Date.now() - this.longMs;
    // First tick immediately (fetch API data as soon as possible)
    this.schedule(Date.now());
  }

  stop(): void {
    this.running = false;
    this.generation++;
    if (this.store.getState().isLoading) this.store.dispatch({ type: 'LOADING_END' });
    this.refreshPending = false;
    this.refreshLocalPending = false;
    if (this.tickTimeout) { clearTimeout(this.tickTimeout); this.tickTimeout = null; }
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
  }

  /** Manual refresh: force a long tick (API fetch) immediately. */
  force(): void {
    if (!this.running) return;
    this.refreshLocalPending = true;
    log('Scheduler: force() called, triggering long tick');
    if (this.tickInFlight) {
      this.refreshPending = true;
      return;
    }
    this.apiService.invalidateCache?.();
    if (this.timer) clearTimeout(this.timer);
    // Reset lastLongTick so the next tick is guaranteed to be a long tick
    this.lastLongTick = Date.now() - this.longMs;
    this.schedule(Date.now() + 50);
  }

  private schedule(at: number): void {
    if (!this.running) return;
    if (this.timer) clearTimeout(this.timer);
    const delay = Math.max(0, at - Date.now());
    this.timer = setTimeout(() => this.tick(), delay);
  }

  private async tick(): Promise<void> {
    if (!this.running) return;
    if (this.tickInFlight) {
      this.schedule(Date.now() + 1000);
      return;
    }
    this.timer = null;
    this.tickInFlight = true;
    const now = Date.now();
    const generation = this.generation;
    const forced = this.refreshPending;
    this.refreshPending = false;
    const paused = this.store.getState().ui.isPaused;
    const isLong = !paused && (forced || now - this.lastLongTick >= this.longMs);
    let operation: Promise<void> | undefined;
    let timedOut = false;

    try {
      // Invalidate after the previous request settles so its cache cannot mask a forced refresh.
      if (forced && !paused) this.apiService.invalidateCache?.();
      if (paused) {
        // Keep lastLongTick unchanged while paused so resuming refreshes promptly.
      } else if (isLong) {
        // Count attempts too: failures must not create zero-delay retry loops.
        this.lastLongTick = now;
        operation = this.doLongTick(generation);
        await Promise.race([
          operation,
          new Promise<void>((_, reject) => {
            this.tickTimeout = setTimeout(() => {
              timedOut = true;
              reject(new Error('Tick timeout'));
            }, 60_000);
          }),
        ]);
        this.lastLongTick = now;
      } else {
        await this.doShortTick();
      }
    } catch (err) {
      log(`Scheduler tick error: ${err}`);
      if (generation === this.generation && this.store.getState().isLoading) {
        this.store.dispatch({ type: 'LOADING_END' });
      }
      // On timeout, advance generation so any late result is discarded, and release the lock
      // instead of awaiting a potentially hung operation forever.
      if (timedOut && operation) {
        this.generation++;
        operation.catch(lateError => { log(`Scheduler late tick error: ${lateError}`); });
      }
    } finally {
      if (this.tickTimeout) { clearTimeout(this.tickTimeout); this.tickTimeout = null; }
      this.tickInFlight = false;
    }

    const nextLong = this.lastLongTick + this.longMs;
    const nextShort = Date.now() + this.config.shortRefreshIntervalSeconds * 1000;
    this.schedule(this.refreshPending ? Date.now() + 50 : Math.min(nextLong, nextShort));
  }

  private async doShortTick(): Promise<void> {
    const generation = this.generation;
    if (this.store.getState().ui.isPaused) {
      return;
    }
    const state = this.store.getState();
    if (state.activeProvider === 'autodl') {
      await this.publishLocalUsage(Date.now(), generation);
      return;
    }

    const quota = state.quota;

    const anchors = this.stateWindowAnchors(Date.now());
    const localUsage = await this.localUsageService.getLocalUsage({
      ...(anchors.providerId === 'codex' || anchors.providerId === 'gemini' ? { weeklyStartMs: anchors.window7dStartMs } : {}),
      weeklyResetAtMs: anchors.window7dResetAtMs,
      windowResetAtMs: anchors.window5hResetAtMs,
      dataRetentionDays: this.config.dataRetentionDays,
    });

    if (generation !== this.generation) return;

    // Skip short tick when no local data is available to avoid overwriting
    // API percentages with zeros.
    if (localUsage.entries.length === 0) {
      // Ownership changes can move every local record to another provider.
      // Clear stale usage without replacing official quota percentages.
      if (state.usageEntries.length > 0) await this.publishLocalUsage(Date.now(), generation);
      return;
    }

    const weeklyEstimator = createLinearEstimator();
    const windowEstimator = createLinearEstimator();
    const previous = state.localEstimate;
    if (previous) {
      Object.assign(weeklyEstimator, { P: previous.weeklyP, C: previous.weeklyC, k: previous.weeklyK });
      Object.assign(windowEstimator, { P: previous.windowP, C: previous.windowC, k: previous.windowK });
    }
    const weeklyPct = weeklyEstimator.estimate(localUsage.officialCostThisCycle ?? localUsage.costThisCycle);
    const windowPct = windowEstimator.estimate(localUsage.officialCost5h ?? localUsage.cost5h);

    // Only revisit uncalibrated local snapshots. Never replace API or cached quota with logs.
    const refreshLocal = state.activeProvider === 'codex' && state.dataSource === 'local-only'
      && weeklyPct === null && windowPct === null;
    const rateLimits = !quota || refreshLocal ? await this.localUsageService.getRateLimits() : null;
    if (generation !== this.generation) return;
    const localQuota = rateLimits && (rateLimits.primary || rateLimits.secondary) && state.activeProvider === 'codex'
      ? codexRateLimitsToQuota(rateLimits, Date.now()) : undefined;
    const reported = localQuota ?? quota;
    const weeklyPctLocal = reported ? reported.weeklyUsedPct : rateLimits?.secondary?.used_percent;
    const windowPctLocal = reported ? reported.windowUsedPct : rateLimits?.primary?.used_percent;

    const payload: any = {
      cost5h: localUsage.cost5h,
      cost7d: localUsage.cost7d,
      costToday: localUsage.costToday,
      // Full detail for tooltip / dashboard (from memory, no disk access)
      requestsToday: localUsage.requestsToday,
      tokensToday: localUsage.tokensToday,
      tokensOutToday: localUsage.tokensOutToday,
      tokensCacheReadToday: localUsage.tokensCacheReadToday,
      tokensCacheCreateToday: localUsage.tokensCacheCreateToday,
      tokensIn5h: localUsage.tokensIn5h,
      tokensOut5h: localUsage.tokensOut5h,
      tokensCacheRead5h: localUsage.tokensCacheRead5h,
      tokensCacheCreate5h: localUsage.tokensCacheCreate5h,
      requests5h: localUsage.requests5h,
      tokensIn7d: localUsage.tokensIn7d,
      tokensOut7d: localUsage.tokensOut7d,
      tokensCacheRead7d: localUsage.tokensCacheRead7d,
      tokensCacheCreate7d: localUsage.tokensCacheCreate7d,
      requests7d: localUsage.requests7d,
      tokensThisCycle: localUsage.tokensThisCycle,
      tokensOutThisCycle: localUsage.tokensOutThisCycle,
      tokensCacheReadThisCycle: localUsage.tokensCacheReadThisCycle,
      tokensCacheCreateThisCycle: localUsage.tokensCacheCreateThisCycle,
      costThisCycle: localUsage.costThisCycle,
      requestsThisCycle: localUsage.requestsThisCycle,
      // Dashboard aggregates consume entries, so publish fresh costs on short ticks too.
      entries: localUsage.entries,
    };

    // Prefer calibration estimates when valid; otherwise use local rate limits.
    // Guard: when an API quota exists, only overwrite if the calibrated estimate
    // is within 5 percentage points of the API value. This prevents severe drift
    // when local session files don't reflect all usage (e.g. other devices,
    // VS Code Copilot Chat, etc.).
    const PCT_THRESHOLD = 5;
    if (weeklyPct !== null) {
      if (!quota || Math.abs(weeklyPct - quota.weeklyUsedPct) <= PCT_THRESHOLD) {
        payload.weeklyPct = weeklyPct;
      }
    } else if (weeklyPctLocal !== undefined) {
      payload.weeklyPct = weeklyPctLocal;
    }

    if (windowPct !== null) {
      if (!quota || Math.abs(windowPct - quota.windowUsedPct) <= PCT_THRESHOLD) {
        payload.windowPct = windowPct;
      }
    } else if (windowPctLocal !== undefined) {
      payload.windowPct = windowPctLocal;
    }

    // When we have local rate limits but no API calibration yet,
    // set a synthetic calibratedAt so resolveWeeklyPct uses these values.
    if (rateLimits && ((weeklyPct === null && weeklyPctLocal !== undefined) || (windowPct === null && windowPctLocal !== undefined))) {
      payload.calibratedAt = Date.now();
    }

    this.store.dispatch({
      type: 'LOCAL_ESTIMATE',
      localQuota,
      payload,
    });

    // Record short-tick estimator history
    const le = state.localEstimate;
    const cfg = this.config;
    this.store.dispatch({
      type: 'API_HISTORY',
      payload: {
        maxEntries: cfg.apiHistoryMaxEntries,
        entry: {
          timestamp: Math.round(Date.now()),
          source: 'short',
          apiWeeklyPct: null,
          apiWindowPct: null,
          estimatedWeeklyPct: payload.weeklyPct ?? le?.weeklyPct ?? 0,
          estimatedWindowPct: payload.windowPct ?? le?.windowPct ?? 0,
          localCost7d: localUsage.cost7d,
          localCost5h: localUsage.cost5h,
          weeklyP: le?.weeklyP ?? 0,
          weeklyC: le?.weeklyC ?? 0,
          weeklyK: le?.weeklyK ?? 0,
          windowP: le?.windowP ?? 0,
          windowC: le?.windowC ?? 0,
          windowK: le?.windowK ?? 0,
          windowStartMs: anchors.window5hStartMs,
          weeklyStartMs: anchors.window7dStartMs,
        },
      },
    });
  }

  private async publishLocalUsage(now: number, generation: number): Promise<void> {
    // Even without API or local rate_limits, still scan local session files
    // so the user sees usage data (tokens, cost, entries) in the status bar.
    // This is especially important for providers like Claude whose JSONL
    // does not contain rate_limits — without this, the UI stays blank.
    const anchors = await this.resolveWindowAnchorsFromFallbackChain(now, generation);
    if (generation !== this.generation) return;
    const localUsageFallback = await this.localUsageService.getLocalUsage({
      ...(anchors.providerId === 'codex' || anchors.providerId === 'gemini' ? { weeklyStartMs: anchors.window7dStartMs } : {}),
      weeklyResetAtMs: anchors.window7dResetAtMs,
      windowResetAtMs: anchors.window5hResetAtMs,
      dataRetentionDays: this.config.dataRetentionDays,
    });
    if (generation !== this.generation) return;
    if (this.currentProviderId() === 'autodl' || localUsageFallback.entries.length > 0 || this.store.getState().usageEntries.length > 0) {
      this.store.dispatch({
        type: 'LOCAL_ESTIMATE',
        payload: {
          cost5h: localUsageFallback.cost5h,
          cost7d: localUsageFallback.cost7d,
          costToday: localUsageFallback.costToday,
          requestsToday: localUsageFallback.requestsToday,
          tokensToday: localUsageFallback.tokensToday,
          tokensOutToday: localUsageFallback.tokensOutToday,
          tokensCacheReadToday: localUsageFallback.tokensCacheReadToday,
          tokensCacheCreateToday: localUsageFallback.tokensCacheCreateToday,
          tokensIn5h: localUsageFallback.tokensIn5h,
          tokensOut5h: localUsageFallback.tokensOut5h,
          tokensCacheRead5h: localUsageFallback.tokensCacheRead5h,
          tokensCacheCreate5h: localUsageFallback.tokensCacheCreate5h,
          requests5h: localUsageFallback.requests5h,
          tokensIn7d: localUsageFallback.tokensIn7d,
          tokensOut7d: localUsageFallback.tokensOut7d,
          tokensCacheRead7d: localUsageFallback.tokensCacheRead7d,
          tokensCacheCreate7d: localUsageFallback.tokensCacheCreate7d,
          requests7d: localUsageFallback.requests7d,
          tokensThisCycle: localUsageFallback.tokensThisCycle,
          tokensOutThisCycle: localUsageFallback.tokensOutThisCycle,
          tokensCacheReadThisCycle: localUsageFallback.tokensCacheReadThisCycle,
          tokensCacheCreateThisCycle: localUsageFallback.tokensCacheCreateThisCycle,
          costThisCycle: localUsageFallback.costThisCycle,
          requestsThisCycle: localUsageFallback.requestsThisCycle,
          entries: localUsageFallback.entries,
        },
      });
    }
  }

  private async doLongTick(generation = this.generation): Promise<void> {
    if (this.store.getState().ui.isPaused) {
      return;
    }

    if (this.refreshLocalPending) {
      this.refreshLocalPending = false;
      this.localUsageService.refresh?.();
    }

    this.store.dispatch({ type: 'LOADING_START' });
    const now = Date.now();

    // Local history must not wait for credentials or a remote quota response.
    try {
      await this.publishLocalUsage(now, generation);
    } catch (err) {
      log(`Scheduler local history error: ${err}`);
    }
    if (generation !== this.generation) return;
    if (this.currentProviderId() === 'autodl') {
      this.store.dispatch({ type: 'LOADING_END' });
      return;
    }

    // ── Step 1: try API first ────────────────────────────────────────────────
    const token = await this.authService.resolveToken();
    if (generation !== this.generation) return;
    let apiResult: import('../providers/base/types').ApiResult | null = null;

    if (!token) {
      const detailStatus = this.authService.getAuthStatus?.() ?? 'missing';
      const currentAuthStatus = this.store.getState().authStatus;
      if (currentAuthStatus !== detailStatus && currentAuthStatus !== 'failed') {
        this.store.dispatch({ type: 'AUTH_STATUS', payload: detailStatus });
      }
      log(`Scheduler: no token for provider ${this.currentProviderId()} (status=${detailStatus})`);
    }

    if (token) {
      try {
        apiResult = await this.apiService.fetchQuota(token, {
          credentialType: this.authService.getCredentialType?.() ?? 'unknown',
        });
      } catch (err) {
        log(`Scheduler: API exception for ${this.currentProviderId()}: ${(err as Error).message}`);
        apiResult = null;
      }
    }

    if (generation !== this.generation) return;

    // ── Step 2: API success ──────────────────────────────────────────────────
    if (apiResult && apiResult.ok && apiResult.data) {
      log(`Scheduler: API success for ${this.currentProviderId()}`);
      await this.processQuotaData(apiResult.data, now, 'api', true, undefined, generation);
      if (generation !== this.generation) return;
      this.store.dispatch({ type: 'LOADING_END' });
      return;
    }

    if (apiResult) {
      log(`Scheduler: API failed for ${this.currentProviderId()}: ${apiResult.error} (authFailed=${apiResult.authFailed}, networkError=${apiResult.networkError})`);
      if (apiResult.authFailed) {
        this.authService.invalidate();
      }
    }

    // ── Step 3: API failed → fallback to local JSONL rate_limits ────────────
    const rateLimits = await this.localUsageService.getRateLimits();
    if (generation !== this.generation) return;
    let quotaData: import('../types').QuotaData | null = null;
    if (rateLimits?.primary || rateLimits?.secondary) {
      quotaData = this.rateLimitsToQuota(rateLimits, now);
    }

    const previous = this.store.getState();
    const hasOfficialQuota = this.currentProviderId() === 'codex'
      && !!previous.quota && ['api', 'cache', 'stale'].includes(previous.dataSource);
    if (quotaData && !hasOfficialQuota) {
      // Local rate_limits are temporary fallback only; do NOT persist to cache
      // because they can be severely stale (e.g. other devices, old sessions).
      await this.processQuotaData(quotaData, now, 'local-only', false, undefined, generation, rateLimits);
      if (generation !== this.generation) return;
      this.store.dispatch({ type: 'LOADING_END' });
      return;
    }

    // ── Step 4: both failed ──────────────────────────────────────────────────
    const apiError = apiResult?.error ?? 'No API data and no local rate limits available.';
    this.store.dispatch({
      type: 'API_ERROR',
      payload: {
        error: apiError,
        authFailed: apiResult?.authFailed ?? false,
        networkError: apiResult?.networkError ?? false,
      },
    });

    const cached = await this.cacheService.read();
    if (generation !== this.generation) return;
    if (cached && !hasOfficialQuota) {
      this.store.dispatch({ type: 'CACHE_LOADED', payload: cached.quota, fetchedAt: cached.fetchedAt });
      if (cached.calibration) {
        this.store.dispatch({
          type: 'LOCAL_ESTIMATE',
          payload: {
            weeklyP: cached.calibration.weeklyP ?? 0,
            weeklyC: cached.calibration.weeklyC ?? 0,
            weeklyK: cached.calibration.weeklyK ?? 0,
            windowP: cached.calibration.windowP ?? 0,
            windowC: cached.calibration.windowC ?? 0,
            windowK: cached.calibration.windowK ?? 0,
            calibratedAt: cached.calibration.calibratedAt,
          },
        });
      }
    }

    this.store.dispatch({ type: 'LOADING_END' });
  }

  private async processQuotaData(
    quotaData: QuotaData,
    now: number,
    source: DataSource,
    persistToCache: boolean = true,
    anchorOverride?: WindowAnchorData,
    generation = this.generation,
    limits?: RateLimits | null,
  ): Promise<void> {
    const oldQuota = this.store.getState().quota;
    const providerId = this.currentProviderId();
    if (
      providerId === 'claude'
      && quotaData.fableWeeklyUsedPct == null
      && oldQuota?.fableWeeklyUsedPct != null
      && oldQuota.fableWeeklyResetAt != null
    ) {
      quotaData = {
        ...quotaData,
        fableWeeklyUsedPct: oldQuota.fableWeeklyUsedPct,
        fableWeeklyResetAt: oldQuota.fableWeeklyResetAt,
      };
    }
    if (
      providerId === 'claude'
      && quotaData.fableWeeklyUsedPct != null
      && quotaData.fableWeeklyResetAt != null
      && quotaData.fableWeeklyResetAt > 0
      && quotaData.fableWeeklyResetAt <= now
    ) {
      quotaData = {
        ...quotaData,
        fableWeeklyUsedPct: 0,
        fableWeeklyResetAt: resolveResetTime(
          quotaData.fableWeeklyResetAt,
          WINDOW_7D_MS,
          now,
        ).resetAt,
      };
    }
    const windowResetAt = quotaData.has5hLimit === false || (providerId === 'gemini' && quotaData.windowResetAt <= 0)
      ? now : resolveResetTime(quotaData.windowResetAt, WINDOW_5H_MS, now).resetAt;
    const weeklyResetAt = quotaData.has7dLimit === false || (providerId === 'gemini' && quotaData.weeklyResetAt <= 0)
      ? now : resolveResetTime(quotaData.weeklyResetAt, WINDOW_7D_MS, now).resetAt;
    const anchors = anchorOverride ?? this.anchorsFromResets(
      providerId,
      windowResetAt,
      weeklyResetAt,
      now,
      source === 'api' ? 'api' : 'fallback',
    );
    if ((providerId === 'codex' || providerId === 'gemini') && quotaData.weeklyLimit > 0 && quotaData.weeklyResetAt > now) {
      if (providerId === 'codex' && source === 'api') {
        try {
          limits = await this.localUsageService.getRateLimits();
        } catch (err) {
          log('Codex weekly reset history unavailable: ' + String(err));
        }
        if (generation !== this.generation) return;
      }
      anchors.window7dStartMs = codexWeeklyStart(this.store.getState(), quotaData, limits, now, source === 'api');
    }
    this.store.dispatch({ type: 'WINDOW_ANCHORS_SET', payload: anchors });

    const localUsage = await this.localUsageService.getLocalUsage({
      ...(anchors.providerId === 'codex' || anchors.providerId === 'gemini' ? { weeklyStartMs: anchors.window7dStartMs } : {}),
      weeklyResetAtMs: anchors.window7dResetAtMs,
      windowResetAtMs: anchors.window5hResetAtMs,
      dataRetentionDays: this.config.dataRetentionDays,
    });

    if (generation !== this.generation) return;

    // Official decreases or reset-window changes must replace old smoothing exactly.
    const weeklyChanged = source === 'api' && !!oldQuota && (
      quotaData.weeklyUsedPct < oldQuota.weeklyUsedPct
      || Math.abs(quotaData.weeklyResetAt - oldQuota.weeklyResetAt) > 60_000);
    const windowChanged = source === 'api' && !!oldQuota && (
      quotaData.windowUsedPct < oldQuota.windowUsedPct
      || Math.abs(quotaData.windowResetAt - oldQuota.windowResetAt) > 60_000);

    // Smoothing: preserve fine-grained local estimate when rounded value matches
    const currentEstimate = this.store.getState().localEstimate;
    let weeklyPct = quotaData.weeklyUsedPct;
    let windowPct = quotaData.windowUsedPct;
    if (currentEstimate) {
      if (!weeklyChanged && Math.round(currentEstimate.weeklyPct) === quotaData.weeklyUsedPct) {
        weeklyPct = currentEstimate.weeklyPct;
      }
      if (!windowChanged && Math.round(currentEstimate.windowPct) === quotaData.windowUsedPct) {
        windowPct = currentEstimate.windowPct;
      }
    }
    if (!weeklyChanged && oldQuota && Math.round(oldQuota.weeklyUsedPct) === quotaData.weeklyUsedPct && weeklyPct === quotaData.weeklyUsedPct) {
      weeklyPct = oldQuota.weeklyUsedPct;
    }
    if (!windowChanged && oldQuota && Math.round(oldQuota.windowUsedPct) === quotaData.windowUsedPct && windowPct === quotaData.windowUsedPct) {
      windowPct = oldQuota.windowUsedPct;
    }

    const weeklyEstimator = createLinearEstimator();
    const windowEstimator = createLinearEstimator();
    weeklyEstimator.update(weeklyPct, localUsage.officialCostThisCycle ?? localUsage.costThisCycle);
    windowEstimator.update(windowPct, localUsage.officialCost5h ?? localUsage.cost5h);

    if (persistToCache) {
      await this.cacheService.write({
        quota: quotaData,
        fetchedAt: now,
        calibration: {
          weeklyP: weeklyEstimator.P,
          weeklyC: weeklyEstimator.C,
          weeklyK: weeklyEstimator.k,
          windowP: windowEstimator.P,
          windowC: windowEstimator.C,
          windowK: windowEstimator.k,
          calibratedAt: now,
          reset5hAt: quotaData.windowResetAt,
          reset7dAt: quotaData.weeklyResetAt,
        },
      });
      if (generation !== this.generation) return;
      await this.cacheService.writeWindowAnchors(providerId, anchors);
    }

    if (generation !== this.generation) return;
    this.store.dispatch({ type: 'API_SUCCESS', payload: quotaData, source });
    this.store.dispatch({
      type: 'LOCAL_ESTIMATE',
      payload: {
        weeklyPct,
        windowPct,
        weeklyP: weeklyEstimator.P,
        weeklyC: weeklyEstimator.C,
        weeklyK: weeklyEstimator.k,
        windowP: windowEstimator.P,
        windowC: windowEstimator.C,
        windowK: windowEstimator.k,
        calibratedAt: now,
        cost5h: localUsage.cost5h,
        cost7d: localUsage.cost7d,
        costToday: localUsage.costToday,
        requestsToday: localUsage.requestsToday,
        tokensToday: localUsage.tokensToday,
        tokensOutToday: localUsage.tokensOutToday,
        tokensCacheReadToday: localUsage.tokensCacheReadToday,
        tokensCacheCreateToday: localUsage.tokensCacheCreateToday,
        tokensIn5h: localUsage.tokensIn5h,
        tokensOut5h: localUsage.tokensOut5h,
        tokensCacheRead5h: localUsage.tokensCacheRead5h,
        tokensCacheCreate5h: localUsage.tokensCacheCreate5h,
        requests5h: localUsage.requests5h,
        tokensIn7d: localUsage.tokensIn7d,
        tokensOut7d: localUsage.tokensOut7d,
        tokensCacheRead7d: localUsage.tokensCacheRead7d,
        tokensCacheCreate7d: localUsage.tokensCacheCreate7d,
        requests7d: localUsage.requests7d,
        tokensThisCycle: localUsage.tokensThisCycle,
        tokensOutThisCycle: localUsage.tokensOutThisCycle,
        tokensCacheReadThisCycle: localUsage.tokensCacheReadThisCycle,
        tokensCacheCreateThisCycle: localUsage.tokensCacheCreateThisCycle,
        costThisCycle: localUsage.costThisCycle,
        requestsThisCycle: localUsage.requestsThisCycle,
        entries: localUsage.entries,
      },
    });

    // Record estimator history for accuracy evaluation
    const cfg = this.config;
    this.store.dispatch({
      type: 'API_HISTORY',
      payload: {
        maxEntries: cfg.apiHistoryMaxEntries,
        entry: {
          timestamp: Math.round(now),
          source: 'api',
          apiWeeklyPct: quotaData.weeklyUsedPct,
          apiWindowPct: quotaData.windowUsedPct,
          ...(quotaData.monthlyUsedPct != null || quotaData.monthlyCodeUsedPct != null
            ? { apiMonthlyPct: quotaData.monthlyUsedPct ?? quotaData.monthlyCodeUsedPct }
            : {}),
          estimatedWeeklyPct: weeklyPct,
          estimatedWindowPct: windowPct,
          localCost7d: localUsage.cost7d,
          localCost5h: localUsage.cost5h,
          weeklyP: weeklyEstimator.P,
          weeklyC: weeklyEstimator.C,
          weeklyK: weeklyEstimator.k,
          windowP: windowEstimator.P,
          windowC: windowEstimator.C,
          windowK: windowEstimator.k,
          windowStartMs: anchors.window5hStartMs,
          weeklyStartMs: anchors.window7dStartMs,
        },
      },
    });
    if (this.apiHistoryService) void this.apiHistoryService.persistIfEnabled();
  }

  private rateLimitsToQuota(rateLimits: RateLimits, now: number): QuotaData {
    if (this.currentProviderId() === 'codex') return codexRateLimitsToQuota(rateLimits, now);
    const primary = rateLimits.primary;
    const secondary = rateLimits.secondary;
    // Local jsonl uses resets_at (absolute Unix timestamp in seconds);
    // API headers use resets_in_seconds (relative). Prefer resets_at.
    const windowResetAt = primary?.resets_at
      ? primary.resets_at * 1000
      : now + (primary?.resets_in_seconds ?? 5 * 3600) * 1000;
    const weeklyResetAt = secondary?.resets_at
      ? secondary.resets_at * 1000
      : now + (secondary?.resets_in_seconds ?? 7 * 24 * 3600) * 1000;
    const weeklyUsedPct = secondary?.used_percent ?? 0;
    const windowUsedPct = primary?.used_percent ?? 0;
    return {
      weeklyLimit: 100,
      weeklyUsed: weeklyUsedPct,
      weeklyUsedPct,
      weeklyResetAt,
      windowLimit: 100,
      windowUsed: windowUsedPct,
      windowRemaining: Math.max(0, 100 - windowUsedPct),
      windowUsedPct,
      windowResetAt,
      parallelLimit: 0,
    };
  }
}
