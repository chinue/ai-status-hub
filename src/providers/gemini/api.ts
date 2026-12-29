// DESIGN: v2-provider-abstraction.md#gemini-api
// AGENTS: err->try-catch | network-fallback | no-disk-IO | i18n->makeT()
// Provider boundary: Google Cloud Code Assist internal quota API (OAuth)

import { IQuotaApiProvider, ApiResult, FetchQuotaOptions, UnifiedQuota } from '../base/types';
import { hasExpiredQuotaReset } from '../../calc';
import { ConfigService } from '../../config';
import { makeT } from '../../i18n';
import { log } from '../../utils';
import { createGeminiFetcher, SimpleFetcher } from './http';
import { AGY_CLI_TOKEN, AgyCliRunner, IAgyCliRunner, isAgyAuthErrorText, parseAgyUsageOutput } from './agyCli';

const CODE_ASSIST_BASE_URL = 'https://cloudcode-pa.googleapis.com/v1internal';
const LOAD_CODE_ASSIST_URL = `${CODE_ASSIST_BASE_URL}:loadCodeAssist`;
const ONBOARD_USER_URL = `${CODE_ASSIST_BASE_URL}:onboardUser`;
const RETRIEVE_QUOTA_URL = `${CODE_ASSIST_BASE_URL}:retrieveUserQuota`;
const REQUEST_TIMEOUT_MS = 15_000;
const USAGE_CACHE_TTL_MS = 2 * 60 * 1000;
const WEEKLY_THRESHOLD_MS = 36 * 3600 * 1000;
const MIN_VALID_RESET_MS = Date.UTC(2000, 0, 1);
const GEMINI_USER_AGENT = `GeminiCLI/0.25.0 (${process.platform}; ${process.arch})`;

interface ParsedBucket {
  modelId: string;
  usedPct: number;
  resetAt: number;
  isWeekly: boolean;
  isFiveHour: boolean;
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value));
}

function finiteNumber(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && value.trim().length === 0) return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseResetMs(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value > 1_000_000_000_000 ? Math.round(value) : Math.round(value * 1000);
    return ms >= MIN_VALID_RESET_MS ? ms : 0;
  }
  if (typeof value !== 'string' || !value.trim()) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed >= MIN_VALID_RESET_MS ? parsed : 0;
}

function pickMostConstrained(buckets: ParsedBucket[]): ParsedBucket {
  return buckets.slice().sort((a, b) => {
    if (b.usedPct !== a.usedPct) return b.usedPct - a.usedPct;
    const aPro = a.modelId.includes('pro') ? 1 : 0;
    const bPro = b.modelId.includes('pro') ? 1 : 0;
    if (bPro !== aPro) return bPro - aPro;
    if (a.resetAt > 0 && b.resetAt > 0 && a.resetAt !== b.resetAt) return a.resetAt - b.resetAt;
    return a.modelId.localeCompare(b.modelId);
  })[0];
}

/** Parse Google Code Assist `retrieveUserQuota` response into provider-neutral quota data. */
export function parseGeminiQuotaResponse(payload: unknown, nowMs = Date.now()): UnifiedQuota | null {
  if (!payload || typeof payload !== 'object') return null;
  const rawBuckets = (payload as Record<string, unknown>).buckets;
  if (!Array.isArray(rawBuckets) || rawBuckets.length === 0) return null;

  const parsed: ParsedBucket[] = [];
  for (const item of rawBuckets) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const remaining = finiteNumber(record.remainingFraction);
    if (remaining === null || remaining < 0 || remaining > 1) continue;
    const modelId = typeof record.modelId === 'string' ? record.modelId.trim().toLowerCase() : '';
    const resetAt = parseResetMs(record.resetTime);
    const usedPct = clampPercent((1 - remaining) * 100);
    const isWeekly = /(?:weekly|7d|week)/i.test(modelId) || (resetAt > nowMs && resetAt - nowMs > WEEKLY_THRESHOLD_MS);
    const isFiveHour = /(?:5h|5hr|session)/i.test(modelId);
    parsed.push({ modelId, usedPct, resetAt, isWeekly, isFiveHour });
  }

  if (parsed.length === 0) return null;

  const weeklyBuckets = parsed.filter(b => b.isWeekly);
  const shortBuckets = parsed.filter(b => !b.isWeekly);

  const weekly = weeklyBuckets.length > 0 ? pickMostConstrained(weeklyBuckets) : null;
  const fiveHourCandidates = shortBuckets.filter(b => b.isFiveHour);
  const primary = fiveHourCandidates.length > 0
    ? pickMostConstrained(fiveHourCandidates)
    : shortBuckets.length > 0
      ? pickMostConstrained(shortBuckets)
      : null;

  return {
    weeklyLimit: weekly ? 100 : 0,
    weeklyUsed: weekly ? weekly.usedPct : 0,
    weeklyUsedPct: weekly ? weekly.usedPct : 0,
    weeklyResetAt: weekly ? weekly.resetAt : 0,
    has5hLimit: primary !== null,
    has7dLimit: weekly !== null,
    percentOnly: true,
    windowLimit: primary ? 100 : 0,
    windowUsed: primary ? primary.usedPct : 0,
    windowRemaining: primary ? Math.max(0, 100 - primary.usedPct) : 0,
    windowUsedPct: primary ? primary.usedPct : 0,
    windowResetAt: primary ? primary.resetAt : 0,
    parallelLimit: 0,
  };
}

function extractProjectId(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const record = payload as Record<string, unknown>;
  const direct = record.cloudaicompanionProject
    ?? (record.response && typeof record.response === 'object'
      ? (record.response as Record<string, unknown>).cloudaicompanionProject
      : undefined);
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  if (direct && typeof direct === 'object') {
    const id = (direct as Record<string, unknown>).id;
    if (typeof id === 'string' && id.trim()) return id.trim();
  }
  return undefined;
}

function extractDefaultTierId(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const tiers = (payload as Record<string, unknown>).allowedTiers;
  if (!Array.isArray(tiers)) return undefined;
  const defaultTier = tiers.find(t => t && typeof t === 'object' && (t as Record<string, unknown>).isDefault === true)
    ?? tiers.find(t => t && typeof t === 'object' && typeof (t as Record<string, unknown>).id === 'string');
  if (defaultTier && typeof defaultTier === 'object') {
    const id = (defaultTier as Record<string, unknown>).id;
    if (typeof id === 'string' && id.trim()) return id.trim();
  }
  return undefined;
}

function safeEnumToken(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return /^[A-Za-z0-9_.-]{1,64}$/.test(trimmed) ? trimmed : undefined;
}

/** Extract only non-sensitive Google RPC error status/reason tokens for diagnostics. */
export function extractGoogleErrorReason(rawBody: string): string | undefined {
  try {
    const parsed = JSON.parse(rawBody) as Record<string, unknown>;
    const errObj = parsed?.error && typeof parsed.error === 'object'
      ? (parsed.error as Record<string, unknown>)
      : null;
    if (!errObj) return undefined;
    const details = Array.isArray(errObj.details) ? errObj.details : [];
    for (const item of details) {
      if (!item || typeof item !== 'object') continue;
      const reason = safeEnumToken((item as Record<string, unknown>).reason);
      if (reason) return reason;
    }
    return safeEnumToken(errObj.status);
  } catch {
    return undefined;
  }
}

export class GeminiApiProvider implements IQuotaApiProvider {
  private usageCache: { token: string; quota: UnifiedQuota; expiresAt: number } | null = null;
  private projectCache: { token: string; projectId: string } | null = null;
  private readonly fetchImpl: SimpleFetcher;
  private readonly agyCli: IAgyCliRunner;

  constructor(
    fetchImpl?: SimpleFetcher,
    private readonly env: NodeJS.ProcessEnv = process.env,
    agyCli?: IAgyCliRunner,
    private readonly onAgyAuthChange?: (authenticated: boolean) => void,
  ) {
    this.fetchImpl = fetchImpl ?? createGeminiFetcher(this.env);
    this.agyCli = agyCli ?? new AgyCliRunner(this.env);
  }

  invalidateCache(): void {
    this.usageCache = null;
    this.projectCache = null;
    this.agyCli.invalidate();
  }

  async fetchQuota(token: string, options?: FetchQuotaOptions): Promise<ApiResult> {
    const t = makeT(ConfigService.getInstance().effectiveLanguage);

    if (options?.credentialType === 'api-key') {
      return { ok: false, error: t('gemini.oauthRequired'), networkError: false };
    }

    const now = Date.now();
    if (this.usageCache?.token === token && this.usageCache.expiresAt > now && !hasExpiredQuotaReset(this.usageCache.quota, now)) {
      return { ok: true, data: this.usageCache.quota };
    }

    if (token === AGY_CLI_TOKEN) {
      return this.fetchViaAgyCli(token);
    }

    try {
      let projectResult = await this.resolveProjectId(token, false);
      if (projectResult.authFailed) {
        return { ok: false, error: t('gemini.usageAuthFailed'), authFailed: true };
      }

      let response = await this.postJson(
        RETRIEVE_QUOTA_URL,
        token,
        projectResult.projectId ? { project: projectResult.projectId } : {},
      );

      // If GOOGLE_CLOUD_PROJECT env var caused a 403, retry once using loadCodeAssist's managed project.
      if (response.status === 403 && projectResult.fromEnv) {
        log('Gemini retrieveUserQuota 403 with env GOOGLE_CLOUD_PROJECT; retrying with loadCodeAssist project');
        projectResult = await this.resolveProjectId(token, true);
        if (projectResult.authFailed) {
          return { ok: false, error: t('gemini.usageAuthFailed'), authFailed: true };
        }
        response = await this.postJson(
          RETRIEVE_QUOTA_URL,
          token,
          projectResult.projectId ? { project: projectResult.projectId } : {},
        );
      }

      if (response.status === 401) {
        log('Gemini retrieveUserQuota rejected: HTTP 401');
        return { ok: false, error: t('gemini.usageAuthFailed'), authFailed: true };
      }
      if (response.status === 403) {
        const rawText = await response.text().catch(() => '');
        const reason = extractGoogleErrorReason(rawText);
        const isAuthScopeError = reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' || reason === 'UNAUTHENTICATED' || reason === 'INVALID_CREDENTIALS';
        log(`Gemini retrieveUserQuota rejected: HTTP 403 (hasProject=${Boolean(projectResult.projectId)}, reason=${reason ?? 'unknown'})`);
        return {
          ok: false,
          error: reason
            ? t('gemini.usageForbiddenReason', reason)
            : t('gemini.usageForbidden'),
          authFailed: isAuthScopeError,
          networkError: false,
        };
      }
      if (response.status !== 200) {
        log(`Gemini retrieveUserQuota failed: HTTP ${response.status} (hasProject=${Boolean(projectResult.projectId)})`);
        return {
          ok: false,
          error: t('gemini.usageHttpError', String(response.status)),
          networkError: response.status >= 500 || response.status === 429,
        };
      }

      let payload: unknown;
      try {
        payload = JSON.parse(await response.text());
      } catch {
        return { ok: false, error: t('gemini.usageMissing'), networkError: false };
      }

      const quota = parseGeminiQuotaResponse(payload, Date.now());
      if (!quota) {
        log('Gemini retrieveUserQuota returned no valid buckets');
        return { ok: false, error: t('gemini.usageMissing'), networkError: false };
      }

      this.usageCache = { token, quota, expiresAt: Date.now() + USAGE_CACHE_TTL_MS };
      log(`Gemini quota API success: window=${quota.windowUsedPct.toFixed(2)}%, weekly=${quota.weeklyUsedPct.toFixed(2)}%`);
      return { ok: true, data: quota };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code || (err as Error)?.name || 'NETWORK_ERROR';
      log(`Gemini quota API exception: ${code}`);
      return { ok: false, error: t('gemini.usageFailed'), networkError: true };
    }
  }

  private async fetchViaAgyCli(token: string): Promise<ApiResult> {
    const t = makeT(ConfigService.getInstance().effectiveLanguage);
    try {
      const result = await this.agyCli.fetchUsage();
      if (result.notFound) {
        return { ok: false, error: t('gemini.agyNotInstalled'), networkError: false };
      }
      if (result.authRequired) {
        this.onAgyAuthChange?.(false);
        return { ok: false, error: t('gemini.agyLoginRequired'), authFailed: true };
      }
      if (!result.ok || !result.stdout) {
        return { ok: false, error: t('gemini.agyUsageFailed'), networkError: true };
      }
      const quota = parseAgyUsageOutput(result.stdout, Date.now());
      if (!quota) {
        if (isAgyAuthErrorText(result.stdout)) {
          this.onAgyAuthChange?.(false);
          return { ok: false, error: t('gemini.agyLoginRequired'), authFailed: true };
        }
        log('Gemini agy usage returned no valid quota buckets');
        return { ok: false, error: t('gemini.usageMissing'), networkError: false };
      }
      this.onAgyAuthChange?.(true);
      this.usageCache = { token, quota, expiresAt: Date.now() + USAGE_CACHE_TTL_MS };
      log(`Gemini agy CLI quota success: 5h=${quota.has5hLimit ? quota.windowUsedPct.toFixed(2) + '%' : 'n/a'}, 7d=${quota.has7dLimit ? quota.weeklyUsedPct.toFixed(2) + '%' : 'n/a'}`);
      return { ok: true, data: quota };
    } catch {
      return { ok: false, error: t('gemini.agyUsageFailed'), networkError: true };
    }
  }

  private async resolveProjectId(
    token: string,
    ignoreEnv: boolean,
  ): Promise<{ projectId?: string; authFailed?: boolean; fromEnv?: boolean }> {
    if (!ignoreEnv) {
      const envProject = this.env.GOOGLE_CLOUD_PROJECT?.trim() || this.env.GOOGLE_CLOUD_PROJECT_ID?.trim();
      if (envProject) return { projectId: envProject, fromEnv: true };
    }
    if (this.projectCache?.token === token) return { projectId: this.projectCache.projectId };

    const metadata = {
      ideType: 'IDE_UNSPECIFIED',
      platform: 'PLATFORM_UNSPECIFIED',
      pluginType: 'GEMINI',
    };

    try {
      const response = await this.postJson(LOAD_CODE_ASSIST_URL, token, { metadata });
      if (response.status === 401) {
        log('Gemini loadCodeAssist rejected: HTTP 401');
        return { authFailed: true };
      }
      if (response.status !== 200) {
        const rawErr = await response.text().catch(() => '');
        const reason = extractGoogleErrorReason(rawErr);
        log(`Gemini loadCodeAssist returned HTTP ${response.status} (reason=${reason ?? 'unknown'})`);
        return {};
      }
      const parsed = JSON.parse(await response.text()) as Record<string, unknown>;
      let projectId = extractProjectId(parsed);
      const hasIneligible = Array.isArray(parsed?.ineligibleTiers) && parsed.ineligibleTiers.length > 0;
      const currentTier = parsed?.currentTier && typeof parsed.currentTier === 'object'
        ? safeEnumToken((parsed.currentTier as Record<string, unknown>).id)
        : undefined;
      log(`Gemini loadCodeAssist ok: hasProject=${Boolean(projectId)}, tier=${currentTier ?? 'none'}, ineligible=${hasIneligible}`);

      if (!projectId) {
        const tierId = extractDefaultTierId(parsed);
        if (tierId) {
          const onboardResp = await this.postJson(ONBOARD_USER_URL, token, { tierId, metadata });
          if (onboardResp.status === 200) {
            try {
              const onboarded = JSON.parse(await onboardResp.text());
              projectId = extractProjectId(onboarded);
              log(`Gemini onboardUser ok: hasProject=${Boolean(projectId)}`);
            } catch { /* ignore */ }
          } else {
            log(`Gemini onboardUser returned HTTP ${onboardResp.status}`);
          }
        }
      }

      if (projectId) {
        this.projectCache = { token, projectId };
      }
      return { projectId };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code || (err as Error)?.name || 'NETWORK_ERROR';
      log(`Gemini loadCodeAssist exception: ${code}`);
      return {};
    }
  }

  private async postJson(url: string, token: string, body: Record<string, unknown>) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      return await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'User-Agent': GEMINI_USER_AGENT,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeout);
    }
  }
}
