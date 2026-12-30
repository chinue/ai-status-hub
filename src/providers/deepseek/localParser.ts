// DESIGN: v2-provider-abstraction.md#deepseek-provider
// AGENTS: err->try-catch | retention->dataRetentionDays | disk-OK
// 🔀 Provider boundary: DeepSeek Harness (~/.dsh) multi-frame zstd session format.

import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import * as zlib from 'zlib';
import { ILocalUsageProvider, UnifiedUsageEntry, RateLimits } from '../base/types';
import { log } from '../../utils';
import { ClaudeLocalParser } from '../claude/localParser';
import { LocalUsageService, LocalFileIndex } from '../../services/localUsageService';

const DEFAULT_DSH_SESSIONS_DIRS = [path.join(os.homedir(), '.dsh', 'sessions')];
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const OFFICIAL_DSH_PROVIDERS = new Set(['deepseek', 'deepseek-account', 'deepseek-official']);
const MAX_FRAME_OUTPUT_BYTES = 16 * 1024 * 1024;
const MAX_READ_BYTES = 64 * 1024 * 1024;

interface ZstdInfoResult {
  buffer: Buffer;
  engine: { bytesWritten: number };
}

type ZstdDecompressInfoFn = (
  input: Buffer,
  options: { info: true; maxOutputLength: number },
) => ZstdInfoResult;

function getZstdDecompress(): ZstdDecompressInfoFn | null {
  const fn = (zlib as unknown as { zstdDecompressSync?: ZstdDecompressInfoFn }).zstdDecompressSync;
  return typeof fn === 'function' ? fn.bind(zlib) : null;
}

export function isOfficialDeepseekDshSource(source: unknown): boolean {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return false;
  const raw = (source as { provider?: unknown }).provider;
  if (typeof raw !== 'string') return false;
  return OFFICIAL_DSH_PROVIDERS.has(raw.trim().toLowerCase());
}

/** Decode concatenated zstd frames precisely using engine.bytesWritten, preserving incomplete trailing frames. */
export function decodeMultiFrameZstd(buf: Buffer, decompress: ZstdDecompressInfoFn): { chunks: string[]; consumedBytes: number } {
  const chunks: string[] = [];
  let offset = 0;
  while (offset < buf.length) {
    // Wait until a full 4-byte frame header could be present; avoid advancing past partial magic bytes.
    if (buf.length - offset < 4) break;
    try {
      const res = decompress(buf.subarray(offset), { info: true, maxOutputLength: MAX_FRAME_OUTPUT_BYTES });
      const written = res?.engine?.bytesWritten ?? 0;
      if (!Buffer.isBuffer(res?.buffer) || !Number.isFinite(written) || written <= 0) break;
      chunks.push(res.buffer.toString('utf8'));
      offset += written;
    } catch {
      // Incomplete trailing frame: leave offset untouched so the next incremental read retries it.
      const nextMagic = buf.indexOf(ZSTD_MAGIC, offset + 1);
      if (nextMagic === -1) break;
      // Only skip corrupt leading bytes when another valid frame clearly follows.
      offset = nextMagic;
    }
  }
  return { chunks, consumedBytes: offset };
}

function toInt(v: unknown): number {
  let n: number;
  if (typeof v === 'number') {
    n = v;
  } else if (typeof v === 'string' && v.trim().length > 0) {
    n = Number(v.trim());
  } else {
    return 0;
  }
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

export function parseDshAssistantLine(line: string, sessionKey = ''): UnifiedUsageEntry | null {
  if (!line.includes('"assistant/message"')) return null;
  try {
    const json = JSON.parse(line);
    if (json?.type !== 'assistant/message') return null;
    const msg = json.data?.message;
    if (!isOfficialDeepseekDshSource(msg?.source)) return null;
    const u = json.data?.usage;
    if (!u || typeof u !== 'object') return null;
    const inputOther = toInt(u.inputTokens);
    const output = toInt(u.outputTokens);
    const inputCacheRead = toInt(u.cacheReadTokens);
    const inputCacheCreation = toInt(u.cacheWriteTokens);
    if (inputOther + output + inputCacheRead + inputCacheCreation <= 0) return null;
    if (typeof json.time !== 'number' || !Number.isFinite(json.time) || json.time <= 0) return null;
    const timestamp = json.time;
    const rawModel = typeof msg?.source?.model === 'string' && msg.source.model.trim()
      ? msg.source.model.trim().toLowerCase()
      : 'deepseek-flash';
    const rawMsgId = typeof msg?.id === 'string' && msg.id.trim() ? msg.id.trim() : null;
    const seqId = typeof json.seq === 'number' && Number.isFinite(json.seq)
      ? (sessionKey ? `${sessionKey}:${json.seq}` : String(json.seq))
      : null;
    const rawId = rawMsgId ?? seqId;
    return {
      timestamp,
      inputOther,
      output,
      inputCacheRead,
      inputCacheCreation,
      cost: 0,
      messageId: rawId ? `dsh:${rawId}` : null,
      model: rawModel,
    };
  } catch {
    return null;
  }
}

interface FileState {
  mtimeMs: number;
  ctimeMs: number;
  ino: number;
  size: number;
  consumedBytes: number;
  checkpoint: string | null;
  coldRetentionDays?: number;
  entries: UnifiedUsageEntry[];
}

export class DeepseekLocalParser implements ILocalUsageProvider {
  private fileStates = new Map<string, FileState>();
  private readonly sessionsDirs: string[];
  private readonly fileIndex: LocalFileIndex;
  private warnedNoZstd = false;

  constructor(
    sessionsDirs?: string[],
    private readonly claudeUsage: ILocalUsageProvider = new ClaudeLocalParser('deepseek'),
  ) {
    this.sessionsDirs = sessionsDirs ?? DEFAULT_DSH_SESSIONS_DIRS;
    this.fileIndex = LocalUsageService.createFileIndex(
      this.sessionsDirs,
      name => name.endsWith('.jsonl.zstd'),
      4,
    );
  }

  async scanSessions(opts?: {
    window5hStartMs?: number;
    window7dStartMs?: number;
    dataRetentionDays?: number;
    force?: boolean;
  }): Promise<UnifiedUsageEntry[]> {
    if (opts?.force) this.invalidate();
    const decompress = getZstdDecompress();
    if (!decompress && !this.warnedNoZstd) {
      this.warnedNoZstd = true;
      log('DeepSeek Harness zstd sessions require Node zstdDecompressSync; skipping ~/.dsh/sessions.');
    }

    const entries: UnifiedUsageEntry[] = [];
    const seenMessageIds = new Set<string>();
    const retentionDays = opts?.dataRetentionDays ?? 365;
    const retentionStart = Date.now() - retentionDays * 24 * 3600 * 1000;

    if (decompress) {
      const files = await this.fileIndex.scan();
      const currentFiles = new Set(files);
      for (const [fp] of this.fileStates) {
        if (!currentFiles.has(fp)) this.fileStates.delete(fp);
      }

      for (const filePath of files) {
        const state = await this.updateFileState(filePath, retentionStart, retentionDays, decompress);
        for (const entry of state.entries) {
          if (entry.messageId) {
            if (seenMessageIds.has(entry.messageId)) continue;
            seenMessageIds.add(entry.messageId);
          }
          if (entry.timestamp < retentionStart) continue;
          entries.push(entry);
        }
      }
    }

    for (const entry of await this.claudeUsage.scanSessions(opts)) {
      if (entry.messageId && seenMessageIds.has(entry.messageId)) continue;
      if (entry.messageId) seenMessageIds.add(entry.messageId);
      entries.push(entry);
    }
    return entries;
  }

  async getRateLimits(): Promise<RateLimits | null> {
    return null;
  }

  invalidate(): void {
    this.fileIndex.invalidate();
    this.fileStates.clear();
    this.claudeUsage.invalidate();
  }

  refresh(): void {
    this.fileIndex.invalidate();
    this.claudeUsage.refresh?.();
  }

  dispose(): void {
    this.fileIndex.dispose();
    this.claudeUsage.dispose?.();
  }

  private async updateFileState(
    filePath: string,
    retentionStart: number,
    retentionDays: number,
    decompress: ZstdDecompressInfoFn,
  ): Promise<FileState> {
    const existing = this.fileStates.get(filePath);
    let stat: { mtimeMs: number; ctimeMs: number; ino: number; size: number };
    try {
      const s = await fs.stat(filePath);
      stat = { mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs, ino: s.ino, size: s.size };
    } catch (err) {
      if (!['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '') && existing) return existing;
      this.fileStates.delete(filePath);
      return { mtimeMs: 0, ctimeMs: 0, ino: 0, size: 0, consumedBytes: 0, checkpoint: null, entries: [] };
    }

    if (existing && existing.mtimeMs === stat.mtimeMs && existing.ctimeMs === stat.ctimeMs
      && existing.ino === stat.ino && existing.size === stat.size
      && (existing.coldRetentionDays === undefined || retentionDays <= existing.coldRetentionDays)) {
      return existing;
    }

    if (stat.mtimeMs < retentionStart) {
      const cold: FileState = { ...stat, consumedBytes: 0, checkpoint: null, coldRetentionDays: retentionDays, entries: [] };
      this.fileStates.set(filePath, cold);
      return cold;
    }

    const canAppend = !!existing && existing.coldRetentionDays === undefined
      && existing.ino === stat.ino && existing.size <= stat.size
      && existing.consumedBytes > 0 && existing.consumedBytes <= stat.size
      && !!existing.checkpoint
      && existing.checkpoint === await LocalUsageService.jsonlCheckpoint(filePath, existing.consumedBytes);
    const readOffset = canAppend ? existing!.consumedBytes : 0;
    const readLength = stat.size - readOffset;
    if (readLength <= 0) {
      const unchanged: FileState = {
        ...stat, consumedBytes: readOffset,
        checkpoint: canAppend ? existing!.checkpoint : null,
        entries: canAppend ? existing!.entries : [],
      };
      this.fileStates.set(filePath, unchanged);
      return unchanged;
    }
    if (readLength > MAX_READ_BYTES) {
      log(`DeepSeek Harness session exceeds read cap (${readLength} bytes): ${filePath}`);
      const skipped: FileState = { ...stat, consumedBytes: stat.size, checkpoint: null, entries: canAppend ? existing!.entries : [] };
      this.fileStates.set(filePath, skipped);
      return skipped;
    }

    try {
      const fh = await fs.open(filePath, 'r');
      let buf: Buffer;
      try {
        buf = Buffer.alloc(readLength);
        let totalRead = 0;
        while (totalRead < readLength) {
          const { bytesRead } = await fh.read(buf, totalRead, readLength - totalRead, readOffset + totalRead);
          if (bytesRead <= 0) break;
          totalRead += bytesRead;
        }
        if (totalRead < readLength) buf = buf.subarray(0, totalRead);
      } finally {
        try { await fh.close(); } catch { /* Do not mask the primary read error. */ }
      }

      const { chunks, consumedBytes } = decodeMultiFrameZstd(buf, decompress);
      const sessionKey = path.basename(path.dirname(filePath));
      const parsed: UnifiedUsageEntry[] = [];
      for (const chunk of chunks) {
        for (const line of chunk.split(/\r?\n/)) {
          if (!line.trim()) continue;
          const entry = parseDshAssistantLine(line, sessionKey);
          if (entry) parsed.push(entry);
        }
      }
      const nextConsumed = readOffset + consumedBytes;
      const checkpoint = nextConsumed > 0 ? await LocalUsageService.jsonlCheckpoint(filePath, nextConsumed) : null;
      const next: FileState = {
        ...stat,
        consumedBytes: nextConsumed,
        checkpoint,
        entries: canAppend ? existing!.entries.concat(parsed) : parsed,
      };
      this.fileStates.set(filePath, next);
      return next;
    } catch (err) {
      log(`DeepSeek Harness session read failed: ${String(err)}`);
      return existing ?? { ...stat, consumedBytes: 0, checkpoint: null, entries: [] };
    }
  }
}
