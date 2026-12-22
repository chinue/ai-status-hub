// DESIGN: v2-provider-abstraction.md#codex-local-parser
// AGENTS: err->try-catch | disk-OK
// 🔀 Provider boundary: scans ~/.codex/sessions/**/*.jsonl
// Reference: tokscale crates/tokscale-core/src/sessions/codex.rs

import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { LocalUsageService, LocalFileIndex } from '../../services/localUsageService';
import { ILocalUsageProvider, UnifiedUsageEntry, RateLimits } from '../base/types';
import { isCodexWeeklyReset } from '../../calc';
import { log } from '../../utils';

const SESSIONS_DIR = path.join(os.homedir(), '.codex', 'sessions');
const ARCHIVED_DIR = path.join(os.homedir(), '.codex', 'archived_sessions');

interface CodexTokenUsage {
  input_tokens?: number;
  output_tokens?: number;
  cached_input_tokens?: number;
  cache_read_input_tokens?: number;
  reasoning_output_tokens?: number;
}

interface CodexTotals {
  input: number;
  output: number;
  cached: number;
  reasoning: number;
}

function totalsFromUsage(usage: CodexTokenUsage): CodexTotals {
  return {
    input: Math.max(0, usage.input_tokens ?? 0),
    output: Math.max(0, usage.output_tokens ?? 0),
    cached: Math.max(0, usage.cached_input_tokens ?? 0, usage.cache_read_input_tokens ?? 0),
    reasoning: Math.max(0, usage.reasoning_output_tokens ?? 0),
  };
}

function deltaFromTotals(current: CodexTotals, previous: CodexTotals): CodexTotals | null {
  if (
    current.input < previous.input ||
    current.output < previous.output ||
    current.cached < previous.cached ||
    current.reasoning < previous.reasoning
  ) {
    return null;
  }
  return {
    input: current.input - previous.input,
    output: current.output - previous.output,
    cached: current.cached - previous.cached,
    reasoning: current.reasoning - previous.reasoning,
  };
}

function looksLikeStaleRegression(current: CodexTotals, previous: CodexTotals, last: CodexTotals): boolean {
  const prevTotal = previous.input + previous.output + previous.cached + previous.reasoning;
  const currTotal = current.input + current.output + current.cached + current.reasoning;
  const lastTotal = last.input + last.output + last.cached + last.reasoning;

  if (prevTotal <= 0 || currTotal <= 0 || lastTotal <= 0) {
    return false;
  }

  // Regresses by roughly one recent increment → stale snapshot
  return (
    currTotal * 100 >= prevTotal * 98 ||
    currTotal + lastTotal * 2 >= prevTotal
  );
}

function intoTokenUsage(totals: CodexTotals): { inputOther: number; output: number; cacheRead: number; cacheCreate: number; reasoning: number } {
  const clampedCached = Math.min(totals.cached, totals.input);
  return {
    inputOther: Math.max(0, totals.input - clampedCached),
    output: Math.max(0, totals.output),
    cacheRead: Math.max(0, clampedCached),
    cacheCreate: 0,
    reasoning: Math.max(0, totals.reasoning),
  };
}

interface WeeklySample {
  at: number;
  end: number;
  used: number;
}

interface FileState {
  weeklySamples?: WeeklySample[];
  mtimeMs: number;
  ctimeMs?: number;
  ino?: number;
  size: number;
  contentHash: string;
  entries: UnifiedUsageEntry[];
  lineCount: number;
  lastTotals: CodexTotals | undefined;
  lastUsageTotals?: CodexTotals;
  model?: string;
  endsWithNewline?: boolean;
  rateLimits?: RateLimits | null;
  rateLimitsTimestamp?: number;
  checkpoint?: string | null;
}

export class CodexLocalParser implements ILocalUsageProvider {
  private fileStates = new Map<string, FileState>();
  private currentModel: string | undefined;
  private latestRateLimits: RateLimits | null = null;
  private latestRateLimitsTimestamp = 0;
  private weeklySamples: WeeklySample[] = [];
  private readonly activeIndex: LocalFileIndex;
  private readonly archivedIndex: LocalFileIndex;

  constructor(private readonly sessionsDir = SESSIONS_DIR, private readonly archivedDir = ARCHIVED_DIR) {
    this.activeIndex = LocalUsageService.createFileIndex([sessionsDir], name => name.endsWith('.jsonl'), Infinity);
    this.archivedIndex = LocalUsageService.createFileIndex([archivedDir], name => name.endsWith('.jsonl'), Infinity);
  }

  async scanSessions(opts?: { force?: boolean }): Promise<UnifiedUsageEntry[]> {
    if (opts?.force) this.invalidate();
    const allEntries: UnifiedUsageEntry[] = [];
    const files = await this.enumerateJsonlFiles();

    // Remove stale fileStates for deleted files
    const currentFiles = new Set(files);
    for (const [fp] of this.fileStates) {
      if (!currentFiles.has(fp)) {
        this.fileStates.delete(fp);
      }
    }

    for (const filePath of files) {
      const fileState = await this.updateFileState(filePath);
      for (const entry of fileState.entries) allEntries.push(entry);
    }

    return allEntries;
  }

  invalidate(): void {
    this.refresh();
    this.fileStates.clear();
    this.currentModel = undefined;
    this.latestRateLimits = null;
    this.latestRateLimitsTimestamp = 0;
  }

  refresh(): void {
    this.activeIndex.invalidate();
    this.archivedIndex.invalidate();
  }

  dispose(): void {
    this.activeIndex.dispose();
    this.archivedIndex.dispose();
  }

  async getRateLimits(): Promise<RateLimits | null> {
    // Only scan active sessions (not archived) to avoid stale rate_limits from
    // old archived files overwriting the latest value.
    // Select from per-file cached limits so unchanged files never need a second parse.
    const files = await this.scanDir(this.sessionsDir);
    const samples: WeeklySample[] = [];
    const now = Date.now();
    let latest: RateLimits | null = null, timestamp = 0;
    for (const filePath of files) {
      const state = await this.updateFileState(filePath);
      for (const sample of state.weeklySamples ?? []) {
        if (sample.end > now && sample.at <= now) samples.push(sample);
      }
      const ts = state.rateLimitsTimestamp ?? 0;
      if (state.rateLimits && (ts > timestamp || (ts === timestamp && this.isRateLimitsNewer(state.rateLimits, latest)))) {
        latest = state.rateLimits;
        timestamp = ts;
      }
    }
    const end = latest && this.weeklyWindow(latest)?.resets_at;
    if (!end) return latest;
    let previous: WeeklySample | undefined;
    let observed: number | undefined;
    let before: number | undefined;
    for (const sample of samples.sort((a, b) => a.at - b.at)) {
      if (sample.end !== end * 1000) continue;
      if (previous && sample.at > previous.at && isCodexWeeklyReset(previous.used, sample.used)) {
        before = previous.at;
        observed = sample.at;
      }
      previous = sample;
    }
    return observed === undefined ? latest : { ...latest, weeklyResetObservedAtMs: observed, weeklyBeforeResetAtMs: before };
  }

  private weeklyWindow(limits: RateLimits) {
    return [limits.primary, limits.secondary].find(w => w?.window_minutes === 10080)
      ?? (limits.secondary?.window_minutes == null ? limits.secondary : undefined);
  }

  private async enumerateJsonlFiles(): Promise<string[]> {
    const results: string[] = [];
    for (const dir of [this.sessionsDir, this.archivedDir]) {
      try {
        const files = await this.scanDir(dir);
        results.push(...files);
      } catch {
        // ignore unreadable dirs
      }
    }
    return results;
  }

  private async scanDir(dir: string): Promise<string[]> {
    return (dir === this.sessionsDir ? this.activeIndex : this.archivedIndex).scan();
  }

  private async updateFileState(filePath: string): Promise<FileState> {
    const existing = this.fileStates.get(filePath);

    let stat: { mtimeMs: number; ctimeMs: number; size: number; ino: number };
    try {
      const s = await fs.stat(filePath);
      stat = { mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs, size: s.size, ino: s.ino };
    } catch (err) {
      if (!['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '') && existing) return existing;
      this.fileStates.delete(filePath);
      return { mtimeMs: 0, size: 0, contentHash: '', entries: [], lineCount: 0, lastTotals: undefined };
    }

    if (existing && existing.mtimeMs === stat.mtimeMs && existing.ctimeMs === stat.ctimeMs
      && existing.ino === stat.ino && existing.size === stat.size) {
      return existing;
    }
    // A partial last line must be retried from the beginning, not counted twice.
    const append = existing && existing.ino === stat.ino && existing.size < stat.size && existing.endsWithNewline
      && !!existing.checkpoint && existing.checkpoint === await LocalUsageService.jsonlCheckpoint(filePath, existing.size);
    const parsed = await this.parseFile(filePath, stat.mtimeMs, append ? existing : undefined, stat.size);
    if (!parsed) return existing ?? { mtimeMs: stat.mtimeMs, size: stat.size, contentHash: '', entries: [], lineCount: 0, lastTotals: undefined };
    const fileState: FileState = { ...stat, contentHash: parsed.fingerprint,
      entries: append ? existing.entries.concat(parsed.entries) : parsed.entries,
      lineCount: (append ? existing.lineCount : 0) + parsed.lineCount, lastTotals: parsed.lastTotals,
      lastUsageTotals: parsed.lastUsageTotals, model: this.currentModel, endsWithNewline: parsed.endsWithNewline,
      weeklySamples: this.weeklySamples,
      rateLimits: this.latestRateLimits, rateLimitsTimestamp: this.latestRateLimitsTimestamp,
      checkpoint: await LocalUsageService.jsonlCheckpoint(filePath, stat.size) };
    this.fileStates.set(filePath, fileState);
    return fileState;
  }

  private async parseFile(filePath: string, fileMtimeMs: number, previous?: FileState, size?: number) {
    const entries: UnifiedUsageEntry[] = [];
    let previousTotals = previous?.lastTotals, lastTotals = previous?.lastUsageTotals;
    this.currentModel = previous?.model;
    this.weeklySamples = previous?.weeklySamples?.slice() ?? [];
    this.latestRateLimits = previous?.rateLimits ?? null;
    this.latestRateLimitsTimestamp = previous?.rateLimitsTimestamp ?? 0;
    const result = await LocalUsageService.readJsonl(filePath, line => {
      if (!line.trim()) return;
      const parsed = this.parseLine(line, fileMtimeMs, previousTotals, lastTotals);
      if (!parsed) return;
      entries.push(parsed.entry);
      previousTotals = parsed.nextTotals;
      lastTotals = parsed.lastTotals;
    }, undefined, { start: previous?.size ?? 0, ...(size ? { end: size - 1 } : {}) });
    return result ? { ...result, entries, lastTotals: previousTotals, lastUsageTotals: lastTotals } : null;
  }

  private parseLines(
    lines: string[],
    fileMtimeMs: number,
    previousTotals?: CodexTotals,
    lastTotals?: CodexTotals,
  ): { entries: UnifiedUsageEntry[]; lastTotals: CodexTotals | undefined } {
    const entries: UnifiedUsageEntry[] = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      const entry = this.parseLine(line, fileMtimeMs, previousTotals, lastTotals);
      if (entry) {
        entries.push(entry.entry);
        previousTotals = entry.nextTotals;
        lastTotals = entry.lastTotals;
      }
    }
    return { entries, lastTotals: previousTotals };
  }

  private parseText(text: string, fileMtimeMs: number): UnifiedUsageEntry[] {
    return this.parseLines(text.split(/\r?\n/), fileMtimeMs, undefined, undefined).entries;
  }

  private parseLine(
    line: string,
    fileMtimeMs: number,
    previousTotals: CodexTotals | undefined,
    lastTotals: CodexTotals | undefined,
  ): { entry: UnifiedUsageEntry; nextTotals: CodexTotals | undefined; lastTotals: CodexTotals | undefined } | null {
    try {
      const json = JSON.parse(line);
      const type = json.type;
      const payload = json.payload;

      // Track model from turn_context
      if (type === 'turn_context') {
        const model = this.extractModel(payload);
        if (model) {
          this.currentModel = model;
        }
        return null;
      }

      // Only process event_msg with token_count
      if (type !== 'event_msg') return null;
      const payloadType = payload?.type ?? payload?.payload_type;
      if (payloadType !== 'token_count') return null;

      // Extract rate_limits if present (available in both vscode and exec mode).
      // Try payload.rate_limits first, then info.rate_limits, then top-level rate_limits.
      const rateLimits = payload.rate_limits ?? payload.info?.rate_limits ?? json.rate_limits;
      if (rateLimits) {
        const normalized = this.normalizeRateLimits(rateLimits);
        const recordedAt = this.parseTimestamp(json.timestamp);
        const ts = recordedAt ?? fileMtimeMs;
        const weekly = this.weeklyWindow(normalized);
        const rawWeekly = weekly === normalized.primary ? rateLimits.primary : rateLimits.secondary;
        const end = (weekly?.resets_at ?? 0) * 1000;
        const last = this.weeklySamples[this.weeklySamples.length - 1];
        if (recordedAt != null && weekly && end > Date.now() && ts < end && ts >= end - 604800000
          && rawWeekly?.used_percent != null && String(rawWeekly.used_percent).trim() !== ''
          && Number(rawWeekly.used_percent) === weekly.used_percent && weekly.used_percent >= 0 && weekly.used_percent <= 100
          && (!rateLimits.limit_id || rateLimits.limit_id === 'codex')
          && (last?.end !== end || last.used !== weekly.used_percent)) {
          this.weeklySamples.push({ at: ts, end, used: weekly.used_percent });
        }
        // Prefer the record with the largest timestamp; same timestamp → larger resets_at wins.
        if (ts > this.latestRateLimitsTimestamp ||
            (ts === this.latestRateLimitsTimestamp && this.isRateLimitsNewer(normalized, this.latestRateLimits))) {
          this.latestRateLimits = normalized;
          this.latestRateLimitsTimestamp = ts;
        }
      }

      const info = payload.info;
      if (!info) {
        return null;
      }

      const totalUsage: CodexTokenUsage | undefined = info.total_token_usage;
      const lastUsage: CodexTokenUsage | undefined = info.last_token_usage;

      const totalTotals = totalUsage ? totalsFromUsage(totalUsage) : undefined;
      const lastTotalsValue = lastUsage ? totalsFromUsage(lastUsage) : undefined;

      // Skip all-zero snapshots
      const isAllZero = (t?: CodexTotals) => t && t.input === 0 && t.output === 0 && t.cached === 0 && t.reasoning === 0;
      if (isAllZero(totalTotals) && isAllZero(lastTotalsValue)) {
        return null;
      }

      // Compute delta
      let delta: CodexTotals | undefined;
      let nextTotals: CodexTotals | undefined;

      if (totalTotals && lastTotalsValue && previousTotals) {
        if (this.totalsEqual(totalTotals, previousTotals)) {
          return null;
        }
        const d = deltaFromTotals(totalTotals, previousTotals);
        if (d === null && looksLikeStaleRegression(totalTotals, previousTotals, lastTotalsValue)) {
          return null;
        }
        delta = lastTotalsValue;
        nextTotals = totalTotals;
      } else if (totalTotals && lastTotalsValue && !previousTotals) {
        delta = lastTotalsValue;
        nextTotals = totalTotals;
      } else if (totalTotals && !lastTotalsValue && previousTotals) {
        if (this.totalsEqual(totalTotals, previousTotals)) {
          return null;
        }
        const d = deltaFromTotals(totalTotals, previousTotals);
        if (d === null) {
          return null;
        }
        delta = d;
        nextTotals = totalTotals;
      } else if (totalTotals && !lastTotalsValue && !previousTotals) {
        delta = totalTotals;
        nextTotals = totalTotals;
      } else if (!totalTotals && lastTotalsValue && previousTotals) {
        delta = lastTotalsValue;
        nextTotals = {
          input: previousTotals.input + lastTotalsValue.input,
          output: previousTotals.output + lastTotalsValue.output,
          cached: previousTotals.cached + lastTotalsValue.cached,
          reasoning: previousTotals.reasoning + lastTotalsValue.reasoning,
        };
      } else if (!totalTotals && lastTotalsValue && !previousTotals) {
        delta = lastTotalsValue;
        nextTotals = lastTotalsValue;
      } else {
        return null;
      }

      if (!delta) return null;

      // Skip if delta is all zero
      if (delta.input === 0 && delta.output === 0 && delta.cached === 0 && delta.reasoning === 0) {
        return null;
      }

      const usage = intoTokenUsage(delta);
      const timestamp = this.parseTimestamp(json.timestamp) ?? fileMtimeMs;
      const model = this.extractModel(payload) ?? this.currentModel;

      const entry: UnifiedUsageEntry = {
        timestamp,
        inputOther: usage.inputOther,
        output: usage.output,
        inputCacheRead: usage.cacheRead,
        inputCacheCreation: usage.cacheCreate,
        cost: 0, // cost computed later by pricing layer
        messageId: this.makeDedupKey(timestamp, usage, model),
        model,
      };

      return { entry, nextTotals, lastTotals: lastTotalsValue ?? lastTotals };
    } catch {
      return null;
    }
  }

  private normalizeRateLimits(raw: any): RateLimits {
    const out: RateLimits = {};
    if (raw.primary) {
      out.primary = {
        used_percent: typeof raw.primary.used_percent === 'number' ? raw.primary.used_percent : parseFloat(raw.primary.used_percent) || 0,
        window_minutes: typeof raw.primary.window_minutes === 'number' ? raw.primary.window_minutes : parseInt(raw.primary.window_minutes, 10) || undefined,
        resets_in_seconds: typeof raw.primary.resets_in_seconds === 'number' ? raw.primary.resets_in_seconds : parseInt(raw.primary.resets_in_seconds, 10) || undefined,
        resets_at: typeof raw.primary.resets_at === 'number' ? raw.primary.resets_at : parseInt(raw.primary.resets_at, 10) || undefined,
      };
    }
    if (raw.secondary) {
      out.secondary = {
        used_percent: typeof raw.secondary.used_percent === 'number' ? raw.secondary.used_percent : parseFloat(raw.secondary.used_percent) || 0,
        window_minutes: typeof raw.secondary.window_minutes === 'number' ? raw.secondary.window_minutes : parseInt(raw.secondary.window_minutes, 10) || undefined,
        resets_in_seconds: typeof raw.secondary.resets_in_seconds === 'number' ? raw.secondary.resets_in_seconds : parseInt(raw.secondary.resets_in_seconds, 10) || undefined,
        resets_at: typeof raw.secondary.resets_at === 'number' ? raw.secondary.resets_at : parseInt(raw.secondary.resets_at, 10) || undefined,
      };
    }
    return out;
  }

  /** Tie-breaker when two RateLimits records have the same timestamp.
   *  Compares resets_at (or resets_in_seconds fallback) to pick the one
   *  with the larger reset time.
   */
  private isRateLimitsNewer(a: RateLimits, b: RateLimits | null): boolean {
    if (!b) return true;
    const aPrimary = a.primary?.resets_at ?? a.primary?.resets_in_seconds ?? 0;
    const bPrimary = b.primary?.resets_at ?? b.primary?.resets_in_seconds ?? 0;
    if (aPrimary !== bPrimary) return aPrimary > bPrimary;
    const aSecondary = a.secondary?.resets_at ?? a.secondary?.resets_in_seconds ?? 0;
    const bSecondary = b.secondary?.resets_at ?? b.secondary?.resets_in_seconds ?? 0;
    return aSecondary > bSecondary;
  }

  private extractModel(payload: any): string | undefined {
    if (!payload) return undefined;
    const slug = payload.model_info?.slug;
    if (slug) return String(slug);
    if (payload.model) return String(payload.model);
    if (payload.model_name) return String(payload.model_name);
    const info = payload.info;
    if (info) {
      if (info.model) return String(info.model);
      if (info.model_name) return String(info.model_name);
    }
    return undefined;
  }

  private parseTimestamp(v: any): number | undefined {
    if (typeof v === 'number') {
      return v < 1e12 ? v * 1000 : v;
    }
    if (typeof v === 'string') {
      const d = new Date(v);
      return isNaN(d.getTime()) ? undefined : d.getTime();
    }
    return undefined;
  }

  private totalsEqual(a: CodexTotals, b: CodexTotals): boolean {
    return a.input === b.input && a.output === b.output && a.cached === b.cached && a.reasoning === b.reasoning;
  }

  private makeDedupKey(timestamp: number, usage: { inputOther: number; output: number; cacheRead: number; cacheCreate: number; reasoning: number }, model?: string): string {
    return `codex:${timestamp}:${usage.inputOther}:${usage.output}:${usage.cacheRead}:${usage.cacheCreate}${model ? ':' + model : ''}`;
  }

}
