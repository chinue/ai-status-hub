// DESIGN: v2-local-estimation-design.md#quota-percentage-resolution
// AGENTS: pure-fn | fmt-here | no-side-effect
import { AutoDLBalanceResult, AutoDLWebsiteSnapshot, DeepseekDailyCostSnapshot, CostCurvePoint, DeepseekBilling, EstHistoryEntry, QuotaData, TokenPricing, AppState, UsageEntry } from './types';

/** Keep at least one supported provider visible as an entry to the dashboard. */
export function normalizeStatusBarProviders(value: unknown): string[] {
  const supported = ['codex', 'kimi', 'claude', 'glm', 'volcengine', 'deepseek', 'autodl', 'gemini', 'cursor'];
  const selected = Array.isArray(value)
    ? [...new Set(value.filter((id): id is string => typeof id === 'string' && supported.includes(id)))]
    : [];
  return selected.length ? selected : ['kimi'];
}
import { RateLimits, UnifiedUsageEntry } from './providers/base/types';
import type { CodexReset } from './types';
import { makeT, Locale } from './i18n';

/** Trusted inline provider marks. Codicons glyph outlines: Microsoft, CC BY 4.0; see THIRD_PARTY_NOTICES.md. */
export function formatProviderLogo(icon: string): string {
  const paths: Record<string, string> = {
    '$(openai)': 'M256 186Q261 198 260 211.5Q259 225 252 236Q240 257 217 263.5Q194 270 172 260Q164 270 152 275.5Q140 281 127 281Q103 281 85.5 264.5Q68 248 66 224Q53 222 42 214.5Q31 207 25 195Q13 174 18.5 151Q24 128 44 114Q39 102 40.5 88.5Q42 75 48 64Q56 50 70.5 42Q85 34 101 34Q115 34 128 40Q137 30 148.5 24.5Q160 19 174 19Q198 19 215.5 35.5Q233 52 234 76Q247 78 258 86Q269 94 276 105Q288 126 282 149.5Q276 173 257 186ZM236 227Q244 212 240 195L192 223Q187 226 183 223L122 188V209L178 242Q193 250 210 245.5Q227 241 236 226ZM178 134 150 117 122 134V166L150 182L178 166ZM84 220Q84 238 96.5 250.5Q109 263 126 263Q143 263 156 251L108 223Q103 220 103 215V145L84 156V221ZM41 186Q49 200 66 205V150Q66 145 70 142L131 107L112 96L56 128Q41 137 36.5 154Q32 171 41 186ZM64 74Q56 88 60 105L108 77Q110 76 112.5 76Q115 76 117 77L178 112V91L122 58Q107 50 90 54.5Q73 59 64 74ZM216 80Q216 62 203.5 50Q191 38 174 38Q157 38 144 49L192 77Q197 80 197 85V155L216 144V80ZM259 114Q251 100 234 95V150Q234 155 230 158L169 193L187 204L244 172Q259 163 263.5 146Q268 129 259 114Z',
    '$(claude)': 'M133 32 137 48 144 86 147 107 149 114H148L108 60L89 40L85 38L77 42L78 50L124 110L134 122V124L64 78L52 77L46 82L47 90L50 93L71 107L122 136L123 139L122 140L82 141L31 144L25 145L19 153L20 157L25 160L92 156L119 153H123L124 155L121 157L67 193L45 209L41 214L39 225L47 233L59 231L121 184L122 185V186L90 243L83 254L81 261Q80 265 80 269L88 280L93 282L104 280L108 276L126 236L148 193L152 182H153L155 202L157 225L161 263L165 273L173 278L179 275L185 267L181 242L171 189H173L176 192L186 206L205 229L222 248L228 252H239L247 240L243 227L208 182L200 167V165H202L234 172L271 178L280 174L281 170L277 161L256 156L230 151L192 142L193 141L217 139H235L268 136L277 130L282 124L281 118L268 112L194 129H191V128L203 116L253 71L254 65L251 59L247 60L223 78L192 104H191V102L221 56L223 44L221 41L214 38L207 40L192 61L176 84L164 106L162 104L155 25L151 21L143 18L137 23Z',
    '\u2726': 'M150 280C150 208 208 150 280 150C208 150 150 92 150 20C150 92 92 150 20 150C92 150 150 208 150 280Z',
  };
  const path = paths[icon];
  if (path) return `<svg viewBox="0 0 300 300" focusable="false" aria-hidden="true"><path fill="currentColor" transform="translate(0 300) scale(1 -1)" d="${path}"/></svg>`;
  if (icon === '\uD83D\uDC0B') return '<span class="provider-whale-mark">' + icon + '</span>';
  return ['\uD83C\uDF18', '\u26A1', '\uD83C\uDF0B', '\uD83D\uDC0B', '\uD83D\uDCA0'].includes(icon) ? icon : '\u25C6';
}

export interface UtilizationResult {
  weeklyPct: number;
  windowPct: number;
  weeklyUtil: number;
  windowUtil: number;
  weeklyBar: string;
  windowBar: string;
  weeklyMiniBar: string;
  windowMiniBar: string;
}

export function computeUtilization(quota: QuotaData | null): UtilizationResult {
  if (!quota) {
    return { weeklyPct: 0, windowPct: 0, weeklyUtil: 0, windowUtil: 0, weeklyBar: '', windowBar: '', weeklyMiniBar: '', windowMiniBar: '' };
  }

  const weeklyUtil = quota.weeklyLimit > 0 ? (quota.weeklyUsed / quota.weeklyLimit) : 0;
  const windowUtil = quota.windowLimit > 0 ? (quota.windowUsed / quota.windowLimit) : 0;
  const weeklyPct = Math.min(100, Math.max(0, quota.weeklyUsedPct ?? weeklyUtil * 100));
  const windowPct = Math.min(100, Math.max(0, quota.windowUsedPct ?? windowUtil * 100));

  return {
    weeklyPct,
    windowPct,
    weeklyUtil,
    windowUtil,
    weeklyBar: buildBar(weeklyUtil, 10),
    windowBar: buildBar(windowUtil, 10),
    weeklyMiniBar: buildMiniBar(weeklyUtil, 5),
    windowMiniBar: buildMiniBar(windowUtil, 5),
  };
}

export function buildBar(util: number, width: number): string {
  const safe = Math.max(0, Math.min(1, isFinite(util) ? util : 0));
  const filled = Math.round(safe * width);
  return '\u25B0'.repeat(filled) + '\u25B1'.repeat(width - filled);
}

export function buildMiniBar(util: number, width = 5): string {
  return buildBar(util, width);
}

export function formatPercent(pct: number, decimals = 0): string {
  const safe = isFinite(pct) ? pct : 0;
  return safe.toFixed(decimals) + '%';
}

/** Format a percentage with fixed-width padding like C's %5.2f.
 *  Default width 5 (for 2 decimals: e.g. '12.34') plus '%' suffix.
 */
export function formatPercentPadded(pct: number, decimals = 2): string {
  if (!isFinite(pct)) pct = 0;
  const numStr = pct.toFixed(decimals).padStart(5, ' ');
  return numStr + '%';
}

export function fmtDuration(totalSeconds: number): string {
  if (totalSeconds <= 0) return ' 0s';
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  const padSpace = (n: number) => String(n).padStart(2, ' ');
  const padZero = (n: number) => String(n).padStart(2, '0');
  if (days > 0) return `${padSpace(days)}d${padZero(hours)}h`;
  if (hours > 0) return `${padSpace(hours)}h${padZero(mins)}m`;
  if (mins > 0) return `${padSpace(mins)}m${padZero(secs)}s`;
  return `${padSpace(secs)}s`;
}

export function fmtHours(h: number): string {
  return fmtDuration(Math.round(h * 3600));
}

export interface ResetTimeInfo {
  resetAt: number;
  isEstimated: boolean;
}

/** 解析/推算重置时间。若 resetAt 已过期，按固定周期推算下一个重置点。 */
export function resolveResetTime(
  resetAtMs: number | null | undefined,
  periodMs: number,
  now = Date.now(),
): ResetTimeInfo {
  if (!resetAtMs || resetAtMs <= 0) {
    return { resetAt: now + periodMs, isEstimated: true };
  }
  if (resetAtMs > now) {
    return { resetAt: resetAtMs, isEstimated: false };
  }
  // 已过期：推算下一个周期
  const periodsPassed = Math.floor((now - resetAtMs) / periodMs) + 1;
  const nextResetAt = resetAtMs + periodsPassed * periodMs;
  return { resetAt: nextResetAt, isEstimated: true };
}

/** 格式化为 "YYYY-MM-DD HH:mm:ss (XdXh)"，过期时自动推算下一个周期。
 *  示例："2026-05-17 02:25:00 ( 2d14h)"
 */
export function fmtResetTime(
  resetAtMs: number | null | undefined,
  periodMs: number,
  now = Date.now(),
): string {
  const info = resolveResetTime(resetAtMs, periodMs, now);
  const abs = fmtDateTime(info.resetAt);
  const remaining = fmtDuration(Math.max(0, Math.round((info.resetAt - now) / 1000)));
  return `${abs} (${remaining})`;
}

export interface TokenUsage {
  inputOther: number;
  output: number;
  inputCacheRead: number;
  inputCacheCreation: number;
}

export function calculateCost(usage: TokenUsage, pricing: TokenPricing): number {
  const cost = (
    (usage.inputOther / 1_000_000) * pricing.inputPerMillion +
    (usage.output / 1_000_000) * pricing.outputPerMillion +
    (usage.inputCacheRead / 1_000_000) * pricing.cacheReadPerMillion +
    (usage.inputCacheCreation / 1_000_000) * pricing.cacheCreatePerMillion
  );
  return isFinite(cost) && cost >= 0 ? cost : 0;
}

/** 解析用户自定义模型价格字符串 "input,output,cacheRead,cacheWrite"（USD/百万 token）。
 *  兼容中文逗号与空格；必须恰好 4 个有限非负数，否则返回 null。
 *  示例：parseCustomPricing('10,50,1,12.5')
 */
export function parseCustomPricing(value: string): TokenPricing | null {
  const parts = value.split(/[,，]/).map(s => s.trim());
  if (parts.length !== 4) { return null; }
  const nums = parts.map(s => (s === '' ? NaN : Number(s)));
  if (nums.some(n => !isFinite(n) || n < 0)) { return null; }
  return {
    inputPerMillion: nums[0],
    outputPerMillion: nums[1],
    cacheReadPerMillion: nums[2],
    cacheCreatePerMillion: nums[3],
  };
}

function unwrapDeepseekCcsModel(model: string): string {
  return model.replace(/^ccs-claude-deepseek--(?=deepseek[-_.])/, '');
}

// Use the announced inclusive promotional dates as UTC days for local estimates.
export function isGpt56SolPromotion(timestamp?: number): boolean {
  return timestamp !== undefined && timestamp >= Date.UTC(2026, 7, 21) && timestamp < Date.UTC(2026, 10, 22);
}

// Preserve unlabelled legacy records. A configured full model ID takes precedence over family names.
export function isCodexOfficialModel(model?: string, excluded?: ReadonlySet<string>): boolean {
  if (!model || !model.trim()) return true;
  const name = model.trim().toLowerCase();
  if (excluded?.has(name) || /^(?:kimi|moonshot|deepseek|glm|anthropic|openrouter)\//.test(name)) return false;
  const m = name.split('/').pop()!;
  return /^(?:gpt(?:$|[-\d])|codex(?:$|[-_])|o[134](?:$|[-_.]))/.test(m);
}

/** 将模型名映射为定价配置键（须与 package.json 中 pricing.*.models.<key> 完全一致，区分大小写）。
 *  示例：pricingModelKey('claude-opus-5-5') → 'claudeOpus5_5'；pricingModelKey('gpt-6-sol') → 'gpt6Sol'
 */
export function pricingModelKey(modelName: string, providerId?: string): string {
  const m = modelName.trim().toLowerCase().replace(/\[1m\]$/, '');
  if (providerId === 'deepseek') {
    const name = unwrapDeepseekCcsModel(m.split('/').pop()!);
    if (/^deepseek-(?:flash|v4-flash(?:-vision-exp)?|v4[._-]1[._-]flash)(?:-\d{4,8})?$/.test(name)) return 'deepseekFlash';
    if (/^deepseek-v4-pro(?:-\d{4,8})?$/.test(name)) return 'deepseekPro';
    return 'deepseekUnknown';
  }
  if (providerId === 'gemini' || /^gemini[\s._-]/.test(m.split('/').pop()!)) {
    const g = m.split('/').pop()!.replace(/[\s._]+/g, '-');
    if (/^gemini-4-neon\b/.test(g)) return 'gemini4Neon';
    if (/^gemini-4-carbon\b/.test(g)) return 'gemini4Carbon';
    if (/^gemini-4-hydrogen\b/.test(g)) return 'gemini4Hydrogen';
    if (/^gemini-(?:\d+-)?helium\b/.test(g)) return 'geminiHelium';
    if (/^gemini-3(?:-\d+)?-pro\b/.test(g)) return 'gemini3_1Pro';
    if (/^gemini-3(?:-\d+)?-flash\b/.test(g)) return 'gemini3Flash';
    if (/^gemini-2-5-pro\b/.test(g)) return 'gemini2_5Pro';
    if (/^gemini-2-5-flash-lite\b/.test(g)) return 'gemini2_5FlashLite';
    if (/^gemini-2-5-flash\b/.test(g)) return 'gemini2_5Flash';
    if (/^gemini-2-0-flash-lite\b/.test(g)) return 'gemini2_0FlashLite';
    if (/^gemini-2-0-flash\b/.test(g)) return 'gemini2_0Flash';
    if (providerId === 'gemini') return 'gemini2_5Pro';
  }
  // Compare the model segment only, ignoring gateway names and dated snapshots.
  const gpt = m.slice(Math.max(m.lastIndexOf('/'), m.lastIndexOf(':gpt')) + 1).replace(/[\s._-]+/g, '-')
    .replace(/^gpt(?=\d)/, 'gpt-').replace(/-\d{4}-?\d{2}-?\d{2}$/, '');
  if (/^gpt-6-3(?:$|-astra\b)/.test(gpt)) return 'gpt6_3Astra';
  if (/^gpt-6-2(?:$|-astra\b)/.test(gpt)) return 'gpt6_2Astra';
  if (/^gpt-6-2-sol\b/.test(gpt)) return 'gpt6_2Sol';
  if (/^gpt-6-1-terra\b/.test(gpt)) return 'gpt6_1Terra';
  if (/^gpt-6-1-sol\b/.test(gpt)) return 'gpt6_1Sol';
  if (/^gpt-5-6-terra\b/.test(gpt)) return 'gpt5_6Terra';
  if (/^gpt-5-6-luna\b/.test(gpt)) return 'gpt5_6Luna';
  if (/^gpt-5-6(?:$|-sol\b)/.test(gpt)) return 'gpt5_6Sol';
  if (/^gpt-6\b/.test(gpt)) {
    if (/-luna\b/.test(gpt)) return 'gpt6Luna';
    if (/-sol\b/.test(gpt)) return 'gpt6Sol';
    return 'gpt6Astra';
  }
  // GLM namespace/display-name aliases; version boundaries keep 5.30 distinct from 5.3.
  if (providerId === 'volcengine' && /deepseek[._-]v4[._-]1[._-]flash[._-]economy(?:$|[-_])/.test(m)) return 'deepseekV4_1FlashEconomy';
  if (providerId === 'volcengine' && /kimi[._-]k2[._-]8[._-]preview(?:$|[-_])/.test(m)) return 'k2_8Preview';
  if (/glm[\s._-]*5[\s._-]+4(?!\d)/.test(m)) return 'glm5_4';
  const glm53 = /glm[\s._-]*5[\s._-]+3(?!\d)(?:[\s._-]+(flashx|flash)(?=$|[^a-z0-9]))?/.exec(m);
  if (glm53) {
    if (glm53[1] === 'flashx') return 'glm5_3FlashX';
    if (glm53[1] === 'flash') return 'glm5_3Flash';
    return 'glm5_3';
  }
  if (/glm[\s._-]*5[\s._-]+2(?!\d)/.test(m)) return 'glm5_2';
  // Claude family
  if (/(?:fable|mythos)[\s._-]*5[\s._-]+2(?!\d)/.test(m)) { return 'claudeFable5_2'; }
  if (/(?:fable|mythos)[\s._-]*5[\s._-]+1(?!\d)/.test(m)) { return 'claudeFable5_1'; }
  if (m.includes('fable') || m.includes('mythos')) { return 'claudeFable'; }
  if (/opus[\s._-]*5[\s._-]+5(?!\d)/.test(m)) { return 'claudeOpus5_5'; }
  if (m.includes('opus')) { return 'claudeOpus'; }
  if (/sonnet[\s._-]*5[\s._-]+5(?!\d)/.test(m)) { return 'claudeSonnet5_5'; }
  if (/sonnet[\s._-]*5(?:$|[^\d\s._-]|[\s._-]+\d{8}(?:$|\D))/.test(m)) { return 'claudeSonnet5'; }
  if (m.includes('sonnet')) { return 'claudeSonnet'; }
  if (/haiku[\s._-]*5[\s._-]+5(?!\d)/.test(m)) { return 'claudeHaiku5_5'; }
  if (m.includes('haiku')) { return 'claudeHaiku'; }
  // Kimi family
  if (/k3[\s._-]+2[\s._-]+flash(?:$|[^a-z0-9])/.test(m)) return 'k3_2Flash';
  if (/k3[\s._-]+1[\s._-]+pro(?:$|[^a-z0-9])/.test(m)) {
    return m.includes('highspeed') ? 'k3_1ProHighspeed' : 'k3_1Pro';
  }
  if (/k2[\s._-]+7[\s._-]+code(?:$|[^a-z0-9])/.test(m)) {
    return m.includes('highspeed') ? 'k2_7CodeHighspeed' : 'k2_7Code';
  }
  if (m.includes('k3')) { return 'k3'; }
  if (m.includes('kimi')) { return 'k2_6'; }
  return m.replace(/[^a-z0-9]/g, '');
}

/** Format a token count with k/M suffix. */
export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(2) + 'M';
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'k';
  return String(n);
}

/** Format a cost with given currency symbol and 2 decimals. */
export function fmtCost(cost: number, currencySymbol = '$'): string {
  const safe = isFinite(cost) ? cost : 0;
  return currencySymbol + safe.toFixed(2);
}

// DESIGN: v2-local-estimation-design.md
// ---------------------------------------------------------------------------
// Phase 2: Calibration & Estimation
// ---------------------------------------------------------------------------

// DESIGN: v2-local-estimation-design.md
// ---------------------------------------------------------------------------
// Linear Incremental Estimator (unified cost-based model for 5h/7d)
// ---------------------------------------------------------------------------

export interface ILinearEstimator {
  /** Snapshot of last API official percentage */
  P: number;
  /** Snapshot of last local cost at the same API moment */
  C: number;
  /** Ratio coefficient k = P / C (updated only when P > 5% and C > 0) */
  k: number;

  /** Update state on API success */
  update(apiPct: number, localCost: number): void;
  /** Estimate current percentage from current local cost */
  estimate(currentCost: number): number | null;
}

export function createLinearEstimator(): ILinearEstimator {
  return {
    P: 0,
    C: 0,
    k: 0,

    update(apiPct: number, localCost: number): void {
      if (apiPct > 5 && localCost > 0) {
        this.k = apiPct / localCost;
      }
      this.P = apiPct;
      this.C = localCost;
    },

    estimate(currentCost: number): number | null {
      if (this.k <= 0 || !Number.isFinite(this.k) || !Number.isFinite(currentCost)) {
        return null;
      }
      const p = this.P + this.k * (currentCost - this.C);
      return Math.max(0, Math.min(100, p));
    },
  };
}

/** Safe estimate wrapper: tries estimateFn, falls back to fallbackFn. */
export function safeEstimate(
  estimateFn: () => number | null,
  fallbackFn: () => number,
): number {
  try {
    const result = estimateFn();
    return result !== null && isFinite(result) ? result : fallbackFn();
  } catch {
    return fallbackFn();
  }
}

// ---------------------------------------------------------------------------
// Unified percentage resolution (statusBar / tooltip / dashboard consistency)
// ---------------------------------------------------------------------------

/** Resolve weekly percentage from state with consistent priority:
 *  1. API quota data (authoritative source)
 *  2. Calibrated local estimate (only when it refines the same API value)
 *  3. Fallback to 0
 *
 *  We never let a stale or drifted local estimate override the API value.
 *  Calibration is only used to preserve decimal precision when the rounded
 *  estimate matches the integer API percentage.
 */
export function resolveWeeklyPct(state: AppState): number {
  const le = state.localEstimate;
  const q = state.quota;
  if (q) {
    // 若 weeklyResetAt 已过期（且不是未设置的 0），周期用量应已归零
    if (q.weeklyResetAt > 0 && q.weeklyResetAt <= Date.now()) return 0;
    if (le && le.calibratedAt !== null && Math.round(le.weeklyPct) === q.weeklyUsedPct) {
      return le.weeklyPct; // Preserve decimal precision from calibration
    }
    return q.weeklyUsedPct;
  }
  if (le && le.calibratedAt !== null) return le.weeklyPct;
  return 0;
}

/** Resolve window percentage from state with consistent priority.
 *  Same logic as resolveWeeklyPct: API quota is authoritative.
 */
export function resolveWindowPct(state: AppState): number {
  const le = state.localEstimate;
  const q = state.quota;
  if (q) {
    // 若 windowResetAt 已过期（且不是未设置的 0），窗口用量应已归零
    if (q.windowResetAt > 0 && q.windowResetAt <= Date.now()) return 0;
    if (le && le.calibratedAt !== null && Math.round(le.windowPct) === q.windowUsedPct) {
      return le.windowPct; // Preserve decimal precision from calibration
    }
    return q.windowUsedPct;
  }
  if (le && le.calibratedAt !== null) return le.windowPct;
  return 0;
}

/** Resolve Claude's optional Fable weekly percentage.
 *  Once its reset time arrives, keep the known limit visible but reset usage.
 */
export function resolveFableWeeklyPct(state: AppState, now = Date.now()): number | undefined {
  const quota = state.quota;
  if (quota?.fableWeeklyUsedPct == null) return undefined;
  if (quota.fableWeeklyResetAt != null
      && quota.fableWeeklyResetAt > 0
      && quota.fableWeeklyResetAt <= now) {
    return 0;
  }
  return quota.fableWeeklyUsedPct;
}

/** Resolve how the status bar should present the current auth state.
 *
 *  - 'normal'   — no auth error; render usage as usual.
 *  - 'degraded' — auth expired/failed but cached quota or local estimate is
 *                 available; render usage with a \uD83D\uDD10 indicator instead of a
 *                 blocking error (token recovers automatically once the user
 *                 runs Claude Code again).
 *  - 'blocked'  — auth expired/failed and no data at all; show the full
 *                 error state.
 *
 *  `authStatus === 'missing'` (never signed in) is NOT handled here; the
 *  presenter short-circuits it before calling this function.
 */
export function resolveAuthDisplayMode(state: AppState): 'normal' | 'degraded' | 'blocked' {
  const authError =
    state.authStatus === 'expired' ||
    (state.authStatus === 'failed' && !!state.error);
  if (!authError) return 'normal';
  const hasData = !!state.quota || !!state.localEstimate;
  return hasData ? 'degraded' : 'blocked';
}

export type IndicatorPart = 'stale' | 'source' | 'auth';

/** Build the emoji indicator suffix appended to status bar items.
 *  Order is fixed: stale (\uD83D\uDCA4) → source (\uD83C\uDF10 / \u26D3\uFE0F\u200D\uD83D\uDCA5) → auth (\uD83D\uDD10).
 *  `parts` selects which indicators a given status bar item displays.
 */
export function buildIndicatorSuffix(
  state: AppState,
  now: number,
  staleThresholdMs: number,
  parts: IndicatorPart[],
): string {
  let suffix = '';
  if (parts.includes('stale')) {
    const isStale = state.lastSuccessfulFetchAt !== null
      ? now - state.lastSuccessfulFetchAt > staleThresholdMs
      : !state.quota || state.dataSource === 'cache';
    if (isStale) { suffix += ' \uD83D\uDCA4'; }
  }
  if (parts.includes('source')) {
    if (state.dataSource === 'api') {
      suffix += ' \uD83C\uDF10';
    } else if (state.dataSource === 'local-only') {
      suffix += ' \u26D3\uFE0F\u200D\uD83D\uDCA5';
    }
  }
  if (parts.includes('auth') && resolveAuthDisplayMode(state) === 'degraded') {
    suffix += ' \uD83D\uDD10';
  }
  return suffix;
}

// ---------------------------------------------------------------------------
// Border Table Drawing (reusable, CJK-aware)
// ---------------------------------------------------------------------------

type Align = 'l' | 'm' | 'r';

function isCombiningMark(cp: number): boolean {
  return (
    (cp >= 0x0300 && cp <= 0x036F) ||
    (cp >= 0x1AB0 && cp <= 0x1AFF) ||
    (cp >= 0x1DC0 && cp <= 0x1DFF) ||
    (cp >= 0x20D0 && cp <= 0x20FF) ||
    (cp >= 0xFE20 && cp <= 0xFE2F)
  );
}

function isWideChar(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115F) ||
    (cp >= 0x2329 && cp <= 0x232A) ||
    (cp >= 0x2E80 && cp <= 0xA4CF) ||
    (cp >= 0xAC00 && cp <= 0xD7A3) ||
    (cp >= 0xF900 && cp <= 0xFAFF) ||
    (cp >= 0xFE10 && cp <= 0xFE19) ||
    (cp >= 0xFE30 && cp <= 0xFE6F) ||
    (cp >= 0xFF00 && cp <= 0xFF60) ||
    (cp >= 0xFFE0 && cp <= 0xFFE6) ||
    (cp >= 0x20000 && cp <= 0x3FFFD)
  );
}

/** Compute display width of a string (CJK = 2 cols). */
export function displayWidth(s: string): number {
  let w = 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0) ?? 0;
    if (isCombiningMark(cp)) continue;
    w += isWideChar(cp) ? 2 : 1;
  }
  return w;
}

/** Pad a cell to a given display width with specified alignment. */
export function padCell(s: string, width: number, align: Align): string {
  const n = displayWidth(s);
  const space = Math.max(0, width - n);
  if (align === 'l') return s + ' '.repeat(space);
  if (align === 'r') return ' '.repeat(space) + s;
  const left = Math.floor(space / 2);
  const right = space - left;
  return ' '.repeat(left) + s + ' '.repeat(right);
}

/** Draw an ASCII border table. Returns an array of lines (no outer newlines). */
export function drawBorderTable(
  header: string[],
  rows: string[][],
  align: Align[],
): string[] {
  const colCount = header.length;
  const widths = new Array<number>(colCount).fill(0);
  for (let i = 0; i < colCount; i++) {
    widths[i] = Math.max(widths[i], displayWidth(header[i] ?? ''));
  }
  for (const r of rows) {
    for (let i = 0; i < colCount; i++) {
      widths[i] = Math.max(widths[i], displayWidth(r[i] ?? ''));
    }
  }

  function border(lineChar: '-' | '='): string {
    return '+' + widths.map(w => lineChar.repeat(w + 2)).join('+') + '+';
  }
  function renderRow(cells: string[], a: Align[]): string {
    return '|' + cells.map((c, i) => ' ' + padCell(c ?? '', widths[i], a[i] ?? 'm') + ' ').join('|') + '|';
  }

  const out: string[] = [];
  out.push(border('-'));
  out.push(renderRow(header, header.map(() => 'm')));
  out.push(border('-'));
  for (const r of rows) {
    out.push(renderRow(r, align));
  }
  out.push(border('-'));
  return out;
}

// ============================================================================
// Phase 3: History Aggregation Helpers
// ============================================================================

export interface TimeBucket {
  key: string;
  startMs: number;
  endMs: number;
}

/** Build daily buckets for a date range [startMs, endMs]. */
export function buildDailyBuckets(startMs: number, endMs: number): TimeBucket[] {
  const buckets: TimeBucket[] = [];
  const d = new Date(startMs);
  d.setHours(0, 0, 0, 0);
  while (d.getTime() <= endMs) {
    const dayStart = d.getTime();
    const dayEnd = dayStart + 24 * 3600 * 1000 - 1;
    buckets.push({
      key: formatDateLocal(dayStart),
      startMs: dayStart,
      endMs: Math.min(dayEnd, endMs),
    });
    d.setDate(d.getDate() + 1);
  }
  return buckets;
}

/** Build hourly buckets for a single day (local time). */
export function buildHourlyBuckets(dayMs: number): TimeBucket[] {
  const buckets: TimeBucket[] = [];
  const d = new Date(dayMs);
  d.setHours(0, 0, 0, 0);
  for (let h = 0; h < 24; h++) {
    const hourStart = d.getTime() + h * 3600 * 1000;
    buckets.push({
      key: `${String(h).padStart(2, '0')}:00`,
      startMs: hourStart,
      endMs: hourStart + 3600 * 1000 - 1,
    });
  }
  return buckets;
}

/** Format a timestamp as YYYY-MM-DD in local time. */
export function formatDateLocal(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Format a timestamp as YYYY-MM in local time. */
export function formatMonthLocal(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

/** Format a timestamp as YYYY-MM-DD HH:mm:ss in local time (24-hour). */
export function fmtDateTime(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${min}:${ss}`;
}

/** Estimate total window budget from spent cost and official usage %, rounded to nearest integer. */
export function estimateWindowBudget(usedCost: number, usedPct: number, currencySymbol: string): string | null {
  if (!Number.isFinite(usedCost) || !Number.isFinite(usedPct) || usedCost <= 0 || usedPct < 2) return null;
  const total = Math.round(usedCost / (usedPct / 100));
  if (!Number.isFinite(total) || total <= 0) return null;
  return `${currencySymbol}${total}`;
}

/** Format a window cost label with optional estimated total, e.g. "($13.90 / $130)". */
export function formatWindowCostWithBudget(
  usedCost: number,
  usedPct: number | undefined,
  currencySymbol: string,
  enabled: boolean,
): string {
  const costText = fmtCurrency(usedCost, currencySymbol);
  if (!enabled || usedPct == null) return costText;
  const budget = estimateWindowBudget(usedCost, usedPct, currencySymbol);
  return budget ? `(${costText}/${budget})` : costText;
}

/** Format currency with given symbol and 2 decimals. */
export function fmtCurrency(n: number, currencySymbol = '$'): string {
  const safe = isFinite(n) ? n : 0;
  return currencySymbol + safe.toFixed(2);
}

/** Format large numbers with commas. */
export function fmtNumber(n: number): string {
  const safe = isFinite(n) ? Math.round(n) : 0;
  return safe.toLocaleString('en-US');
}

/** Format a timestamp for cost curve X-axis labels. */
export function fmtCostCurveTime(ms: number, window: '5h' | '7d'): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  if (window === '5h') {
    return `${hh}:${mm}:${ss}`;
  }
  const mo = d.getMonth() + 1;
  const day = d.getDate();
  return `${mo}.${day}-${hh}:${mm}`;
}

/** Heatmap color interpolation: blue (low) -> red (high). */
export function heatmapColor(t: number): string {
  t = Math.max(0, Math.min(1, t));
  const c0 = [13, 71, 161];
  const c1 = [191, 54, 12];
  const r = Math.round(c0[0] + (c1[0] - c0[0]) * t);
  const g = Math.round(c0[1] + (c1[1] - c0[1]) * t);
  const b = Math.round(c0[2] + (c1[2] - c0[2]) * t);
  return `rgb(${r},${g},${b})`;
}

// ---------------------------------------------------------------------------
// Memory Estimation
// ---------------------------------------------------------------------------

export interface MemoryBreakdownItem {
  name: string;
  bytes: number;
  description: string;
  detailEntries?: Array<{ label: string; value: string; bytes?: number }>;
}

export interface MemoryBreakdown {
  totalBytes: number;
  items: MemoryBreakdownItem[];
}

function estimateStringBytes(s: string | null | undefined): number {
  if (s == null) return 4;
  return 24 + s.length * 2;
}

function estimateEntryBytes(entry: UsageEntry): number {
  // V8 JSObject header + 6 number properties + 2 string properties
  return 64
    + 6 * 8
    + estimateStringBytes(entry.messageId)
    + estimateStringBytes(entry.model);
}

/** Estimate memory footprint of the given AppState. */
export function estimateStateMemory(state: AppState | null): MemoryBreakdown {
  if (!state) {
    return { totalBytes: 0, items: [] };
  }

  const items: MemoryBreakdownItem[] = [];

  // 1. usageEntries — biggest contributor
  const usageEntriesBytes = state.usageEntries.reduce(
    (sum, e) => sum + estimateEntryBytes(e),
    0,
  );
  if (usageEntriesBytes > 0) {
    items.push({
      name: 'Store.usageEntries',
      bytes: usageEntriesBytes,
      description: 'Retention-period usage entries for heatmap / detail',
    });
  }

  // 2. localEstimate
  const localEstimateBytes = state.localEstimate ? 1024 : 0;
  if (localEstimateBytes > 0 && state.localEstimate) {
    let fieldBytes = 0;
    const detailEntries: Array<{ label: string; value: string; bytes: number }> = [];
    for (const [k, v] of Object.entries(state.localEstimate)) {
      let b: number;
      if (v === null || v === undefined) { b = 0; }
      else if (typeof v === 'number') { b = 8; }
      else if (typeof v === 'boolean') { b = 4; }
      else if (typeof v === 'string') { b = v.length * 2 + 8; }
      else if (typeof v === 'object') { b = 256; }
      else { b = 8; }
      fieldBytes += b;
      detailEntries.push({ label: k, value: String(v ?? ''), bytes: b });
    }
    detailEntries.push({ label: 'object overhead', value: 'V8 header + hidden class', bytes: localEstimateBytes - fieldBytes });
    items.push({
      name: 'Store.localEstimate',
      bytes: localEstimateBytes,
      description: 'Local estimate state (P/C/k + aggregated costs/tokens)',
      detailEntries,
    });
  }

  // 3. quota
  const quotaBytes = state.quota ? 512 : 0;
  if (quotaBytes > 0 && state.quota) {
    let fieldBytes = 0;
    const detailEntries: Array<{ label: string; value: string; bytes: number }> = [];
    for (const [k, v] of Object.entries(state.quota)) {
      let b: number;
      if (v === null || v === undefined) { b = 0; }
      else if (typeof v === 'number') { b = 8; }
      else if (typeof v === 'boolean') { b = 4; }
      else if (typeof v === 'string') { b = v.length * 2 + 8; }
      else if (typeof v === 'object') { b = 256; }
      else { b = 8; }
      fieldBytes += b;
      detailEntries.push({ label: k, value: String(v ?? ''), bytes: b });
    }
    detailEntries.push({ label: 'object overhead', value: 'V8 header + hidden class', bytes: quotaBytes - fieldBytes });
    items.push({
      name: 'Store.quota',
      bytes: quotaBytes,
      description: 'API quota data (limits / used / reset times)',
      detailEntries,
    });
  }

  // 4. estHistory
  const estHistoryBytes = state.estHistory.length * (17 * 8);
  if (estHistoryBytes > 0) {
    items.push({
      name: 'Store.estHistory',
      bytes: estHistoryBytes,
      description: 'Estimator history (api + short tick) for accuracy evaluation',
    });
  }

  // 5. Store overhead (listeners, UI state, etc.)
  items.push({
    name: 'Store.storeOverhead',
    bytes: 2048,
    description: 'Store listeners, UI state, provider refs',
    detailEntries: [
      { label: 'activeProvider', value: state.activeProvider, bytes: 64 },
      { label: 'displayMode', value: state.ui.displayMode, bytes: 32 },
      { label: 'language', value: state.ui.language, bytes: 32 },
      { label: 'isPaused', value: String(state.ui.isPaused), bytes: 16 },
      { label: 'authStatus', value: state.authStatus, bytes: 32 },
      { label: 'dataSource', value: state.dataSource, bytes: 32 },
      { label: 'listeners (est.)', value: '2+', bytes: 512 },
      { label: 'reducer + dispatch', value: 'internal', bytes: 512 },
      { label: 'other internals', value: 'state refs, cache', bytes: 816 },
    ],
  });

  // Sort by bytes descending
  items.sort((a, b) => b.bytes - a.bytes);

  const totalBytes = items.reduce((sum, item) => sum + item.bytes, 0);

  return { totalBytes, items };
}

/** Format a byte count into human-readable string. */
export function formatMemorySize(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return (bytes / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(2) + ' MB';
  if (bytes >= 1024) return (bytes / 1024).toFixed(2) + ' KB';
  return bytes + ' B';
}

/** Clamp a local aggregation window start so missing/placeholder or >window resets never push start to >= now. */
export function resolveLocalWindowStart(resetAtMs: number | undefined, windowMs: number, nowMs = Date.now()): number {
  if (typeof resetAtMs !== 'number' || !Number.isFinite(resetAtMs) || resetAtMs <= 0) {
    return nowMs - windowMs;
  }
  const start = resetAtMs - windowMs;
  return start >= nowMs ? nowMs - windowMs : start;
}

/** True when Kimi has no weekly limit and reports monthly usage, so the 7D curve shows 1M instead. */
export function usesKimiMonthlyCurve(state: AppState): boolean {
  return state.activeProvider === 'kimi'
    && state.quota?.has7dLimit === false
    && (state.quota.monthlyUsedPct != null || state.quota.monthlyCodeUsedPct != null);
}

function subtractOneMonth(ms: number): number {
  const d = new Date(ms);
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  const maxDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, maxDay));
  return d.getTime();
}

/** Resolve the current Kimi monthly curve range [startMs, endMs], supporting 28/29/30/31-day cycles. */
export function resolveKimiMonthlyRange(state: AppState, now = Date.now()): { startMs: number; endMs: number } {
  for (const resetAt of [state.quota?.monthlyResetAt, state.quota?.monthlyCodeResetAt]) {
    if (typeof resetAt !== 'number' || !Number.isFinite(resetAt) || resetAt <= now) continue;
    const startMs = subtractOneMonth(Math.round(resetAt));
    if (startMs <= now) {
      return { startMs, endMs: Math.round(resetAt) };
    }
  }
  const d = new Date(now);
  const start = new Date(d.getFullYear(), d.getMonth(), 1, 0, 0, 0, 0).getTime();
  const end = new Date(d.getFullYear(), d.getMonth() + 1, 1, 0, 0, 0, 0).getTime();
  return { startMs: start, endMs: end };
}

/** Trim API history while prioritizing official API snapshots over high-frequency short ticks. */
export function trimApiHistory(entries: EstHistoryEntry[], maxEntries: number): EstHistoryEntry[] {
  const cap = Number.isFinite(maxEntries) ? Math.max(1, Math.floor(maxEntries)) : 10_000;
  const sorted = entries.slice().sort((a, b) => a.timestamp - b.timestamp);
  if (sorted.length <= cap) {
    // Still cap noisy short ticks when official entries exist, avoiding sudden cliffs at cap+1.
    const maxShort = Math.min(200, Math.floor(cap * 0.2));
    const apiCount = sorted.reduce((n, e) => n + (e.source === 'api' ? 1 : 0), 0);
    if (apiCount === 0 || sorted.length - apiCount <= maxShort) return sorted;
  }
  const apiEntries: EstHistoryEntry[] = [];
  const shortEntries: EstHistoryEntry[] = [];
  for (const e of sorted) {
    if (e.source === 'api') apiEntries.push(e);
    else shortEntries.push(e);
  }
  const maxShort = apiEntries.length === 0 ? cap : Math.min(200, Math.floor(cap * 0.2));
  const keptShort = shortEntries.length > maxShort ? shortEntries.slice(shortEntries.length - maxShort) : shortEntries;
  const maxApi = Math.max(0, cap - keptShort.length);
  const keptApi = apiEntries.length > maxApi ? apiEntries.slice(apiEntries.length - maxApi) : apiEntries;
  // Two-pointer merge avoids a second O(N log N) sort.
  const out: EstHistoryEntry[] = [];
  let i = 0, j = 0;
  while (i < keptApi.length && j < keptShort.length) {
    out.push(keptApi[i].timestamp <= keptShort[j].timestamp ? keptApi[i++] : keptShort[j++]);
  }
  while (i < keptApi.length) out.push(keptApi[i++]);
  while (j < keptShort.length) out.push(keptShort[j++]);
  return out;
}

/** Return true if any active quota window reset timestamp in a cached snapshot has already elapsed. */
export function hasExpiredQuotaReset(quota: QuotaData | null | undefined, now = Date.now()): boolean {
  if (!quota) return false;
  const resets = [
    quota.windowResetAt,
    quota.weeklyResetAt,
    quota.fableWeeklyResetAt,
    quota.thirdParty5hResetAt,
    quota.thirdPartyWeeklyResetAt,
  ];
  return resets.some(r => typeof r === 'number' && Number.isFinite(r) && r > 0 && r <= now);
}

/** Resolve third-party (Claude/GPT) quota percentage, resetting to 0 once its reset timestamp passes. */
export function resolveThirdPartyPct(usedPct: number | undefined, resetAtMs: number | undefined, nowMs = Date.now()): number | undefined {
  if (typeof usedPct !== 'number' || !Number.isFinite(usedPct)) return undefined;
  if (typeof resetAtMs === 'number' && Number.isFinite(resetAtMs) && resetAtMs > 0 && resetAtMs <= nowMs) {
    return 0;
  }
  return Math.max(0, Math.min(100, usedPct));
}

/** Format both quota windows in one provider status cell. */
export function formatProviderStatus(state: AppState, icon: string, name: string, mode: 'percent' | 'absolute', now = Date.now(), refreshIntervalSeconds = 300, locale?: Locale, currencySymbol?: string): string {
  if (!hasQuotaData(state)) {
    const t = makeT(locale ?? (state.ui.language === 'zh-CN' ? 'zh-CN' : 'en'));
    const currency = currencySymbol ?? (['kimi', 'glm', 'volcengine', 'deepseek'].includes(state.activeProvider) ? '¥' : '$');
    return `${icon} ${name}: ${t('usage.localSummary')} ${fmtTokens(state.localEstimate?.tokensToday ?? 0)} / ${fmtCost(state.localEstimate?.costToday ?? 0, currency)} $(warning)`;
  }
  const weekly = resolveWeeklyPct(state);
  const window = resolveWindowPct(state);
  const quota = state.quota;
  const weeklyText = mode === 'absolute' && quota && !quota.percentOnly ? `${quota.weeklyUsed}/${quota.weeklyLimit}` : formatPercent(weekly, 2);
  const windowText = mode === 'absolute' && quota && !quota.percentOnly ? `${quota.windowUsed}/${quota.windowLimit}` : formatPercent(window, 2);
  // A healthy scheduled poll must not become stale before the next poll is due.
  const staleThresholdMs = refreshIntervalSeconds * 1000 + 120_000;
  const indicators = buildIndicatorSuffix(state, now, staleThresholdMs, ['stale', 'source', 'auth']);
  if (quota?.balance) {
    const t = makeT(locale ?? (state.ui.language === 'zh-CN' ? 'zh-CN' : 'en'));
    const billing = quota.accountBilling ? formatDeepseekBilling(quota.accountBilling, locale ?? 'en') : undefined;
    const billingPct = billing?.usedPct !== undefined ? ` · ${billing.usedText}` : '';
    return `${icon} ${name}: ${t('deepseek.balanceIcon')}${fmtCurrency(quota.balance.total, quota.balance.currency === 'USD' ? '$' : '¥')}${quota.balance.isAvailable ? '' : ' $(warning)'}${billingPct}${indicators}`;
  }
  if (quota?.has5hLimit === false && quota.has7dLimit === false) {
    const fallbackPct = quota.monthlyUsedPct
      ?? quota.monthlyCodeUsedPct
      ?? resolveThirdPartyPct(quota.thirdPartyWeeklyUsedPct, quota.thirdPartyWeeklyResetAt, now)
      ?? resolveThirdPartyPct(quota.thirdParty5hUsedPct, quota.thirdParty5hResetAt, now)
      ?? 0;
    return `${icon} ${name}: ${formatPercent(fallbackPct, 2)}${indicators}`;
  }
  if (quota?.has7dLimit === false) {
    const monthlyFallback = state.activeProvider === 'kimi'
      ? (quota.monthlyUsedPct ?? quota.monthlyCodeUsedPct)
      : undefined;
    if (monthlyFallback !== undefined) {
      return `${icon} ${name}:${formatPercent(monthlyFallback, 2)} | 5️⃣ ${windowText}${indicators}`;
    }
    return `${icon} ${name}:5️⃣ ${windowText}${indicators}`;
  }
  const shortCell = quota?.has5hLimit === false ? '' : ` | 5️⃣ ${windowText}`;
  return `${icon} ${name}:${weeklyText}${shortCell}${indicators}`;
}

/** Local costs alone cannot establish quota percentages. */
export function hasQuotaData(state: AppState): boolean {
  return !!state.quota || !!state.localEstimate?.calibratedAt;
}

/** Preserve the configured quota colors, using remaining weekly quota as the input. */
export function remainingQuotaColor(remainingPct: number, colors: readonly string[]): string {
  const remaining = Number.isFinite(remainingPct) ? Math.max(0, Math.min(100, remainingPct)) : 100;
  const used = 100 - remaining;
  return colors[used < 20 ? 0 : used < 40 ? 1 : used < 60 ? 2 : used < 80 ? 3 : 4];
}

// A small quota correction alone is insufficient evidence of a reset.
export function isCodexWeeklyReset(before: number, after: number): boolean {
  return before > 0 && after >= 0 && (after === 0 || (before - after >= 2 && after <= before / 2));
}

/** Keep the official deadline independent from an observed early reset. */
export function codexWeeklyStart(state: AppState, quota: QuotaData, limits: RateLimits | null | undefined,
  now: number, official: boolean): number {
  const end = quota.weeklyResetAt;
  const sameWeek = (deadline: number) => Math.abs(deadline - end) <= 60_000;
  let start = Math.round(end - 7 * 86400000);
  const saved = state.windowAnchors;
  const providerId = state.activeProvider;
  if (saved?.providerId === providerId && saved.window7dStartMs <= now && sameWeek(saved.window7dResetAtMs)) {
    start = Math.max(start, saved.window7dStartMs);
  }

  // An API reset between the two log samples already accounts for this drop.
  const observed = limits?.weeklyResetObservedAtMs;
  if (limits && observed != null && observed > start && observed <= now
    && (limits.weeklyBeforeResetAtMs ?? start) >= start
    && sameWeek(codexRateLimitsToQuota(limits, now).weeklyResetAt)) {
    start = observed;
  }
  const old = state.quota;
  if (official && old && state.dataSource !== 'local-only' && old.weeklyResetAt > now
    && sameWeek(old.weeklyResetAt) && isCodexWeeklyReset(old.weeklyUsedPct, quota.weeklyUsedPct)
    && start <= (state.lastSuccessfulFetchAt ?? now)) {
    return now;
  }
  return start;
}

/** Collect deduplicated early weekly reset timestamps within (startMs, endMs) for stepped cost curves. */
export function collectWeeklyResetTimestamps(state: AppState, startMs: number, endMs: number): number[] {
  if (state.activeProvider !== 'codex' && state.activeProvider !== 'gemini') return [];
  const candidates: number[] = [];
  const anchors = state.windowAnchors;
  if (anchors?.providerId === state.activeProvider && anchors.window7dResetAtMs > 0) {
    const cycleStart = anchors.window7dResetAtMs - 7 * 86400_000;
    if (anchors.window7dStartMs > cycleStart + 60_000 && anchors.window7dStartMs > startMs && anchors.window7dStartMs < endMs) {
      candidates.push(Math.round(anchors.window7dStartMs));
    }
  }
  const apiPoints = (state.estHistory ?? [])
    .filter(e => e.source === 'api' && e.timestamp >= startMs && e.timestamp <= endMs
      && typeof e.apiWeeklyPct === 'number' && Number.isFinite(e.apiWeeklyPct))
    .sort((a, b) => a.timestamp - b.timestamp);
  for (let i = 1; i < apiPoints.length; i++) {
    const prev = apiPoints[i - 1];
    const curr = apiPoints[i];
    const next = apiPoints[i + 1];
    // Ignore transient single-sample dips that immediately rebound near the prior level.
    const rebounded = next && next.apiWeeklyPct! > curr.apiWeeklyPct! && next.apiWeeklyPct! >= prev.apiWeeklyPct! * 0.8;
    if (!rebounded && curr.timestamp > startMs && curr.timestamp < endMs
      && isCodexWeeklyReset(prev.apiWeeklyPct!, curr.apiWeeklyPct!)) {
      candidates.push(Math.round(curr.timestamp));
    }
  }
  candidates.sort((a, b) => a - b);
  const out: number[] = [];
  for (const ts of candidates) {
    if (out.length === 0 || ts - out[out.length - 1] > 60_000) out.push(ts);
  }
  return out;
}

/** Resolve Codex windows by duration; primary is weekly on current Pro plans. */
export function codexRateLimitsToQuota(limits: RateLimits, now: number): QuotaData {
  const windows = [limits.primary, limits.secondary];
  const short = windows.find(w => w?.window_minutes === 300)
    ?? (limits.primary?.window_minutes == null ? limits.primary : undefined);
  const weekly = windows.find(w => w?.window_minutes === 10080)
    ?? (limits.secondary?.window_minutes == null ? limits.secondary : undefined);
  const resetAt = (w: RateLimits['primary'], fallbackSeconds: number) => w?.resets_at
    ? w.resets_at * 1000 : now + (w?.resets_in_seconds ?? fallbackSeconds) * 1000;
  const weeklyPct = weekly?.used_percent ?? 0;
  const windowPct = short?.used_percent ?? 0;
  return {
    has7dLimit: !!weekly, weeklyLimit: weekly ? 100 : 0, weeklyUsed: weeklyPct, weeklyUsedPct: weeklyPct,
    weeklyResetAt: resetAt(weekly, 7 * 86400),
    has5hLimit: !!short, windowLimit: short ? 100 : 0,
    windowUsed: windowPct, windowUsedPct: windowPct,
    windowRemaining: short ? Math.max(0, 100 - windowPct) : 0,
    // Without a quota reset, the analysis window ends now (rolling five hours).
    windowResetAt: short ? resetAt(short, 5 * 3600) : now, parallelLimit: 0,
  };
}

/** Parse the read-only Codex usage response, preserving zero and rejecting missing data. */
export function parseCodexUsage(value: unknown, now: number): QuotaData | null {
  if (!value || typeof value !== 'object') return null;
  const limit = (value as Record<string, unknown>).rate_limit;
  if (!limit || typeof limit !== 'object') return null;
  const fields = limit as Record<string, unknown>;
  const window = (raw: unknown): RateLimits['primary'] => {
    if (!raw || typeof raw !== 'object') return undefined;
    const data = raw as Record<string, unknown>;
    const used = data.used_percent;
    if (typeof used !== 'number' || !Number.isFinite(used) || used < 0) return undefined;
    const seconds = data.limit_window_seconds;
    if (seconds != null && (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0)) return undefined;
    const resetAt = data.reset_at;
    const resetAfter = data.reset_after_seconds;
    return {
      used_percent: Math.min(100, used),
      window_minutes: typeof seconds === 'number' ? seconds / 60 : undefined,
      resets_at: typeof resetAt === 'number' && Number.isFinite(resetAt) && resetAt > 0 ? resetAt : undefined,
      resets_in_seconds: typeof resetAfter === 'number' && Number.isFinite(resetAfter) && resetAfter >= 0 ? resetAfter : undefined,
    };
  };
  const quota = codexRateLimitsToQuota({ primary: window(fields.primary_window), secondary: window(fields.secondary_window) }, now);
  return quota.weeklyLimit > 0 || quota.windowLimit > 0 ? quota : null;
}

/** Route explicit model names in Claude logs; opaque aliases retain legacy ownership. */
export type ClaudeLogProviderId = 'claude' | 'kimi' | 'glm' | 'volcengine' | 'deepseek' | 'autodl';

export const AUTODL_PROJECT = 'c--';
export const AUTODL_MODEL = 'DeepSeek-V4.1-Flash';
export const AUTODL_DASHBOARD_URL = 'https://www.autodl.art/large-model/dashboard';

export function normalizeAutoDLAuthorization(value: string): string {
  const authorization = value.trim().replace(/^Authorization:[ \t]*/i, '');
  return /[\r\n]/.test(authorization) ? '' : authorization;
}

export function formatAutoDLDateTime(timestamp: number): string {
  return new Date(timestamp + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
}

function autoDLAmount(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^-?\d+$/.test(value.trim()))) return null;
  const amount = Number(value);
  return Number.isSafeInteger(amount) ? amount : null;
}

export function parseAutoDLBalance(value: unknown): AutoDLBalanceResult {
  const balance = autoDLAmount((value as { available_balance?: unknown } | null)?.available_balance);
  return balance === null ? { status: 'error' } : { status: 'ready', balance: balance / 1000 };
}

export function parseAutoDLCostCurve(value: unknown, startMs: number, endMs: number, bucketSeconds: number,
  now = Date.now()): CostCurvePoint[] | null {
  const list = (value as { list?: unknown } | null)?.list;
  const rows = list === null ? [] : list;
  if (!Array.isArray(rows)) return null;
  const cutoff = Math.max(startMs, Math.min(endMs, now));
  const buckets = new Map<number, number>();
  for (const row of rows) {
    if (typeof row?.model_name !== 'string') return null;
    if (!isAutoDLFlash(row.model_name)) continue;
    const time = autoDLAmount(row.created_at);
    const timeMs = time === null ? NaN : time * 1000;
    const assets = autoDLAmount(row.assets);
    if (!Number.isSafeInteger(timeMs) || assets === null || assets < 0) return null;
    if (timeMs < startMs || timeMs >= endMs || timeMs > cutoff) continue;
    const sizeMs = bucketSeconds * 1000;
    const bucketEnd = Math.min(startMs + (Math.floor((timeMs - startMs) / sizeMs) + 1) * sizeMs, cutoff);
    buckets.set(bucketEnd, (buckets.get(bucketEnd) ?? 0) + assets);
  }
  const points: CostCurvePoint[] = [{ tMs: startMs, cumulativeRmb: 0 }];
  let total = 0;
  for (const [tMs, assets] of [...buckets].sort(([a], [b]) => a - b)) {
    total += assets;
    if (!Number.isSafeInteger(total)) return null;
    if (tMs === startMs) points[0].cumulativeRmb = total / 1e9;
    else points.push({ tMs, cumulativeRmb: total / 1e9 });
  }
  if (points[points.length - 1].tMs < cutoff) points.push({ tMs: cutoff, cumulativeRmb: total / 1e9 });
  if (cutoff < endMs) points.push({ tMs: endMs, cumulativeRmb: null });
  return points;
}

export function isAutoDLFlash(model: unknown): boolean {
  return typeof model === 'string'
    && /^(?:autodl\/)?deepseek-(?:flash|v4[._-]1[._-]flash(?:-\d{4,8})?)$/i.test(model.trim());
}

export function usesDailyCostWindows(providerId: string): boolean {
  return providerId === 'deepseek' || providerId === 'autodl';
}

export function formatAutoDLBilling(balance: AutoDLBalanceResult | undefined, spent: number | undefined, locale: Locale) {
  const t = makeT(locale);
  const available = balance?.status === 'ready' ? balance.balance : undefined;
  const total = available === undefined || spent === undefined ? undefined : spent + available;
  const ratio = spent !== undefined && total !== undefined && total > 0 ? spent / total * 100 : undefined;
  const usedPct = ratio !== undefined && Number.isFinite(ratio) ? ratio : undefined;
  const usedText = usedPct === undefined ? '—' : formatPercent(usedPct, 2);
  const money = (value: number | undefined) => value === undefined ? '—' : fmtCurrency(value, '¥');
  const spentText = money(spent);
  const totalText = money(total);
  const summary = `🌸 ${spentText} · 💰 ${money(available)} · 🏠 ${totalText}`;
  return { summary, spentText, totalText, usedPct, usedText, details: t('autodl.spendingHint') };
}

export function formatAutoDLStatus(icon: string, name: string, locale: Locale, website?: AutoDLWebsiteSnapshot): string {
  const t = makeT(locale);
  const balance = website?.balance;
  const amount = balance?.status === 'ready' ? fmtCurrency(balance.balance, '¥') : '—';
  const spent = website?.dayStartMs === deepseekCalendarWindows().dayStart ? website.recentSpend : undefined;
  const billing = formatAutoDLBilling(balance, spent, locale);
  const usage = billing.usedPct === undefined ? '' : ` · ${billing.usedText}`;
  return `${icon} ${name}: ${t('deepseek.balanceIcon')}${amount}${usage}`;
}

export function formatAutoDLTooltip(state: AppState, locale: Locale, currency: string, website?: AutoDLWebsiteSnapshot): string {
  const t = makeT(locale);
  const local = state.localEstimate;
  const period = website?.dayStartMs === deepseekCalendarWindows().dayStart ? website : undefined;
  const day = period?.day ? formatDeepseekWebsiteTotal(period.day, '¥') : undefined;
  const week = period?.week ? formatDeepseekWebsiteTotal(period.week, '¥') : undefined;
  const balance = website?.balance;
  const billing = formatAutoDLBilling(balance, period?.recentSpend, locale);
  const fill = Math.min(100, Math.max(0, billing.usedPct ?? 0));
  const bar = formatTooltipGraphic(billing.usedPct === undefined ? [] : [fill, 100 - fill], ['#f44336', '#00c853'], billing.details);
  const amount = (localCost: number, official: string | undefined) => `${fmtCurrency(localCost, currency)} / ${official ?? '—'}`;
  const connect = `[${t('autodl.connect')}](command:aiStatusHub.signIn?%5B%22autodl%22%5D)`;
  return [
    `**${t('provider.autodl')} · ${AUTODL_MODEL}**`,
    billing.summary,
    `🎯 ${t('autodl.spending30d')} ${bar} ${billing.usedText}`,
    local || day ? `1️⃣ ${amount(local?.cost5h ?? 0, day)}` : '',
    local || week ? `7️⃣ ${amount(local?.cost7d ?? 0, week)}` : '',
    balance?.status === 'auth' ? t('deepseek.curveAuth') : balance?.status === 'error' ? t('deepseek.curveError') : '',
    `${connect}  \n[${t('autodl.viewBilling')}](${AUTODL_DASHBOARD_URL})`,
  ].filter(Boolean).join('\n\n');
}

export function claudeLogProvider(model: unknown): ClaudeLogProviderId {
  if (typeof model !== 'string') return 'claude';
  const parts = model.trim().toLowerCase().split('/');
  if (parts.some(part => /^(volcengine|ark|volcengine-coding-plan|volcengine-agent-plan)$/.test(part))) return 'volcengine';
  const modelName = unwrapDeepseekCcsModel(parts[parts.length - 1]);
  if (/^deepseek[._-]v4[._-]1[._-]flash[._-]economy(?:$|[-_])/.test(modelName)) return 'volcengine';
  if (parts.includes('deepseek') || /^deepseek(?:[-_.]|$)/.test(modelName)) return 'deepseek';
  if (parts.some(part => /^(kimi|moonshot)(?:[-_.]|$)/.test(part) || part === 'moonshotai')) return 'kimi';
  if (/^k3[._-](?:1[._-]pro|2[._-]flash)(?:$|[-_.\[])/.test(parts[parts.length - 1])) return 'kimi';
  if (/^glm(?:[-_.]|$)/.test(parts[parts.length - 1])) return 'glm';
  return 'claude';
}

/** Overrides describe historical records; current credentials cannot identify old traffic. */
export function resolveClaudeLogProvider(model: unknown, sessionId: unknown,
  sessionProviders: Record<string, unknown>, modelProviders: Record<string, unknown>,
  context?: { timestamp: number; glmVolcengineCutover: number }): ClaudeLogProviderId {
  const valid = (id: unknown): id is ClaudeLogProviderId => typeof id === 'string'
    && ['claude', 'kimi', 'glm', 'volcengine', 'deepseek'].includes(id);
  const session = typeof sessionId === 'string' ? sessionProviders[sessionId] : undefined;
  if (valid(session)) return session;
  const name = typeof model === 'string' ? model.trim().toLowerCase() : '';
  if (name.includes('/')) return claudeLogProvider(name);
  const override = Object.entries(modelProviders).find(([key]) => key.trim().toLowerCase() === name)?.[1];
  if (valid(override)) return override;
  // Audited official replies retain dots; Ark replies used glm-5-3-flash.
  // A later switch back to the official channel must survive the old cutoff.
  if (/^glm-5\.3-flash(?:\[1m\])?$/.test(name)) return 'glm';
  if (/^glm[._-]5[._-]3(?:$|[._-])/.test(name) && context
    && Number.isFinite(context.timestamp) && Number.isFinite(context.glmVolcengineCutover)) {
    return context.timestamp >= context.glmVolcengineCutover ? 'volcengine' : 'glm';
  }
  // These bare aliases were audited in Claude logs against the user's channels.
  // Keep this rule here: native Kimi also normalizes its own model to kimi-k3.1-pro.
  if (/^kimi[._-](?:k2[._-]8[._-]preview|k3[._-]1[._-]pro)(?:-\d{6,8})?(?:\[1m\])?$/.test(name)) {
    return 'volcengine';
  }
  return claudeLogProvider(model);
}

/** Official peak hours use a fixed UTC+8 clock, independent of the host timezone. */
export function isVolcenginePeak(timestamp: number): boolean {
  const date = new Date(timestamp + 8 * 3600_000);
  const day = date.getUTCDay();
  const hour = date.getUTCHours();
  return day >= 1 && day <= 5 && ((hour >= 9 && hour < 12) || (hour >= 14 && hour < 18));
}

/** DeepSeek excludes Chinese holidays. Built-in 2026 calendar; extra dates support future years. */
export function isDeepseekPeak(timestamp: number, offPeakDates: readonly string[] = []): boolean {
  if (!isVolcenginePeak(timestamp)) return false;
  const date = new Date(timestamp + 8 * 3600_000).toISOString().slice(0, 10);
  const holidays = [['2026-01-01', '2026-01-03'], ['2026-02-15', '2026-02-23'],
    ['2026-04-04', '2026-04-06'], ['2026-05-01', '2026-05-05'], ['2026-06-19', '2026-06-21'],
    ['2026-09-25', '2026-09-27'], ['2026-10-01', '2026-10-07']];
  return !offPeakDates.includes(date) && !holidays.some(([start, end]) => date >= start && date <= end);
}

/** Build chart backgrounds by billing period for 1D and by calendar day for 7D. */
export function buildDeepseekPricingBands(
  window: '5h' | '7d', startMs: number, endMs: number, offPeakDates: readonly string[] = [],
) {
  const { dayStart, dayEnd } = deepseekCalendarWindows(startMs);
  const dayMs = dayEnd - dayStart;
  const weekly = window === '7d';
  if (startMs !== dayStart || endMs !== dayStart + (weekly ? 7 : 1) * dayMs) return [];
  const hourMs = 3600_000;
  const stepMs = weekly ? dayMs : hourMs;
  const bands: Array<{ startMs: number; endMs: number; peak: boolean }> = [];
  for (let start = startMs; start < endMs; start += stepMs) {
    const end = start + stepMs;
    let peak = false;
    for (let hourStart = start; hourStart < end && !peak; hourStart += hourMs) {
      peak = isDeepseekPeak(hourStart, offPeakDates);
    }
    const previous = bands[bands.length - 1];
    if (!weekly && previous?.peak === peak) previous.endMs = end;
    else bands.push({ startMs: start, endMs: end, peak });
  }
  return bands;
}

/** Read real account balances; no request allowance or rate window is inferred. */
export function parseDeepseekBalance(value: unknown, preferredCurrency = 'CNY'): QuotaData | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, any>;
  if (typeof raw.is_available !== 'boolean' || !Array.isArray(raw.balance_infos)) return null;
  const number = (v: unknown): number | null => {
    if (typeof v !== 'number' && (typeof v !== 'string' || !v.trim())) return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const rows = raw.balance_infos.flatMap((row: any) => {
    if (!['CNY', 'USD'].includes(row?.currency)) return [];
    const total = number(row.total_balance), granted = number(row.granted_balance), toppedUp = number(row.topped_up_balance);
    return total === null || granted === null || toppedUp === null ? []
      : [{ currency: row.currency as 'CNY' | 'USD', total, granted, toppedUp, isAvailable: raw.is_available as boolean }];
  });
  const balance = rows.find((row: any) => row.currency === preferredCurrency) ?? rows[0];
  if (!balance) return null;
  return { balance, percentOnly: true, has5hLimit: false, has7dLimit: false,
    weeklyLimit: 0, weeklyUsed: 0, weeklyUsedPct: 0, weeklyResetAt: 0,
    windowLimit: 0, windowUsed: 0, windowRemaining: 0, windowUsedPct: 0, windowResetAt: 0, parallelLimit: 0 };
}

export function formatAccountBalance(balance: NonNullable<QuotaData['balance']>, locale: Locale): string {
  const t = makeT(locale);
  const symbol = balance.currency === 'USD' ? '$' : '¥';
  return t('deepseek.balanceSummary', fmtCurrency(balance.total, symbol), fmtCurrency(balance.granted, symbol), fmtCurrency(balance.toppedUp, symbol));
}

/** Total physical tokens from mutually exclusive input, output and cache categories. */
export function totalUsageTokens(usage: TokenUsage): number {
  return usage.inputOther + usage.output + usage.inputCacheRead + usage.inputCacheCreation;
}

/** Cline prompts include caches. Split request metrics; never add cumulative session summaries. */
export function parseClineSessionUsage(value: unknown, fallbackSessionId: string): UnifiedUsageEntry[] {
  if (!value || typeof value !== 'object') return [];
  const session = value as Record<string, any>;
  if (!Array.isArray(session.messages)) return [];
  const sessionId = typeof session.sessionId === 'string' && session.sessionId ? session.sessionId : fallbackSessionId;
  const count = (n: unknown): number => typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : 0;
  const entries: UnifiedUsageEntry[] = [];
  for (const message of session.messages) {
    if (!message || message.role !== 'assistant' || message.partial || !message.metrics) continue;
    const model = message.modelInfo?.id ?? message.modelInfo?.modelId;
    if (typeof model !== 'string' || !['glm', 'kimi'].includes(claudeLogProvider(model))) continue;
    const timestamp = typeof message.ts === 'number' ? message.ts
      : typeof message.ts === 'string' ? Date.parse(message.ts) : NaN;
    if (!Number.isFinite(timestamp) || timestamp <= 0) continue;
    const metrics = message.metrics;
    const prompt = count(metrics.inputTokens ?? metrics.tokens?.prompt);
    const output = count(metrics.outputTokens ?? metrics.tokens?.completion);
    const inputCacheRead = Math.min(prompt, count(metrics.cacheReadTokens ?? metrics.tokens?.cached));
    const inputCacheCreation = Math.min(prompt - inputCacheRead, count(metrics.cacheWriteTokens));
    const inputOther = prompt - inputCacheRead - inputCacheCreation;
    if (prompt + output === 0) continue;
    const id = typeof message.id === 'string' && message.id ? message.id : String(timestamp);
    entries.push({ timestamp, model, inputOther, output, inputCacheRead, inputCacheCreation,
      cost: 0, messageId: `cline:${sessionId}:${id}` });
  }
  return entries;
}

/** GLM Coding Plan windows: unit=3/hour, unit=6/week. TIME_LIMIT is monthly MCP usage. */
export function parseGlmQuota(value: unknown): QuotaData | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, any>;
  if (raw.success === false || (raw.code != null && String(raw.code) !== '200')) return null;
  const limits = raw.data?.limits ?? raw.limits;
  if (!Array.isArray(limits)) return null;
  const number = (n: unknown): number | null => {
    if (typeof n !== 'number' && (typeof n !== 'string' || !n.trim())) return null;
    const parsed = Number(n);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  };
  const windows = limits.filter(limit => limit && ['TOKENS_LIMIT', 'CREDIT_LIMIT'].includes(limit.type));
  const parseWindow = (limit: any) => {
    if (!limit) return null;
    const total = number(limit.usage);
    const used = number(limit.currentValue);
    const explicitPct = number(limit.percentage);
    const pct = explicitPct ?? (total != null && total > 0 && used != null ? used / total * 100 : null);
    if (pct == null) return null;
    const reset = number(limit.nextResetTime);
    return { total: total ?? 100, used: used ?? pct, pct: Math.min(100, pct),
      remaining: number(limit.remaining) ?? Math.max(0, (total ?? 100) - (used ?? pct)),
      reset: reset == null || reset === 0 ? 0 : reset < 1e12 ? reset * 1000 : reset };
  };
  const short = parseWindow(windows.find(limit => (Number(limit.unit) === 3 && Number(limit.number) === 5)
    || (limit.type === 'TOKENS_LIMIT' && limit.unit == null && limit.number == null)));
  const weekly = parseWindow(windows.find(limit => Number(limit.unit) === 6 && Number(limit.number) === 1));
  if (!short && !weekly) return null;
  return {
    has5hLimit: !!short, has7dLimit: !!weekly,
    weeklyLimit: weekly?.total ?? 0, weeklyUsed: weekly?.used ?? 0, weeklyUsedPct: weekly?.pct ?? 0,
    weeklyResetAt: weekly?.reset ?? 0,
    windowLimit: short?.total ?? 0, windowUsed: short?.used ?? 0, windowUsedPct: short?.pct ?? 0,
    windowRemaining: short?.remaining ?? 0, windowResetAt: short?.reset ?? 0, parallelLimit: 0,
  };
}

/** Official Coding Plan quota snapshot: Level, Percent, ResetTimestamp (seconds). */
export function parseVolcengineCodingQuota(value: unknown): QuotaData | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, any>;
  if (raw.ResponseMetadata?.Error) return null;
  const rows = raw.Result?.QuotaUsage;
  if (!Array.isArray(rows)) return null;
  const number = (n: unknown): number | null => {
    if (typeof n !== 'number' && (typeof n !== 'string' || !n.trim())) return null;
    const parsed = Number(n);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  };
  const window = (level: string) => {
    const row = rows.find(item => item?.Level === level);
    const percent = number(row?.Percent);
    if (percent === null) return null;
    const reset = number(row?.ResetTimestamp);
    return { pct: Math.min(100, percent), reset: reset && reset > 0 ? reset * 1000 : 0 };
  };
  const short = window('session');
  const weekly = window('weekly');
  const monthly = window('monthly');
  if (!short && !weekly) return null;
  return {
    percentOnly: true, has5hLimit: !!short, has7dLimit: !!weekly,
    windowLimit: short ? 100 : 0, windowUsed: short?.pct ?? 0,
    windowRemaining: short ? 100 - short.pct : 0, windowUsedPct: short?.pct ?? 0,
    windowResetAt: short?.reset ?? 0, weeklyLimit: weekly ? 100 : 0,
    weeklyUsed: weekly?.pct ?? 0, weeklyUsedPct: weekly?.pct ?? 0,
    weeklyResetAt: weekly?.reset ?? 0, parallelLimit: 0,
    monthlyUsedPct: monthly?.pct, monthlyResetAt: monthly?.reset,
  };
}

/** Display only the provider-reported reset; subscription months are not fixed 30-day periods. */
export function fmtReportedResetTime(resetAt: number | undefined, now = Date.now()): string {
  if (!resetAt || !Number.isFinite(resetAt) || resetAt <= 0) return '—';
  return `${fmtDateTime(resetAt)} (${fmtDuration(Math.max(0, Math.round((resetAt - now) / 1000)))})`;
}

/** Website subscription pool ratios; Code is a share of the same pool, not another allowance. */
export function parseKimiMembershipUsage(value: unknown): Partial<QuotaData> | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, any>;
  const balance = raw.subscription_balance ?? raw.subscriptionBalance;
  const percentage = (v: unknown): number | undefined => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return undefined;
    return Math.min(100, v * 100);
  };
  const total = percentage(balance?.amount_used_ratio ?? balance?.amountUsedRatio);
  if (total === undefined) return null;
  const code = percentage(balance?.kimi_code_used_ratio ?? balance?.kimiCodeUsedRatio);
  const date = balance?.expire_time ?? balance?.expireTime;
  const expiry = typeof date === 'string' ? Date.parse(date) : NaN;
  const reset = Number.isFinite(expiry) && expiry > 0 ? expiry : 0;
  return { monthlyUsedPct: total, monthlyResetAt: reset, monthlyFromMembership: true,
    ...(code === undefined ? {} : { monthlyCodeUsedPct: code, monthlyCodeResetAt: reset, monthlyCodeIsShared: true }) };
}

/** Kimi Code's official usages fields: independent rate windows and monthly pools. */
export function parseKimiQuota(value: unknown): QuotaData | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, any>;
  const number = (v: unknown): number | null => {
    if (typeof v !== 'number' && (typeof v !== 'string' || !v.trim())) return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const reset = (v: unknown): number => {
    if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? (v < 1e12 ? v * 1000 : v) : 0;
    const date = typeof v === 'string' && v.trim() ? Date.parse(v) : NaN;
    return Number.isFinite(date) && date > 0 ? date : 0;
  };
  const ratio = (entry: any) => {
    const n = number(entry?.used_ratio);
    if (n === null) return null;
    const pct = Math.min(100, n * 100);
    return { limit: 100, used: pct, remaining: 100 - pct, pct, reset: reset(entry.reset_time), normalized: true };
  };
  const legacy = (entry: any) => {
    const limit = number(entry?.limit);
    if (!limit) return null;
    const remaining = number(entry?.remaining);
    const explicit = number(entry?.used_pct);
    const used = number(entry?.used) ?? (remaining !== null ? Math.max(0, limit - remaining)
      : explicit !== null ? limit * explicit / 100 : null);
    if (used === null) return null;
    return { limit, used, remaining: remaining ?? Math.max(0, limit - used),
      pct: Math.min(100, explicit ?? used / limit * 100), reset: reset(entry.resetTime), normalized: false };
  };
  const windows = Array.isArray(raw.limits) ? raw.limits : [];
  const shortRow = windows.find((row: any) => {
    const duration = number(row?.window?.duration);
    const unit = row?.window?.timeUnit;
    const factor = unit === 'TIME_UNIT_MINUTE' ? 60 : unit === 'TIME_UNIT_HOUR' ? 3600
      : unit === 'TIME_UNIT_SECOND' ? 1 : 0;
    return duration !== null && factor > 0 && duration * factor === 18000;
  }) ?? (windows.length === 1 && windows[0]?.window == null ? windows[0] : undefined);
  const usages = raw.usages;
  const short = legacy(shortRow?.detail) ?? ratio(usages?.limit_5h);
  const monthly = ratio(usages?.limit_month_total);
  const codeMonth = ratio(usages?.limit_month_code);
  // Monthly plans can retain an unlabelled usage count even without goods_version.
  const weeklyRatio = ratio(usages?.limit_7d);
  const monthlyPlan = Number(raw.goods_version) === 2 || monthly !== null || codeMonth !== null;
  const weekly = monthlyPlan && !weeklyRatio ? null : legacy(raw.usage) ?? weeklyRatio;
  if (!short && !weekly && !monthly && !codeMonth) return null;
  return {
    percentOnly: !!(short?.normalized || weekly?.normalized || (!short && !weekly)),
    has5hLimit: !!short, has7dLimit: !!weekly,
    windowLimit: short?.limit ?? 0, windowUsed: short?.used ?? 0,
    windowRemaining: short?.remaining ?? 0, windowUsedPct: short?.pct ?? 0,
    windowResetAt: short?.reset ?? 0, weeklyLimit: weekly?.limit ?? 0,
    weeklyUsed: weekly?.used ?? 0, weeklyUsedPct: weekly?.pct ?? 0,
    weeklyResetAt: weekly?.reset ?? 0, parallelLimit: number(raw.parallel?.limit) ?? 0,
    monthlyUsedPct: monthly?.pct, monthlyResetAt: monthly?.reset,
    monthlyCodeUsedPct: codeMonth?.pct, monthlyCodeResetAt: codeMonth?.reset,
  };
}

/** Split only a confirmed shared monthly pool; unrelated Code quotas cannot be subtracted. */
export function formatKimiMonthlyBreakdown(quota: QuotaData | null | undefined, locale: Locale) {
  const total = quota?.monthlyUsedPct;
  const code = quota?.monthlyCodeUsedPct;
  if (!quota?.monthlyCodeIsShared || typeof total !== 'number' || !Number.isFinite(total)
    || typeof code !== 'number' || !Number.isFinite(code) || total < 0 || total > 100 || code < 0 || code > total) return undefined;
  const kimi = total - code;
  const t = makeT(locale);
  return {
    kimiPct: Number(kimi.toFixed(6)), codePct: Number(code.toFixed(6)),
    kimiLegend: t('dashboard.kimiMonthLegend', t('dashboard.kimiMonthKimi'), formatPercent(kimi, 2)),
    codeLegend: t('dashboard.kimiMonthLegend', t('dashboard.kimiMonthCodeLegend'), formatPercent(code, 2)),
    kimiText: t('dashboard.kimiMonthSegment', t('dashboard.kimiMonthKimi'), formatPercent(kimi, 2), formatPercent(total > 0 ? kimi / total * 100 : 0, 2)),
    codeText: t('dashboard.kimiMonthSegment', t('dashboard.kimiMonthCodeLegend'), formatPercent(code, 2), formatPercent(total > 0 ? code / total * 100 : 0, 2)),
  };
}

function deepseekWebData(value: unknown): Record<string, any> | null {
  const raw = value as any;
  return raw?.code === 0 && raw?.data?.biz_code === 0 && raw.data.biz_data && typeof raw.data.biz_data === 'object'
    ? raw.data.biz_data : null;
}
function deepseekMoney(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
export function parseDeepseekWebSummary(value: unknown, currency: 'CNY' | 'USD'): DeepseekBilling | null {
  const data = deepseekWebData(value);
  if (!data || !Array.isArray(data.total_costs) || !Array.isArray(data.normal_wallets) || !Array.isArray(data.bonus_wallets)) return null;
  const costs = data.total_costs.filter((r: any) => r?.currency === currency);
  if (costs.length !== 1) return null;
  const spent = deepseekMoney(costs[0].amount);
  if (spent === null) return null;
  let available = 0;
  for (const wallet of [...data.normal_wallets, ...data.bonus_wallets]) {
    if (wallet?.currency !== currency) continue;
    const amount = deepseekMoney(wallet.balance);
    if (amount === null) return null;
    available += amount;
  }
  return Number.isFinite(available) ? { currency, spent, available } : null;
}
export function parseDeepseekRecharge(value: unknown, currency: 'CNY' | 'USD'): { recharged: number; refunded: number } | null {
  const rows = deepseekWebData(value)?.invoices?.payment_orders;
  if (!Array.isArray(rows)) return null;
  const seen = new Map<string, string>();
  let recharged = 0, refunded = 0;
  for (const row of rows) {
    if (row?.currency !== currency) continue;
    if (['CREATED', 'FAILED', 'PENDING'].includes(row.payment_order_status)) continue;
    if (!['SUCCESS', 'REFUNDED', 'CHARGEBACK'].includes(row.payment_order_status)) return null;
    const amount = deepseekMoney(row.amount);
    if (amount === null || typeof row.payment_order_id !== 'string' || !row.payment_order_id) return null;
    const signature = JSON.stringify([amount, row.payment_order_status]);
    if (seen.has(row.payment_order_id)) {
      if (seen.get(row.payment_order_id) !== signature) return null;
      continue;
    }
    seen.set(row.payment_order_id, signature);
    recharged += amount;
    if (row.payment_order_status !== 'SUCCESS') refunded += amount;
  }
  return Number.isFinite(recharged) && Number.isFinite(refunded) ? { recharged, refunded } : null;
}
export function formatDeepseekBilling(data: DeepseekBilling, locale: Locale) {
  const t = makeT(locale), symbol = data.currency === 'USD' ? '$' : '¥';
  const denominator = data.initialAmount ?? data.spent + data.available;
  const usedPct = Number.isFinite(denominator) && denominator > 0 ? data.spent / denominator * 100 : undefined;
  const money = (n: number | undefined) => n === undefined ? t('deepseek.webUnavailableShort') : fmtCurrency(n, symbol);
  const initial = Number.isInteger(denominator) ? symbol + denominator.toFixed(1) : money(denominator);
  const items = [
    { text: '\uD83C\uDF38 ' + money(data.spent), label: t('deepseek.spentLabel') },
    { text: '\uD83D\uDCB0 ' + money(data.available), label: t('deepseek.balanceLabel') },
    { text: '\uD83C\uDFE0 ' + initial, label: t('deepseek.totalLabel') },
  ];
  return { usedPct, usedText: usedPct === undefined ? '—' : formatPercent(usedPct, 2),
    items, summary: items.map(item => item.text).join(' · '),
    details: [t('deepseek.accountDetails', money(data.spent), money(data.available), money(denominator), money(data.baseCost ?? 0)),
      data.recharged !== undefined ? t('deepseek.webTotals', money(data.spent), money(data.available), money(data.recharged), money(data.refunded)) : ''].filter(Boolean).join('\n') };
}

/** Monetary calibration is applied once; balance polls never subtract the base cost again. */
export function calculateDeepseekInitialAmount(spent: number, available: number, baseCost: number): number | null {
  if (![spent, available, baseCost].every(n => typeof n === 'number' && Number.isFinite(n)) || spent < 0 || baseCost < 0) return null;
  const amount = Number((spent + available - baseCost).toFixed(10));
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}
export function buildDeepseekBalanceBilling(balance: NonNullable<QuotaData['balance']>, initialAmount: number, baseCost: number): DeepseekBilling {
  return { currency: balance.currency, spent: initialAmount - balance.total, available: balance.total, initialAmount, baseCost };
}


/** Keep paired calendars at native size until their minimum gap no longer fits. Self-contained for the WebView. */
export function calculateHeatmapLayout(width: number, columns: number) {
  const count = Number.isFinite(columns) && columns > 0 ? Math.ceil(columns) : 1;
  const nativeWidth = count * 12 + (count - 1) * 2;
  if (!Number.isFinite(width) || width <= 0) return { cellSize: 12, cellGap: 2, pairGap: 28, calendarWidth: nativeWidth };
  const pairGap = Math.max(4, width - nativeWidth * 2);
  const scale = Math.min(1, Math.max(0, (width - pairGap) / (nativeWidth * 2)));
  return { cellSize: 12 * scale, cellGap: 2 * scale, pairGap, calendarWidth: nativeWidth * scale };
}

/** Curve samples already contain cumulative cost; trailing future gaps are not zero usage. */
export function formatCostCurveTitle(label: string, points: Array<{ cumulativeRmb: number | null }>, symbol: string, compact = false, officialPct?: number): string {
  for (let i = points.length - 1; i >= 0; i--) {
    const cost = points[i].cumulativeRmb;
    if (typeof cost === 'number' && Number.isFinite(cost)) {
      const amount = symbol + cost.toFixed(2);
      if (compact) return (label ? label + ' ' : '') + amount;
      // Self-contained calculation so .toString() serialization remains safe under esbuild.
      const total = typeof officialPct === 'number' && Number.isFinite(officialPct) && officialPct >= 2 && cost > 0
        ? Math.round(cost / (officialPct / 100)) : 0;
      const body = Number.isFinite(total) && total > 0 ? amount + '/' + symbol + total : amount;
      return label + ' (' + body + ')';
    }
  }
  return label;
}

/** Official DeepSeek export days use UTC+8, independently of the editor timezone. */
export function deepseekCalendarWindows(now = Date.now()) {
  const dayMs = 24 * 3600 * 1000;
  const offset = 8 * 3600 * 1000;
  const dayStart = Math.floor((now + offset) / dayMs) * dayMs - offset;
  return { dayStart, dayEnd: dayStart + dayMs, weekStart: dayStart - 6 * dayMs, weekEnd: dayStart + dayMs };
}

export function formatDeepseekDay(timestamp: number): string {
  return new Date(timestamp + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

/** Date keys and month boundary shared by detailed usage and its drill-downs. */
export function deepseekCalendarDate(timestamp: number) {
  const dayKey = formatDeepseekDay(timestamp);
  const monthKey = dayKey.slice(0, 7) + '-01';
  return { dayKey, monthKey, hourKey: formatDeepseekCurveTime(timestamp, false).slice(0, 2) + ':00',
    monthStartMs: Date.parse(monthKey + 'T00:00:00+08:00') };
}

/** Standalone so the same formatter can be embedded in the WebView. */
export function formatDeepseekCurveTime(timestamp: number, weekly: boolean, dayEndMs?: number, compact = false): string {
  const d = new Date(timestamp + 8 * 3600 * 1000);
  if (!weekly && timestamp === dayEndMs && d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0) {
    return compact ? '24' : '24:00:00';
  }
  if (compact) return weekly ? `${d.getUTCMonth() + 1}.${d.getUTCDate()}` : String(d.getUTCHours());
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return weekly ? `${d.getUTCMonth() + 1}.${d.getUTCDate()}-${hh}:${mm}`
    : `${hh}:${mm}:${String(d.getUTCSeconds()).padStart(2, '0')}`;
}

/** Grid positions are relative to the selected window, independent of axis label skipping. */
export function buildCostCurveGridLines(
  startMs: number, endMs: number, windowKey: '5h' | '7d', deepseek = false,
): { timeMs: number; dashed: boolean }[] {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return [];
  const weekly = windowKey === '7d';
  const stepMs = (weekly ? 24 * 60 : deepseek ? 60 : 30) * 60000;
  const count = Math.min(1000, Math.floor((endMs - startMs) / stepMs) + 1);
  return Array.from({ length: count }, (_, index) => ({
    timeMs: startMs + index * stepMs,
    dashed: !weekly && index % 2 === 1,
  }));
}

/** Parse the platform cost buckets without pricing tokens or mixing billing currencies. */
export function parseDeepseekCostCurve(
  value: unknown, currency: 'CNY' | 'USD', startMs: number, endMs: number, now = Date.now(),
): { points: CostCurvePoint[]; bucketSeconds: number } | null {
  const raw = value as any;
  if (!raw || raw.code !== 0 || raw.data?.biz_code !== 0) return null;
  const data = raw.data.biz_data;
  if (!data || !Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs || !Number.isFinite(now)
    || data.start !== startMs / 1000 || data.end !== endMs / 1000
    || ![3600, 86400].includes(data.bucket) || !Array.isArray(data.data)) return null;
  const wallets = data.data.filter((item: any) => item?.currency === currency);
  if (!wallets.length) return null;
  const buckets = new Map<number, number>();
  for (const wallet of wallets) {
    if (!Array.isArray(wallet.series)) return null;
    for (const series of wallet.series) {
      if (!Array.isArray(series?.buckets)) return null;
      for (const bucket of series.buckets) {
        if (!bucket || typeof bucket.time !== 'number' || !Number.isFinite(bucket.time)
          || !['string', 'number'].includes(typeof bucket.cost) || String(bucket.cost).trim() === '') return null;
        const amount = Number(bucket.cost);
        if (!Number.isFinite(amount) || amount < 0) return null;
        const timeMs = bucket.time * 1000;
        if (timeMs < startMs || timeMs >= endMs || timeMs > now) continue;
        buckets.set(timeMs, (buckets.get(timeMs) ?? 0) + amount);
      }
    }
  }
  if (!buckets.size) return { points: [], bucketSeconds: data.bucket };
  const points: CostCurvePoint[] = [{ tMs: startMs, cumulativeRmb: 0 }];
  let total = 0;
  for (const [timeMs, amount] of [...buckets].sort((a, b) => a[0] - b[0])) {
    total += amount;
    if (!Number.isFinite(total)) return null;
    points.push({ tMs: Math.min(timeMs + data.bucket * 1000, endMs, now), cumulativeRmb: total });
  }
  const lastMs = points[points.length - 1].tMs;
  const cutoff = Math.min(now, endMs);
  if (lastMs < cutoff) points.push({ tMs: cutoff, cumulativeRmb: total });
  if (cutoff < endMs) points.push({ tMs: endMs, cumulativeRmb: null });
  return { points, bucketSeconds: data.bucket };
}

/** Website totals are cumulative; ignore trailing future gaps and unavailable responses. */
export function websiteCostTotal(result: { status: string; points?: CostCurvePoint[] }): number | undefined {
  if (result.status !== 'ready' || !result.points) return undefined;
  for (let index = result.points.length - 1; index >= 0; index--) {
    const value = result.points[index].cumulativeRmb;
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  }
  return undefined;
}

export function formatDeepseekWebsiteTotal(
  result: { status: string; points?: CostCurvePoint[] }, currencySymbol: string,
): string | undefined {
  const total = websiteCostTotal(result);
  return total === undefined ? undefined : fmtCurrency(total, currencySymbol);
}

function formatTooltipGraphic(values: number[], colors: string[], label: string): string {
  const total = values.reduce((sum, value) => sum + value, 0);
  let offset = 0;
  const segments = total > 0 ? values.map((value, index) => {
    const width = value / total * 120;
    const segment = `<rect x="${offset}" width="${width}" height="10" fill="${colors[index]}"/>`;
    offset += width;
    return segment;
  }).join('') : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="10"><rect width="120" height="10" fill="#555555"/>${segments}</svg>`;
  return `<img src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}" alt="${label}" width="120" height="10"/>`;
}

/** Compact in-memory account and local usage graphics for the status-bar hover. */
export function formatDeepseekTooltipSections(state: AppState, locale: Locale, currencySymbol: string, website?: DeepseekDailyCostSnapshot): string {
  const t = makeT(locale);
  const safe = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
  const money = (value: unknown, symbol = currencySymbol) => safe(value) === undefined ? '—' : fmtCurrency(value as number, symbol);
  const table = (header: string[], rows: string[][]) => '<pre style="margin:0;padding:4px 0;line-height:1.4;">'
    + drawBorderTable(header, rows, header.map((_, index) => index ? 'r' : 'l')).join('\n') + '</pre>';
  const parts = [`### 🐋 ${t('provider.deepseek')}`, ''];
  const q = state.quota;
  const billing = q?.accountBilling;
  if (billing) {
    const symbol = billing.currency === 'USD' ? '$' : '¥';
    const total = billing.initialAmount ?? billing.spent + billing.available;
    const pct = formatDeepseekBilling(billing, locale).usedPct;
    if (pct !== undefined && Number.isFinite(pct) && pct >= 0) {
      const clamped = Math.min(100, pct);
      const label = t('deepseek.tooltipUsed') + ' ' + formatPercent(pct, 2);
      parts.push('<table><tr><td><strong>' + t('deepseek.tooltipFunds') + '</strong></td><td>'
        + formatTooltipGraphic([clamped, 100 - clamped], ['#f44336', '#00c853'], label) + '</td><td>' + label + '</td></tr></table>', '');
    } else {
      parts.push(`**${t('deepseek.tooltipFunds')}**`, '');
    }
    parts.push(table([t('deepseek.spentLabel'), t('deepseek.balanceLabel'), t('deepseek.totalLabel')],
      [[money(billing.spent, symbol), money(billing.available, symbol), money(total, symbol)]]), '');
  } else if (q?.balance) {
    const symbol = q.balance.currency === 'USD' ? '$' : '¥';
    parts.push(`**${t('deepseek.tooltipFunds')}**`, '', table(
      [t('deepseek.balanceLabel'), t('deepseek.tooltipGranted'), t('deepseek.tooltipPaid')],
      [[money(q.balance.total, symbol), money(q.balance.granted, symbol), money(q.balance.toppedUp, symbol)]]), '');
  }
  if (!q?.balance || q.balance.isAvailable === false || state.error) parts.push(`⚠ ${t('deepseek.balanceUnavailableShort')}`, '');
  const matching = website && website.startMs === deepseekCalendarWindows().dayStart
    && website.currency === (currencySymbol === '$' ? 'USD' : 'CNY') ? website.result : undefined;
  const amount = matching ? formatDeepseekWebsiteTotal(matching, currencySymbol) : undefined;
  const websiteState = !matching ? t('deepseek.curveLoading') : t(matching.status === 'auth' ? 'deepseek.curveAuth'
    : matching.status === 'missing' ? 'deepseek.curveMissing' : matching.status === 'error' ? 'deepseek.curveError'
      : matching.status === 'empty' ? 'deepseek.curveEmpty' : 'deepseek.curveOfficial');
  const updated = matching?.fetchedAt !== undefined && Number.isFinite(matching.fetchedAt)
    ? formatDeepseekCurveTime(matching.fetchedAt, false) : '';
  parts.push('<table><tr><td><strong>' + t('deepseek.tooltipWebsiteToday') + '</strong></td><td style="color:#f44336;">'
    + (amount ?? '—') + '</td><td>' + (amount ? updated : websiteState) + '</td></tr></table>', '');
  const local = state.localEstimate;
  if (local) {
    const periods = [
      { label: t('deepseek.dayWindow'), input: local.tokensToday, output: local.tokensOutToday, read: local.tokensCacheReadToday,
        write: local.tokensCacheCreateToday, requests: local.requestsToday, cost: local.costToday },
      { label: t('deepseek.sevenDays'), input: local.tokensIn7d, output: local.tokensOut7d, read: local.tokensCacheRead7d,
        write: local.tokensCacheCreate7d, requests: local.requests7d, cost: local.cost7d },
    ];
    parts.push(`**${t('deepseek.tooltipLocal')}**`, '', table(
      ['', t('deepseek.tooltipTokens'), t('deepseek.tooltipRequests'), t('deepseek.tooltipEstimate')],
      periods.map(period => {
        const values = [period.input, period.output, period.read, period.write];
        const total = values.every(value => safe(value) !== undefined) ? values.reduce((sum, value) => sum + value, 0) : NaN;
        return [period.label, Number.isFinite(total) ? fmtTokens(total) : '—',
          safe(period.requests) === undefined ? '—' : fmtNumber(period.requests), money(period.cost)];
      })), '', '<p>' + t('deepseek.tooltipMix') + '</p>', '', '<table>');
    for (const period of periods) {
      const values = [period.input, period.output, period.read + period.write];
      const valid = values.every(value => safe(value) !== undefined) && Number.isFinite(values.reduce((sum, value) => sum + value, 0));
      parts.push(`<tr><td>${period.label}</td><td>${valid ? formatTooltipGraphic(values, ['#3794ff', '#00c853', '#e5b567'], period.label + ' ' + t('deepseek.tooltipMix')) : '—'}</td></tr>`);
    }
    parts.push('</table>', '', t('deepseek.tooltipScope'));
  }
  return parts.join('\n');
}

// React Router serializes both field names and values as table references.
function parseAihotReset(html: string, routeKey: string, expectedProduct: string): CodexReset | null {
  try {
    const payload = html.match(/window\.__reactRouterContext\.streamController\.enqueue\(("(?:[^"\\]|\\.)*")\)/)?.[1];
    if (!payload) return null;
    const table: unknown[] = JSON.parse(JSON.parse(payload));
    if (!Array.isArray(table)) return null;
    function field(obj: unknown, key: string): unknown {
      if (!obj || typeof obj !== 'object') return undefined;
      for (const [name, index] of Object.entries(obj)) {
        if (name.startsWith('_') && table[Number(name.slice(1))] === key && typeof index === 'number') return table[index];
      }
      return undefined;
    }
    const data = field(field(table[0], 'loaderData'), routeKey);
    const current = field(data, 'current');
    if (field(data, 'product') !== expectedProduct || field(current, 'type') !== 'direct_reset'
      || field(current, 'status') !== 'announced') return null;
    const range = field(current, 'estimate') ?? field(current, 'schedule');
    const start = field(range, 'from');
    const end = field(range, 'through');
    if (typeof start !== 'string' || typeof end !== 'string') return null;
    const from = Date.parse(start), through = Date.parse(end);
    return from <= through ? { from, through } : null;
  } catch {
    return null;
  }
}

export function parseCodexReset(html: string): CodexReset | null {
  return parseAihotReset(html, 'codex-reset', 'codex');
}

export function parseAntigravityReset(html: string): CodexReset | null {
  return parseAihotReset(html, 'antigravity-reset', 'antigravity');
}

export function formatCodexReset(event: CodexReset | null, locale: Locale, now: number): string {
  if (!event || event.through <= now) return '';
  const start = fmtDateTime(event.from).slice(5, 16);
  const end = fmtDateTime(event.through).slice(5, 16);
  const range = start === end ? start : start + '–' + (start.slice(0, 5) === end.slice(0, 5) ? end.slice(6) : end);
  return makeT(locale)('codex.earlyReset').replace('{time}', range);
}
