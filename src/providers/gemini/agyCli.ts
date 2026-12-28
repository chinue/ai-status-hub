// DESIGN: v2-provider-abstraction.md#gemini-agy-cli
// AGENTS: err->try-catch | no-shell-injection | i18n->makeT()
// Provider boundary: invokes official Antigravity CLI (`agy usage --json`) via execFile.

import { execFile } from 'child_process';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { UnifiedQuota } from '../base/types';
import { log } from '../../utils';

const execFileAsync = promisify(execFile);
const VERSION_TIMEOUT_MS = 5_000;
const USAGE_TIMEOUT_MS = 15_000;
const MAX_BUFFER_BYTES = 2 * 1024 * 1024;
const WEEKLY_THRESHOLD_MS = 36 * 3600 * 1000;
// Treat epoch/placeholder timestamps (e.g. 1970-01-01T00:00:00Z) as unset.
const MIN_VALID_RESET_MS = Date.UTC(2000, 0, 1);

export const AGY_CLI_TOKEN = '__agy_cli__';

export interface AgyUsageExecResult {
  ok: boolean;
  stdout?: string;
  authRequired?: boolean;
  notFound?: boolean;
  errorCode?: string;
}

export interface IAgyCliRunner {
  resolveExecutable(): Promise<string | undefined>;
  fetchUsage(): Promise<AgyUsageExecResult>;
  invalidate(): void;
}

interface ParsedAgyBucket {
  id: string;
  groupName: string;
  usedPct: number;
  resetAt: number;
  isGemini: boolean;
  isThirdParty: boolean;
  isWeekly: boolean;
  isFiveHour: boolean;
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value));
}

function finiteFraction(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && value.trim().length === 0) return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) return null;
  return parsed;
}

function parseAgyResetMs(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value > 1_000_000_000_000 ? Math.round(value) : Math.round(value * 1000);
    return ms >= MIN_VALID_RESET_MS ? ms : 0;
  }
  if (typeof value !== 'string' || !value.trim()) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed >= MIN_VALID_RESET_MS ? parsed : 0;
}

function pickMostConstrained(buckets: ParsedAgyBucket[]): ParsedAgyBucket {
  return buckets.slice().sort((a, b) => {
    if (b.usedPct !== a.usedPct) return b.usedPct - a.usedPct;
    if (a.resetAt > 0 && b.resetAt > 0 && a.resetAt !== b.resetAt) return a.resetAt - b.resetAt;
    return a.id.localeCompare(b.id);
  })[0];
}

function extractJsonObject(stdout: string): unknown {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function collectRawBuckets(payload: unknown): Array<{ bucket: Record<string, unknown>; groupName: string }> {
  if (!payload || typeof payload !== 'object') return [];
  const root = payload as Record<string, unknown>;
  const dataNode = (
    (root.command && typeof root.command === 'object' && (root.command as Record<string, unknown>).data)
    ?? root.data
    ?? root
  ) as Record<string, unknown>;

  const collected: Array<{ bucket: Record<string, unknown>; groupName: string }> = [];

  if (Array.isArray(dataNode?.groups)) {
    for (const group of dataNode.groups) {
      if (!group || typeof group !== 'object') continue;
      const g = group as Record<string, unknown>;
      const groupName = String(g.id ?? g.name ?? g.label ?? g.title ?? '').trim().toLowerCase();
      if (Array.isArray(g.buckets)) {
        for (const b of g.buckets) {
          if (b && typeof b === 'object') {
            collected.push({ bucket: b as Record<string, unknown>, groupName });
          }
        }
      }
    }
  }

  if (Array.isArray(dataNode?.buckets)) {
    for (const b of dataNode.buckets) {
      if (b && typeof b === 'object') {
        collected.push({ bucket: b as Record<string, unknown>, groupName: '' });
      }
    }
  }

  return collected;
}

/** Parse `agy usage --json` stdout into provider-neutral quota data (prioritizing Gemini buckets). */
export function parseAgyUsageOutput(stdout: string, nowMs = Date.now()): UnifiedQuota | null {
  const payload = extractJsonObject(stdout);
  if (!payload) return null;

  const rawItems = collectRawBuckets(payload);
  if (rawItems.length === 0) return null;

  const parsed: ParsedAgyBucket[] = [];
  for (const { bucket, groupName } of rawItems) {
    const remaining = finiteFraction(bucket.remaining_fraction ?? bucket.remainingFraction);
    if (remaining === null) continue;
    const id = String(bucket.id ?? bucket.model_id ?? bucket.modelId ?? bucket.name ?? bucket.label ?? '')
      .trim()
      .toLowerCase();
    const label = String(bucket.label ?? bucket.window ?? bucket.name ?? '').trim().toLowerCase();
    const combined = `${groupName} ${id} ${label}`;
    const resetAt = parseAgyResetMs(bucket.reset_time ?? bucket.resetTime);
    const usedPct = clampPercent((1 - remaining) * 100);
    const isThirdParty = /(?:^|[\s_./:-])(?:3p|claude|anthropic|gpt|openai)(?:$|[\s_./:-])/i.test(combined);
    const isGemini = !isThirdParty && /(?:^|[\s_./:-])gemini(?:$|[\s_./:-])/i.test(combined);
    const isWeekly = /(?:weekly|7d|week)/i.test(combined) || (resetAt > nowMs && resetAt - nowMs > WEEKLY_THRESHOLD_MS);
    const isFiveHour = /(?:5h|5hr|session)/i.test(combined);
    parsed.push({ id, groupName, usedPct, resetAt, isGemini, isThirdParty, isWeekly, isFiveHour });
  }

  if (parsed.length === 0) return null;

  const geminiOnly = parsed.filter(b => b.isGemini);
  const nonThirdParty = parsed.filter(b => !b.isThirdParty);
  const thirdPartyOnly = parsed.filter(b => b.isThirdParty);
  // Never let third-party (Claude/GPT) buckets masquerade as primary Gemini quota.
  const pool = geminiOnly.length > 0 ? geminiOnly : nonThirdParty;

  const weeklyBuckets = pool.filter(b => b.isWeekly);
  const shortBuckets = pool.filter(b => !b.isWeekly);

  const weekly = weeklyBuckets.length > 0 ? pickMostConstrained(weeklyBuckets) : null;
  const fiveHourBuckets = shortBuckets.filter(b => b.isFiveHour);
  const primary = fiveHourBuckets.length > 0
    ? pickMostConstrained(fiveHourBuckets)
    : shortBuckets.length > 0
      ? pickMostConstrained(shortBuckets)
      : null;

  // Also capture Antigravity's third-party (Claude/GPT) pool separately when present.
  const tpWeeklyBuckets = thirdPartyOnly.filter(b => b.isWeekly);
  const tpShortBuckets = thirdPartyOnly.filter(b => !b.isWeekly);
  const tpWeekly = tpWeeklyBuckets.length > 0 ? pickMostConstrained(tpWeeklyBuckets) : null;
  const tpFiveHourBuckets = tpShortBuckets.filter(b => b.isFiveHour);
  const tpPrimary = tpFiveHourBuckets.length > 0
    ? pickMostConstrained(tpFiveHourBuckets)
    : tpShortBuckets.length > 0
      ? pickMostConstrained(tpShortBuckets)
      : null;

  return {
    weeklyLimit: weekly ? 100 : 0,
    weeklyUsed: weekly ? weekly.usedPct : 0,
    weeklyUsedPct: weekly ? weekly.usedPct : 0,
    weeklyResetAt: weekly ? weekly.resetAt : 0,
    ...(tpPrimary ? {
      thirdParty5hUsedPct: tpPrimary.usedPct,
      ...(tpPrimary.resetAt > 0 ? { thirdParty5hResetAt: tpPrimary.resetAt } : {}),
    } : {}),
    ...(tpWeekly ? {
      thirdPartyWeeklyUsedPct: tpWeekly.usedPct,
      ...(tpWeekly.resetAt > 0 ? { thirdPartyWeeklyResetAt: tpWeekly.resetAt } : {}),
    } : {}),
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

function getCandidateExecutables(env: NodeJS.ProcessEnv): string[] {
  const candidates: string[] = [];
  if (process.platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim() || path.join(os.homedir(), 'AppData', 'Local');
    candidates.push(path.join(localAppData, 'agy', 'bin', 'agy.exe'));
    candidates.push('agy.exe');
    candidates.push('agy');
  } else {
    candidates.push(path.join(os.homedir(), '.local', 'bin', 'agy'));
    candidates.push('agy');
  }
  return [...new Set(candidates)];
}

export function isAgyAuthErrorText(text: string): boolean {
  return /not\s+logged\s+in|not\s+authenticated|sign\s+in|login\s+required|unauthorized|unauthenticated|agy\s+login/i.test(text);
}

export class AgyCliRunner implements IAgyCliRunner {
  private cachedExec: string | null | undefined = undefined;
  private negativeCacheUntil = 0;
  private resolveInFlight: Promise<string | undefined> | null = null;
  private usageInFlight: Promise<AgyUsageExecResult> | null = null;

  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  invalidate(): void {
    // Only clear negative cache; a verified executable path auto-invalidates on ENOENT.
    if (this.cachedExec === null) {
      this.cachedExec = undefined;
    }
    this.negativeCacheUntil = 0;
  }

  async resolveExecutable(): Promise<string | undefined> {
    if (this.cachedExec) {
      return this.cachedExec;
    }
    if (this.cachedExec === null && Date.now() < this.negativeCacheUntil) {
      return undefined;
    }
    if (this.resolveInFlight) {
      return this.resolveInFlight;
    }

    this.resolveInFlight = (async () => {
      for (const candidate of getCandidateExecutables(this.env)) {
        if (path.isAbsolute(candidate)) {
          try {
            await fs.access(candidate);
          } catch {
            continue;
          }
        }
        try {
          await execFileAsync(candidate, ['--version'], {
            timeout: VERSION_TIMEOUT_MS,
            maxBuffer: 256 * 1024,
            windowsHide: true,
            env: this.env,
          });
          this.cachedExec = candidate;
          return candidate;
        } catch {
          // try next candidate
        }
      }

      this.cachedExec = null;
      this.negativeCacheUntil = Date.now() + 60_000;
      return undefined;
    })().finally(() => {
      this.resolveInFlight = null;
    });

    return this.resolveInFlight;
  }

  async fetchUsage(): Promise<AgyUsageExecResult> {
    if (this.usageInFlight) {
      return this.usageInFlight;
    }

    this.usageInFlight = (async (): Promise<AgyUsageExecResult> => {
      const executable = await this.resolveExecutable();
      if (!executable) {
        return { ok: false, notFound: true };
      }

      try {
        const { stdout, stderr } = await execFileAsync(executable, ['usage', '--json'], {
          timeout: USAGE_TIMEOUT_MS,
          maxBuffer: MAX_BUFFER_BYTES,
          windowsHide: true,
          env: this.env,
        });
        if (stdout && stdout.trim()) {
          if (!parseAgyUsageOutput(stdout) && isAgyAuthErrorText(`${stdout} ${stderr ?? ''}`)) {
            log('Gemini agy CLI reported auth required on stdout');
            return { ok: false, authRequired: true };
          }
          return { ok: true, stdout };
        }
        if (stderr && isAgyAuthErrorText(stderr)) {
          return { ok: false, authRequired: true };
        }
        return { ok: false, errorCode: 'EMPTY_OUTPUT' };
      } catch (err) {
        const e = err as NodeJS.ErrnoException & { stdout?: string; stderr?: string };
        if (e.code === 'ENOENT') {
          this.cachedExec = null;
          this.negativeCacheUntil = Date.now() + 60_000;
          return { ok: false, notFound: true };
        }
        const combined = `${e.stderr ?? ''} ${e.stdout ?? ''}`;
        if (isAgyAuthErrorText(combined)) {
          log('Gemini agy CLI requires login');
          return { ok: false, authRequired: true };
        }
        const code = typeof e.code === 'string' || typeof e.code === 'number' ? String(e.code) : 'EXEC_FAILED';
        log(`Gemini agy CLI usage failed: ${code}`);
        return { ok: false, errorCode: code };
      }
    })().finally(() => {
      this.usageInFlight = null;
    });

    return this.usageInFlight;
  }
}
