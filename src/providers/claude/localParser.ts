// DESIGN: v2-local-estimation-design.md
// AGENTS: err->try-catch | retention->dataRetentionDays | disk-OK
// 🔀 Provider boundary: JSONL path and format are Claude-specific.

import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { ILocalUsageProvider, UnifiedUsageEntry, RateLimits } from '../base/types';
import { log } from '../../utils';
import { ClaudeLogProviderId, resolveClaudeLogProvider } from '../../calc';
import { ConfigService } from '../../config';
import { LocalUsageService, LocalFileIndex } from '../../services/localUsageService';

const PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');

interface FileState {
  mtimeMs: number;
  ctimeMs?: number;
  ino?: number;
  size: number;
  entries: UnifiedUsageEntry[];
  seenRequestIds?: Set<string>;
  endsWithNewline?: boolean;
  checkpoint?: string | null;
}

interface JsonlEntry {
  type: string;
  timestamp: string;
  requestId?: string;
  sessionId?: string;
  message?: {
    id?: string;
    model?: string;
    usage?: {
      input_tokens: number;
      output_tokens: number;
      cache_read_input_tokens: number;
      cache_creation_input_tokens: number;
    };
  };
}

export class ClaudeLocalParser implements ILocalUsageProvider {
  private fileStates = new Map<string, FileState>();
  private readonly fileIndex: LocalFileIndex;

  private routingSignature = '';
  private glmVolcengineCutover = NaN;
  private sessionProviders: Record<string, unknown> = {};
  private modelProviders: Record<string, unknown> = {};

  constructor(
    private readonly providerId: ClaudeLogProviderId = 'claude',
    private readonly projectsDir = PROJECTS_DIR,
  ) { this.fileIndex = LocalUsageService.createFileIndex([projectsDir], name => name.endsWith('.jsonl')); }

  async scanSessions(opts?: {
    window5hStartMs?: number;
    window7dStartMs?: number;
    dataRetentionDays?: number;
    force?: boolean;
  }): Promise<UnifiedUsageEntry[]> {
    const config = ConfigService.getInstance();
    this.sessionProviders = config.claudeLogSessionProviders;
    this.modelProviders = config.claudeLogModelProviders;
    this.glmVolcengineCutover = Date.parse(config.claudeLogGlmVolcengineCutover);
    const signature = JSON.stringify([this.sessionProviders, this.modelProviders, this.glmVolcengineCutover]);
    if (opts?.force || signature !== this.routingSignature) this.invalidate();
    this.routingSignature = signature;
    const files = await this.findAllJsonlFiles();

    // Remove stale fileStates for deleted files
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
      const fileState = await this.updateFileState(filePath);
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
    // Claude local JSONL does not contain rate_limits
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
  }

  private async updateFileState(filePath: string): Promise<FileState> {
    const existing = this.fileStates.get(filePath);

    let stat: { mtimeMs: number; ctimeMs: number; ino: number; size: number };
    try {
      const s = await fs.stat(filePath);
      stat = { mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs, ino: s.ino, size: s.size };
    } catch (err) {
      if (!['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '') && existing) return existing;
      this.fileStates.delete(filePath);
      return { mtimeMs: 0, size: 0, entries: [] };
    }

    if (existing && existing.mtimeMs === stat.mtimeMs && existing.ctimeMs === stat.ctimeMs
      && existing.ino === stat.ino && existing.size === stat.size) {
      return existing;
    }

    const newEntries: UnifiedUsageEntry[] = [];
    const append = existing && existing.ino === stat.ino && existing.size < stat.size && existing.endsWithNewline
      && !!existing.checkpoint && existing.checkpoint === await LocalUsageService.jsonlCheckpoint(filePath, existing.size);
    const seenRequestIds = new Set<string>(append ? existing.seenRequestIds : undefined);
    const result = await LocalUsageService.readJsonl(filePath, line => {
      if (!line.trim()) return;
      const entry = this.parseLine(line, seenRequestIds);
      if (entry) newEntries.push(entry);
    }, undefined, { start: append ? existing.size : 0, ...(stat.size ? { end: stat.size - 1 } : {}) });
    if (!result) {
      return existing ?? { mtimeMs: stat.mtimeMs, size: stat.size, entries: [] };
    }
    const fileState: FileState = { ...stat, entries: append ? existing.entries.concat(newEntries) : newEntries,
      seenRequestIds, endsWithNewline: result.endsWithNewline,
      checkpoint: await LocalUsageService.jsonlCheckpoint(filePath, stat.size) };
    this.fileStates.set(filePath, fileState);
    return fileState;
  }

  private parseLine(line: string, seenRequestIds: Set<string>): UnifiedUsageEntry | null {
    try {
      const json = JSON.parse(line) as JsonlEntry;
      if (!json || json.type !== 'assistant' || !json.timestamp || !json.message?.usage) {
        return null;
      }

      if (resolveClaudeLogProvider(json.message.model, json.sessionId,
        this.sessionProviders, this.modelProviders, { timestamp: Date.parse(json.timestamp),
          glmVolcengineCutover: this.glmVolcengineCutover }) !== this.providerId) return null;

      // Deduplicate by requestId or message.id (same request may have multiple content blocks)
      const dedupeKey = json.requestId || json.message.id || null;
      if (dedupeKey) {
        if (seenRequestIds.has(dedupeKey)) return null;
        seenRequestIds.add(dedupeKey);
      }

      const usage = json.message.usage;
      const timestamp = new Date(json.timestamp).getTime();
      if (isNaN(timestamp)) return null;

      return {
        timestamp,
        inputOther: usage.input_tokens || 0,
        output: usage.output_tokens || 0,
        inputCacheRead: usage.cache_read_input_tokens || 0,
        inputCacheCreation: usage.cache_creation_input_tokens || 0,
        cost: 0, // cost is calculated later by LocalUsageService using provider pricing
        messageId: json.requestId || json.message.id || null,
        model: json.message.model ?? undefined,
      };
    } catch {
      return null;
    }
  }

  private async findAllJsonlFiles(): Promise<string[]> {
    return this.fileIndex.scan();
  }
}
