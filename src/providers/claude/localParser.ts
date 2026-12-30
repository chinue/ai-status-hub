// DESIGN: v2-local-estimation-design.md#autodl-本地统计
// AGENTS: err->try-catch | retention->dataRetentionDays | disk-OK
// 🔀 Provider boundary: JSONL path and format are Claude-specific.

import * as path from 'path';
import * as os from 'os';
import { ILocalUsageProvider, UnifiedUsageEntry, RateLimits } from '../base/types';
import { log } from '../../utils';
import { AUTODL_MODEL, AUTODL_PROJECT, ClaudeLogProviderId, isAutoDLFlash, resolveClaudeLogProvider } from '../../calc';
import { ConfigService } from '../../config';
import { LocalUsageService, LocalFileIndex } from '../../services/localUsageService';

const PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');
const AUTODL_MIXED_PROJECTS = ['d--code-Git-rea2', 'd--code-Git-wz-wzopt-ds41'];
const AUTODL_MIXED_PROJECT_KEYS = new Set(AUTODL_MIXED_PROJECTS.map(name => name.toLowerCase()));
const AUTODL_MIXED_MODELS = new Set(['deepseek-v4.1-flash-1017', 'deepseek-v4.1-flash-1214']);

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
  requestedModel?: unknown;
  requestId?: string;
  sessionId?: string;
  message?: {
    id?: string;
    model?: string;
    stop_reason?: string | null;
    usage?: {
      input_tokens: number;
      output_tokens: number;
      cache_read_input_tokens: number;
      cache_creation_input_tokens: number;
      claude_cache_creation_5_m_tokens?: number;
      claude_cache_creation_1_h_tokens?: number;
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
  ) {
    this.fileIndex = LocalUsageService.createFileIndex(
      providerId === 'autodl'
        ? [AUTODL_PROJECT, ...AUTODL_MIXED_PROJECTS].map(project => path.join(projectsDir, project))
        : [projectsDir],
      name => name.endsWith('.jsonl'), providerId === 'autodl' ? 5 : 6,
    );
  }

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

    const stat = await LocalUsageService.jsonlFileStat(filePath);
    if (!stat) {
      if (stat === undefined && existing) return existing;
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
    const project = path.relative(this.projectsDir, filePath).split(path.sep)[0].toLowerCase();
    const result = await LocalUsageService.readJsonl(filePath, line => {
      if (!line.trim()) return;
      const entry = this.parseLine(line, seenRequestIds, project);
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

  private parseLine(line: string, seenRequestIds: Set<string>, project: string): UnifiedUsageEntry | null {
    try {
      const json = JSON.parse(line) as JsonlEntry;
      if (!json || json.type !== 'assistant' || !json.timestamp || !json.message?.usage) {
        return null;
      }

      const model = json.message.model;
      // Mixed projects use the full versioned name when requesting AutoDL.
      // Official calls can report that version while requesting the generic Flash alias.
      const modelName = typeof model === 'string' ? model.trim().toLowerCase() : '';
      const isAutoDL = project === AUTODL_PROJECT ? isAutoDLFlash(model)
        : AUTODL_MIXED_PROJECT_KEYS.has(project)
          && AUTODL_MIXED_MODELS.has(modelName)
          && typeof json.requestedModel === 'string'
          && json.requestedModel.trim().toLowerCase().replace(/\[1m\]$/, '') === modelName;
      if (this.providerId === 'autodl' ? !isAutoDL : isAutoDL || resolveClaudeLogProvider(model, json.sessionId,
        this.sessionProviders, this.modelProviders, { timestamp: Date.parse(json.timestamp),
          glmVolcengineCutover: this.glmVolcengineCutover }) !== this.providerId) return null;

      const usage = json.message.usage;
      // AutoDL streams a preliminary prompt estimate before the final billed usage.
      // Skip that snapshot before reserving the request ID, including on append reads.
      if (isAutoDL && json.message.stop_reason == null && usage.output_tokens === 0
        && (usage.claude_cache_creation_5_m_tokens !== undefined
          || usage.claude_cache_creation_1_h_tokens !== undefined)) return null;

      const timestamp = new Date(json.timestamp).getTime();
      if (!Number.isFinite(timestamp) || timestamp <= 0) return null;

      // Deduplicate by requestId or message.id (same request may have multiple content blocks)
      const dedupeKey = json.requestId || json.message.id || null;
      if (dedupeKey) {
        if (seenRequestIds.has(dedupeKey)) return null;
        seenRequestIds.add(dedupeKey);
      }

      const toCount = (v: unknown): number => {
        const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() ? Number(v.trim()) : 0);
        return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
      };

      return {
        timestamp,
        inputOther: toCount(usage.input_tokens),
        output: toCount(usage.output_tokens),
        inputCacheRead: toCount(usage.cache_read_input_tokens),
        inputCacheCreation: toCount(usage.cache_creation_input_tokens),
        cost: 0, // cost is calculated later by LocalUsageService using provider pricing
        messageId: json.requestId || json.message.id || null,
        model: isAutoDL ? AUTODL_MODEL : model ?? undefined,
      };
    } catch {
      return null;
    }
  }

  private async findAllJsonlFiles(): Promise<string[]> {
    return this.fileIndex.scan();
  }
}
