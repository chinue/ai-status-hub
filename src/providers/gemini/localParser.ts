// DESIGN: v2-local-estimation-design.md#gemini-local-parser
// AGENTS: err->try-catch | retention->dataRetentionDays | disk-OK
// Provider boundary: reads Antigravity surface logs
// (`~/.gemini/{antigravity,antigravity-cli,antigravity-ide}/brain/<id>/.system_generated/logs/transcript.jsonl`)
// and Gemini CLI session logs (`~/.gemini/tmp/*/chats/session-*.json(l)`).

import * as fs from 'fs/promises';
import * as path from 'path';
import { ILocalUsageProvider, UnifiedUsageEntry, RateLimits } from '../base/types';
import { LocalUsageService, LocalFileIndex } from '../../services/localUsageService';
import { resolveGeminiHome } from './auth';
import { log } from '../../utils';

const MAX_JSON_FILE_BYTES = 32 * 1024 * 1024;
const ANTIGRAVITY_SURFACE_DIRS = ['antigravity', 'antigravity-cli', 'antigravity-ide'] as const;

interface FileState {
  mtimeMs: number;
  ctimeMs?: number;
  ino?: number;
  size: number;
  entries: UnifiedUsageEntry[];
  lineCount?: number;
  endsWithNewline?: boolean;
  checkpoint?: string | null;
}

/** Normalize raw Gemini / Antigravity model identifiers to canonical lowercase names. */
export function normalizeGeminiModel(model: unknown): string | undefined {
  if (typeof model !== 'string' || !model.trim()) return undefined;
  return model.trim().split('/').pop()!.toLowerCase();
}

function nonNegativeInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
  return Math.floor(value);
}

function parseTimestampMs(value: unknown, fallbackMs: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value > 1_000_000_000_000 ? Math.round(value) : Math.round(value * 1000);
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return fallbackMs;
}

function isAntigravityTranscriptPath(filePath: string): boolean {
  return path.basename(filePath).toLowerCase() === 'transcript.jsonl';
}

function extractConversationIdFromPath(filePath: string): string {
  const normalized = filePath.split(path.sep);
  const brainIdx = normalized.findIndex(seg => seg.toLowerCase() === 'brain');
  if (brainIdx >= 0 && brainIdx + 1 < normalized.length) {
    return normalized[brainIdx + 1];
  }
  return path.basename(path.dirname(filePath)) || filePath;
}

/**
 * Parse a single Antigravity `transcript.jsonl` step record.
 * Unlike Gemini CLI `tokens.input`, Antigravity `input_tokens` is already uncached fresh input.
 */
export function parseAntigravityTranscriptRecord(
  record: unknown,
  conversationId: string,
  fallbackId: string,
  fallbackTimestampMs: number,
): UnifiedUsageEntry | null {
  if (!record || typeof record !== 'object') return null;
  const msg = record as Record<string, unknown>;

  const hasTokenField =
    msg.input_tokens !== undefined
    || msg.output_tokens !== undefined
    || msg.cache_read_tokens !== undefined
    || msg.thinking_tokens !== undefined;
  if (!hasTokenField) return null;

  const inputOther = nonNegativeInt(msg.input_tokens);
  const inputCacheRead = nonNegativeInt(msg.cache_read_tokens);
  const inputCacheCreation = nonNegativeInt(msg.cache_creation_tokens ?? msg.cache_write_tokens);
  const output = nonNegativeInt(msg.output_tokens) + nonNegativeInt(msg.thinking_tokens);

  if (inputOther === 0 && inputCacheRead === 0 && inputCacheCreation === 0 && output === 0) {
    return null;
  }

  const timestamp = parseTimestampMs(msg.created_at ?? msg.timestamp ?? msg.time, fallbackTimestampMs);
  const stepIndex = typeof msg.step_index === 'number' && Number.isFinite(msg.step_index)
    ? Math.floor(msg.step_index)
    : null;
  const messageId = stepIndex !== null ? `agy:${conversationId}#${stepIndex}` : fallbackId;
  const model = normalizeGeminiModel(msg.model);

  return {
    timestamp,
    inputOther,
    output,
    inputCacheRead,
    inputCacheCreation,
    cost: 0,
    messageId,
    model,
  };
}

/** Parse a single Gemini CLI message record (shared by JSON and JSONL session formats). */
export function parseGeminiMessageRecord(
  record: unknown,
  fallbackId: string,
  fallbackTimestampMs: number,
): UnifiedUsageEntry | null {
  if (!record || typeof record !== 'object') return null;
  const msg = record as Record<string, unknown>;
  const type = typeof msg.type === 'string' ? msg.type.toLowerCase() : '';
  if (type && type !== 'gemini' && type !== 'model' && type !== 'assistant') {
    return null;
  }

  const tokensObj = (msg.tokens && typeof msg.tokens === 'object'
    ? msg.tokens
    : msg.usageMetadata && typeof msg.usageMetadata === 'object'
      ? msg.usageMetadata
      : null) as Record<string, unknown> | null;
  if (!tokensObj) return null;

  const rawInput = nonNegativeInt(tokensObj.input ?? tokensObj.promptTokenCount);
  const cached = nonNegativeInt(tokensObj.cached ?? tokensObj.cachedContentTokenCount);
  const outputBase = nonNegativeInt(tokensObj.output ?? tokensObj.candidatesTokenCount);
  const thoughts = nonNegativeInt(tokensObj.thoughts ?? tokensObj.thoughtsTokenCount);
  const tool = nonNegativeInt(tokensObj.tool ?? tokensObj.toolUsePromptTokenCount);
  const cacheCreate = nonNegativeInt(tokensObj.cacheCreation ?? tokensObj.cache_creation_input_tokens);

  // Gemini promptTokenCount / tokens.input includes cached tokens; avoid double-counting.
  const inputOther = rawInput >= cached ? rawInput - cached : rawInput;
  const output = outputBase + thoughts + tool;

  if (inputOther === 0 && output === 0 && cached === 0 && cacheCreate === 0) {
    return null;
  }

  const timestamp = parseTimestampMs(msg.timestamp ?? msg.time, fallbackTimestampMs);
  const rawId = typeof msg.id === 'string' && msg.id.trim() ? msg.id.trim() : fallbackId;
  const model = normalizeGeminiModel(msg.model);

  return {
    timestamp,
    inputOther,
    output,
    inputCacheRead: cached,
    inputCacheCreation: cacheCreate,
    cost: 0,
    messageId: rawId,
    model,
  };
}

export function defaultGeminiSessionRoots(geminiHome = resolveGeminiHome()): string[] {
  return [
    ...ANTIGRAVITY_SURFACE_DIRS.map(dir => path.join(geminiHome, dir, 'brain')),
    path.join(geminiHome, 'tmp'),
  ];
}

export class GeminiLocalParser implements ILocalUsageProvider {
  private fileStates = new Map<string, FileState>();
  private readonly sessionsRoots: string[];
  private readonly fileIndex: LocalFileIndex;

  constructor(sessionsRoots?: string | string[]) {
    this.sessionsRoots = Array.isArray(sessionsRoots)
      ? sessionsRoots
      : sessionsRoots
        ? [sessionsRoots]
        : defaultGeminiSessionRoots();
    const resolvedRoots = new Set(this.sessionsRoots.map(r => path.resolve(r)));
    this.fileIndex = LocalUsageService.createFileIndex(
      this.sessionsRoots,
      name => /^transcript\.jsonl$/i.test(name) || /^session-.+\.jsonl?$/i.test(name),
      3,
      (dir, name) => {
        const base = path.basename(dir).toLowerCase();
        const lower = name.toLowerCase();
        // Prune Antigravity brain trees strictly to: brain/<convId>/.system_generated/logs
        if (resolvedRoots.has(path.resolve(dir)) && base === 'brain') {
          return !lower.startsWith('.');
        }
        const parentBase = path.basename(path.dirname(dir)).toLowerCase();
        if (parentBase === 'brain' && resolvedRoots.has(path.resolve(path.dirname(dir)))) {
          return lower === '.system_generated';
        }
        if (base === '.system_generated') {
          return lower === 'logs';
        }
        if (base === 'logs' || base === 'chats') {
          return false;
        }
        // Prune Gemini CLI tmp trees strictly to: tmp/<projectHash>/chats
        if (resolvedRoots.has(path.resolve(dir)) && base === 'tmp') {
          return !lower.startsWith('.');
        }
        if (parentBase === 'tmp' && resolvedRoots.has(path.resolve(path.dirname(dir)))) {
          return lower === 'chats';
        }
        // Custom test roots: skip irrelevant Antigravity temp subdirectories (steps/scratch)
        if (lower === 'steps' || lower === 'scratch') return false;
        return !lower.startsWith('.') || lower === '.system_generated';
      },
    );
  }

  async scanSessions(opts?: {
    window5hStartMs?: number;
    window7dStartMs?: number;
    dataRetentionDays?: number;
    force?: boolean;
  }): Promise<UnifiedUsageEntry[]> {
    if (opts?.force) this.invalidate();
    const files = await this.fileIndex.scan();

    const currentFiles = new Set(files);
    for (const [fp] of this.fileStates) {
      if (!currentFiles.has(fp)) {
        this.fileStates.delete(fp);
      }
    }

    const entries: UnifiedUsageEntry[] = [];
    const seenMessageIds = new Set<string>();
    const retentionDays = opts?.dataRetentionDays ?? 365;
    const retentionStart = Date.now() - retentionDays * 24 * 3600 * 1000;

    for (const filePath of files) {
      const fileState = filePath.toLowerCase().endsWith('.jsonl')
        ? await this.updateJsonlFileState(filePath, retentionStart)
        : await this.updateJsonFileState(filePath, retentionStart);
      for (const entry of fileState.entries) {
        if (entry.messageId) {
          if (seenMessageIds.has(entry.messageId)) continue;
          seenMessageIds.add(entry.messageId);
        }
        if (entry.timestamp < retentionStart) continue;
        entries.push(entry);
      }
    }

    return entries;
  }

  async getRateLimits(): Promise<RateLimits | null> {
    return null;
  }

  invalidate(): void {
    this.fileIndex.invalidate();
    this.fileStates.clear();
  }

  refresh(): void {
    this.fileIndex.invalidate();
  }

  dispose(): void {
    this.fileIndex.dispose();
    this.fileStates.clear();
  }

  private async updateJsonlFileState(filePath: string, retentionStart: number): Promise<FileState> {
    const existing = this.fileStates.get(filePath);
    const stat = await this.readStat(filePath, existing);
    if (!stat) return existing ?? { mtimeMs: 0, size: 0, entries: [] };
    if (existing && existing.mtimeMs === stat.mtimeMs && existing.ctimeMs === stat.ctimeMs
      && existing.ino === stat.ino && existing.size === stat.size) {
      return existing;
    }
    // Skip cold files whose last modification predates the retention window.
    if (stat.mtimeMs < retentionStart) {
      const coldState: FileState = { ...stat, entries: [], lineCount: 0 };
      this.fileStates.set(filePath, coldState);
      return coldState;
    }

    const append = existing && existing.ino === stat.ino && existing.size < stat.size && existing.endsWithNewline
      && !!existing.checkpoint && existing.checkpoint === await LocalUsageService.jsonlCheckpoint(filePath, existing.size);
    const baseLine = append ? (existing.lineCount ?? existing.entries.length) : 0;
    const isAntigravity = isAntigravityTranscriptPath(filePath);
    const conversationId = isAntigravity ? extractConversationIdFromPath(filePath) : '';
    const newEntries: UnifiedUsageEntry[] = [];
    let lineIdx = 0;

    const result = await LocalUsageService.readJsonl(filePath, line => {
      lineIdx++;
      if (!line.trim()) return;
      try {
        const parsed = JSON.parse(line);
        const fallbackId = `${filePath}#${baseLine + lineIdx}`;
        const entry = isAntigravity
          ? parseAntigravityTranscriptRecord(parsed, conversationId, fallbackId, stat.mtimeMs)
          : parseGeminiMessageRecord(parsed, fallbackId, stat.mtimeMs);
        if (entry) newEntries.push(entry);
      } catch {
        // Ignore malformed lines
      }
    }, undefined, { start: append ? existing.size : 0, ...(stat.size ? { end: stat.size - 1 } : {}) });

    if (!result) {
      return existing ?? { mtimeMs: stat.mtimeMs, size: stat.size, entries: [] };
    }

    const fileState: FileState = {
      ...stat,
      entries: append ? existing.entries.concat(newEntries) : newEntries,
      lineCount: baseLine + result.lineCount,
      endsWithNewline: result.endsWithNewline,
      checkpoint: await LocalUsageService.jsonlCheckpoint(filePath, stat.size),
    };
    this.fileStates.set(filePath, fileState);
    return fileState;
  }

  private async updateJsonFileState(filePath: string, retentionStart: number): Promise<FileState> {
    const existing = this.fileStates.get(filePath);
    const stat = await this.readStat(filePath, existing);
    if (!stat) return existing ?? { mtimeMs: 0, size: 0, entries: [] };
    if (existing && existing.mtimeMs === stat.mtimeMs && existing.ctimeMs === stat.ctimeMs
      && existing.ino === stat.ino && existing.size === stat.size) {
      return existing;
    }
    if (stat.mtimeMs < retentionStart) {
      const coldState: FileState = { ...stat, entries: [] };
      this.fileStates.set(filePath, coldState);
      return coldState;
    }
    if (stat.size > MAX_JSON_FILE_BYTES) {
      log(`Gemini session file exceeds 32 MiB limit, skipping: ${filePath}`);
      return existing ?? { ...stat, entries: [] };
    }

    try {
      const raw = await fs.readFile(filePath, 'utf-8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const sessionId = typeof parsed?.sessionId === 'string' && parsed.sessionId.trim()
        ? parsed.sessionId.trim()
        : filePath;
      const messages = Array.isArray(parsed?.messages) ? parsed.messages : [];
      const entries: UnifiedUsageEntry[] = [];
      for (let i = 0; i < messages.length; i++) {
        const entry = parseGeminiMessageRecord(messages[i], `${sessionId}#${i}`, stat.mtimeMs);
        if (entry) entries.push(entry);
      }
      const fileState: FileState = { ...stat, entries };
      this.fileStates.set(filePath, fileState);
      return fileState;
    } catch (err) {
      log(`Gemini session JSON read error (${filePath}): ${(err as Error).message}`);
      return existing ?? { ...stat, entries: [] };
    }
  }

  private async readStat(
    filePath: string,
    existing?: FileState,
  ): Promise<{ mtimeMs: number; ctimeMs: number; ino: number; size: number } | null> {
    try {
      const s = await fs.stat(filePath);
      return { mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs, ino: s.ino, size: s.size };
    } catch (err) {
      if (['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException)?.code ?? '')) {
        this.fileStates.delete(filePath);
      } else if (existing) {
        return null;
      }
      return null;
    }
  }
}
