// DESIGN: v2-provider-abstraction.md#provider-interfaces
// AGENTS: keep-minimal | no-logic

import { DeepseekBilling } from '../../types';

export interface Currency {
  code: string;      // 'USD' | 'CNY'
  symbol: string;    // '$' | '¥'
}

export interface TokenPricing {
  inputPerMillion: number;
  outputPerMillion: number;
  cacheReadPerMillion: number;
  cacheCreatePerMillion: number;
}

export interface TokenUsage {
  inputOther: number;
  output: number;
  inputCacheRead: number;
  inputCacheCreation: number;
}

export interface UnifiedQuota {
  accountBilling?: DeepseekBilling;
  accountBillingError?: string;
  monthlyFromMembership?: boolean;
  monthlyCodeIsShared?: boolean;
  balance?: { currency: 'CNY' | 'USD'; total: number; granted: number; toppedUp: number; isAvailable: boolean };
  weeklyLimit: number;
  weeklyUsed: number;
  weeklyUsedPct: number;
  weeklyResetAt: number;
  /** Coding Plan reports normalized percentages, not absolute request counts. */
  percentOnly?: boolean;
  monthlyUsedPct?: number;
  monthlyResetAt?: number;
  monthlyCodeUsedPct?: number;
  monthlyCodeResetAt?: number;
  /** Claude's optional, model-scoped Fable weekly quota. */
  fableWeeklyUsedPct?: number;
  fableWeeklyResetAt?: number;
  /** Antigravity third-party (Claude/GPT) optional 5h and weekly quotas. */
  thirdParty5hUsedPct?: number;
  thirdParty5hResetAt?: number;
  thirdPartyWeeklyUsedPct?: number;
  thirdPartyWeeklyResetAt?: number;
  /** False when the provider exposes only a weekly quota. Undefined preserves legacy behavior. */
  has5hLimit?: boolean;
  /** False when the provider does not report a weekly quota. */
  has7dLimit?: boolean;
  windowLimit: number;
  windowUsed: number;
  windowRemaining: number;
  windowUsedPct: number;
  windowResetAt: number;
  parallelLimit: number;
}

export interface UnifiedUsageEntry {
  timestamp: number; // ms
  inputOther: number;
  output: number;
  inputCacheRead: number;
  inputCacheCreation: number;
  cost: number;
  messageId: string | null;
  model?: string;
}

export interface IAuthProvider {
  /** Optional website session, kept separate from model API credentials. */
  resolveWebToken?(): Promise<string | undefined>;
  /** Resolve current available token (from file, SecretStorage, or env var) */
  resolveToken(): Promise<string | undefined>;
  /** Start login flow if applicable */
  startLoginFlow?(): Promise<boolean>;
  /** Delete provider-private credentials; false keeps the current UI state. */
  signOut?(): Promise<boolean>;
  /** Invalidate cached token (called on sign out) */
  invalidate(): void;
  /** Initialize SecretStorage reference (for providers that store credentials in VS Code secrets) */
  initSecrets?(secrets: import('vscode').SecretStorage): void;
  /** Optional: return detailed auth status when resolveToken() returns undefined */
  getAuthStatus?(): 'missing' | 'expired' | 'unknown';
  /** Identify how the resolved credential must be sent to provider APIs. */
  getCredentialType?(): CredentialType;
}

export type CredentialType = 'oauth' | 'api-key' | 'access-key' | 'unknown';

export interface FetchQuotaOptions {
  credentialType?: CredentialType;
}

export interface ApiResult {
  ok: boolean;
  data?: UnifiedQuota;
  error?: string;
  authFailed?: boolean;
  networkError?: boolean;
}

export interface IQuotaApiProvider {
  fetchQuota(token: string, options?: FetchQuotaOptions): Promise<ApiResult>;
  /** Clear successful response caches before an explicit user refresh. */
  invalidateCache?(): void;
}

export interface RateLimits {
  /** First observation after a Codex weekly reset within the same deadline. */
  weeklyResetObservedAtMs?: number;
  weeklyBeforeResetAtMs?: number;
  primary?: {
    used_percent: number;
    window_minutes?: number;
    resets_in_seconds?: number;
    /** Absolute Unix timestamp (seconds) when the limit resets. Present in local jsonl files. */
    resets_at?: number;
  };
  secondary?: {
    used_percent: number;
    window_minutes?: number;
    resets_in_seconds?: number;
    /** Absolute Unix timestamp (seconds) when the limit resets. Present in local jsonl files. */
    resets_at?: number;
  };
}

export interface ILocalUsageProvider {
  /** Scan local session files and return parsed entries */
  scanSessions(opts?: {
    window5hStartMs?: number;
    window7dStartMs?: number;
    dataRetentionDays?: number;
    force?: boolean;
  }): Promise<UnifiedUsageEntry[]>;
  /** Get latest rate limits from local session files (if available) */
  getRateLimits(): Promise<RateLimits | null>;
  /** Invalidate any cached scan state */
  invalidate(): void;
  /** Discover newly created sessions immediately while retaining parsed records. */
  refresh?(): void;
  /** Release discovery watchers when this provider stops running. */
  dispose?(): void;
}

export interface IPricingProvider {
  readonly currency: Currency;
  readonly defaultModelName: string;
  getPricing(modelName: string, timestamp?: number): TokenPricing;
  calculateCost(usage: TokenUsage, pricing: TokenPricing): number;
}

export interface IUIProvider {
  readonly mainIcon: string;           // '$(openai)' or '🌑'
  readonly statusBarName: string;      // 'AI Status Hub Weekly'
  readonly dashboardTitle: string;     // 'Codex Dashboard'
  readonly displayName: string;        // 'Codex'
  readonly officialUrl: string;
  readonly extensionDisplayName: string;
}

export interface IProvider {
  readonly id: string;
  readonly displayName: string;
  readonly currency: Currency;
  auth: IAuthProvider;
  api: IQuotaApiProvider;
  localUsage: ILocalUsageProvider;
  pricing: IPricingProvider;
  ui: IUIProvider;
}
