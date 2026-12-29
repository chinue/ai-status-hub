// DESIGN: v2-phase2-implementation.md#servicesapihistoryservicets
// AGENTS: err->try-catch | disk-OK
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import * as crypto from 'crypto';
import { EstHistoryEntry } from '../types';
import { Store } from '../store';
import { ConfigService } from '../config';
import { log } from '../utils';

/** Merge two API history lists without duplicates, sorted by integer timestamp and capped to maxEntries. */
export function mergeApiHistoryEntries(
  existing: EstHistoryEntry[],
  incoming: EstHistoryEntry[],
  maxEntries: number,
): EstHistoryEntry[] {
  const byKey = new Map<string, EstHistoryEntry>();
  for (const list of [existing, incoming]) {
    for (const entry of list) {
      if (!entry || typeof entry.timestamp !== 'number' || !Number.isFinite(entry.timestamp)) continue;
      const normalized: EstHistoryEntry = { ...entry, timestamp: Math.round(entry.timestamp) };
      const key = `${normalized.timestamp}:${normalized.source}`;
      byKey.set(key, normalized);
    }
  }
  const merged = Array.from(byKey.values()).sort((a, b) => a.timestamp - b.timestamp);
  const cap = Math.max(1, maxEntries);
  return merged.length > cap ? merged.slice(merged.length - cap) : merged;
}

export class ApiHistoryService {
  private static instance: ApiHistoryService;
  private store: Store | null = null;
  private providerId = 'codex';
  private customFile?: string;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(customFile?: string) {
    this.customFile = customFile;
  }

  static getInstance(): ApiHistoryService {
    if (!ApiHistoryService.instance) {
      ApiHistoryService.instance = new ApiHistoryService();
    }
    return ApiHistoryService.instance;
  }

  setStore(store: Store): void {
    this.store = store;
  }

  setProviderId(id: string): void {
    this.providerId = id;
  }

  async readFromDisk(): Promise<EstHistoryEntry[]> {
    const file = this.historyFile;
    try {
      const raw = await fs.readFile(file, 'utf-8');
      const lines = raw.split(/\r?\n/).filter(l => l.trim().length > 0);
      const entries: EstHistoryEntry[] = [];
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line);
          if (typeof parsed.timestamp === 'number') {
            parsed.timestamp = Math.round(parsed.timestamp);
          }
          entries.push(parsed as EstHistoryEntry);
        } catch {
          // skip malformed line
        }
      }
      return entries;
    } catch {
      return [];
    }
  }

  async writeToDisk(entries: EstHistoryEntry[]): Promise<void> {
    const file = this.historyFile;
    const nonce = crypto.randomBytes(4).toString('hex');
    const tmp = `${file}.${process.pid}.${Date.now()}.${nonce}.tmp`;
    try {
      const lines = entries.map(e => JSON.stringify({ ...e, timestamp: Math.round(e.timestamp) }));
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(tmp, lines.join('\n') + (lines.length > 0 ? '\n' : ''), 'utf-8');
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await fs.rename(tmp, file);
          return;
        } catch (err: any) {
          const code = err?.code;
          if ((code === 'EPERM' || code === 'EBUSY') && attempt < 2) {
            await new Promise(resolve => setTimeout(resolve, 30 * (attempt + 1)));
            continue;
          }
          throw err;
        }
      }
    } catch (err) {
      log(`API history write failed: ${String(err)}`);
      try { await fs.unlink(tmp); } catch { /* ignore cleanup errors */ }
    }
  }

  async persistIfEnabled(): Promise<void> {
    const run = async () => {
      const config = ConfigService.getInstance();
      if (!config.apiHistoryPersistOnExit || !this.store) {
        return;
      }
      const existing = await this.readFromDisk();
      const merged = mergeApiHistoryEntries(existing, this.store.getState().estHistory, config.apiHistoryMaxEntries);
      await this.writeToDisk(merged);
    };
    const next = this.writeQueue.then(run, run);
    this.writeQueue = next.catch(() => {});
    return next;
  }

  private get historyFile(): string {
    if (this.customFile) return this.customFile;
    const suffix = this.providerId && this.providerId !== 'codex' ? `-${this.providerId}` : '';
    return path.join(os.homedir(), '.codex', `ai-status-hub-api-history${suffix}.jsonl`);
  }
}
