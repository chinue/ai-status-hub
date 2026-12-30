// DESIGN: v2-phase2-implementation.md#servicescacheservicets
// AGENTS: err->try-catch | schema-version->v2 | disk-OK
// 💠 Generic: cache schema is provider-agnostic.

import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { createHash, randomBytes } from 'crypto';
import { CachedData, WindowAnchorData } from '../types';
import { RateLimits, UnifiedUsageEntry } from '../providers/base/types';

export interface SharedLocalUsage {
  entries: UnifiedUsageEntry[];
  rateLimits: RateLimits | null;
}

interface LocalSnapshot {
  version: number;
  owner?: number;
  updatedAt: number;
  revision: string;
  data: SharedLocalUsage;
}

const CACHE_DIR = path.join(os.homedir(), '.codex');
const SCHEMA = 'ai-status-hub-cache-v1';
const CURRENT_VERSION = 3;
const WINDOW_ANCHOR_SCHEMA = 'ai-status-hub-window-anchors-v1';
const WINDOW_ANCHOR_VERSION = 1;

function cacheFileFor(providerId?: string): string {
  const suffix = providerId && providerId !== 'codex' ? `-${providerId}` : '';
  return path.join(CACHE_DIR, `ai-status-hub-cache-v1${suffix}.json`);
}

function windowAnchorFileFor(providerId?: string): string {
  const suffix = providerId && providerId !== 'codex' ? `-${providerId}` : '';
  return path.join(CACHE_DIR, `ai-status-hub-window-anchors${suffix}.json`);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function validateWindowAnchors(data: unknown, providerId: string): WindowAnchorData | null {
  const d = data as Partial<WindowAnchorData> | null;
  if (!d || typeof d !== 'object') return null;
  if (d.providerId !== providerId) return null;
  if (!isFiniteNumber(d.window5hStartMs)) return null;
  if (!isFiniteNumber(d.window5hResetAtMs)) return null;
  if (!isFiniteNumber(d.window7dStartMs)) return null;
  if (!isFiniteNumber(d.window7dResetAtMs)) return null;
  if (!isFiniteNumber(d.updatedAt)) return null;
  if (d.source !== 'api' && d.source !== 'disk' && d.source !== 'fallback') return null;
  return {
    providerId: d.providerId,
    window5hStartMs: d.window5hStartMs,
    window5hResetAtMs: d.window5hResetAtMs,
    window7dStartMs: d.window7dStartMs,
    window7dResetAtMs: d.window7dResetAtMs,
    updatedAt: d.updatedAt,
    source: d.source,
  };
}

export class CacheService {
  private static instance: CacheService;
  private providerId: string | undefined;
  private overrideFile: string | undefined;
  private localSnapshot?: { file: string; stamp: string; snapshot: LocalSnapshot };

  /** Serialize collection across extension hosts; never put credentials or chat text in snapshots. */
  async collectLocalUsage(key: string, collect: () => Promise<SharedLocalUsage>, maxAgeMs: number): Promise<SharedLocalUsage> {
    const hash = createHash('sha256').update('local-snapshot-v2:' + key).digest('hex').slice(0, 32);
    const file = path.join(path.dirname(this.cacheFile), `ai-status-hub-local-${hash}.json`);
    const lock = file + '.lock';
    const heartbeat = file + '.heartbeat';
    const read = async (): Promise<LocalSnapshot | null> => {
      try {
        const stat = await fs.stat(file);
        const stamp = `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}`;
        const cached = this.localSnapshot?.file === file ? this.localSnapshot : undefined;
        let snapshot = cached?.stamp === stamp ? cached.snapshot : undefined;
        if (!snapshot) {
          snapshot = JSON.parse(await fs.readFile(file, 'utf8')) as LocalSnapshot;
          if (snapshot.version !== 2 || !Number.isFinite(snapshot.updatedAt) || typeof snapshot.revision !== 'string'
            || !Array.isArray(snapshot.data?.entries) || !snapshot.data.entries.every(e => e && Number.isFinite(e.timestamp)
              && [e.inputOther, e.output, e.inputCacheRead, e.inputCacheCreation].every(Number.isFinite))) return null;
          if (cached?.snapshot.revision === snapshot.revision) snapshot.data = cached.snapshot.data;
          this.localSnapshot = { file, stamp, snapshot };
        }
        try {
          const meta = JSON.parse(await fs.readFile(heartbeat, 'utf8'));
          if (meta.revision === snapshot.revision && Number.isFinite(meta.updatedAt)
            && meta.updatedAt >= snapshot.updatedAt && meta.updatedAt <= Date.now()
            && Number.isInteger(meta.owner) && meta.owner > 0) {
            return { ...snapshot, updatedAt: meta.updatedAt, owner: meta.owner };
          }
        } catch { /* A missing/partial heartbeat falls back to the payload publication time. */ }
        return snapshot;
      } catch { return null; }
    };
    const fresh = (snapshot: LocalSnapshot | null) => maxAgeMs > 0 && snapshot && snapshot.updatedAt <= Date.now()
      && Date.now() - snapshot.updatedAt < maxAgeMs;
    let previous = await read();
    if (fresh(previous)) return previous!.data;
    // Give the same host a short renewal grace period so followers do not alternate cold scans.
    if (maxAgeMs > 0 && previous?.owner && previous.owner !== process.pid && previous.updatedAt <= Date.now()
      && Date.now() - previous.updatedAt < maxAgeMs * 2 + 500) {
      try { process.kill(previous.owner, 0); return previous.data; }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'EPERM') return previous.data; }
    }
    try { await fs.mkdir(path.dirname(file), { recursive: true }); }
    catch { return collect(); } // Read-only storage must not disable local usage.
    const deadline = Date.now() + 60_000;
    for (;;) {
      let handle: fs.FileHandle;
      try { handle = await fs.open(lock, 'wx', 0o600); }
      catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') return collect();
        // Reaping has its own exclusive gate so simultaneous windows cannot remove a new owner's lock.
        let reaper: fs.FileHandle | undefined;
        try {
          reaper = await fs.open(lock + '.reap', 'wx', 0o600);
          await reaper.writeFile(JSON.stringify({ pid: process.pid }));
          if (await this.isAbandonedLocalLock(lock)) await fs.unlink(lock);
        } catch {
          try {
            if (!reaper && await this.isAbandonedLocalLock(lock + '.reap')) await fs.unlink(lock + '.reap');
          } catch { /* Another reaper may already have recovered it. */ }
        }
        finally {
          if (reaper) {
            try { await reaper.close(); await fs.unlink(lock + '.reap'); } catch { /* Retry next tick. */ }
          }
        }
        previous = await read();
        if (fresh(previous)) return previous!.data;
        if (Date.now() >= deadline) {
          if (previous) return previous.data;
          throw new Error('Local usage collector is busy');
        }
        await new Promise(resolve => setTimeout(resolve, 100));
        continue;
      }
      const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
      const heartbeatTemporary = temporary + '.heartbeat';
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid }));
        // Another window may have completed between our first read and lock acquisition.
        previous = await read();
        if (fresh(previous)) return previous!.data;
        const data = await collect();
        const unchanged = !!previous && previous.updatedAt <= Date.now() && this.sameLocalUsage(previous.data, data);
        // Parser records are immutable; compare scalar fields instead of serializing full history.
        const serialized = unchanged ? undefined : JSON.stringify(data);
        const revision = unchanged ? previous!.revision : createHash('sha256').update(serialized!).digest('hex');
        const snapshot: LocalSnapshot = { version: 2, owner: process.pid, updatedAt: Date.now(), revision,
          data: unchanged ? previous!.data : data };
        let published = unchanged;
        if (!unchanged) {
          try {
            const header = JSON.stringify({ version: 2, owner: snapshot.owner, updatedAt: snapshot.updatedAt, revision });
            await fs.writeFile(temporary, header.slice(0, -1) + ',"data":' + serialized + '}', { mode: 0o600 });
            await fs.rename(temporary, file);
            const stat = await fs.stat(file);
            this.localSnapshot = { file, stamp: `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}`, snapshot };
            published = true;
          } catch { /* The collector still returns current data if persistence fails. */ }
        }
        if (published) {
          try {
            await fs.writeFile(heartbeatTemporary, JSON.stringify({ revision, owner: snapshot.owner, updatedAt: snapshot.updatedAt }), { mode: 0o600 });
            await fs.rename(heartbeatTemporary, heartbeat);
          } catch { /* The last payload remains readable; the next collection retries its heartbeat. */ }
        }
        return snapshot.data;
      } finally {
        try { await handle.close(); } catch { /* Best-effort cleanup. */ }
        try { await fs.unlink(lock); } catch { /* A dead owner is reclaimed by the next window. */ }
        try { await fs.unlink(temporary); } catch { /* Normally renamed already. */ }
        try { await fs.unlink(heartbeatTemporary); } catch { /* Normally renamed already. */ }
      }
    }
  }

  private sameLocalUsage(a: SharedLocalUsage, b: SharedLocalUsage): boolean {
    if (a.entries.length !== b.entries.length) return false;
    for (let i = 0; i < a.entries.length; i++) {
      const x = a.entries[i], y = b.entries[i];
      if (x === y) continue;
      if (x.timestamp !== y.timestamp || x.model !== y.model || x.messageId !== y.messageId
        || x.inputOther !== y.inputOther || x.output !== y.output || x.inputCacheRead !== y.inputCacheRead
        || x.inputCacheCreation !== y.inputCacheCreation || x.cost !== y.cost) return false;
    }
    return JSON.stringify(a.rateLimits) === JSON.stringify(b.rateLimits);
  }

  private async isAbandonedLocalLock(file: string): Promise<boolean> {
    try {
      const stat = await fs.stat(file);
      let owner: { pid?: number };
      try { owner = JSON.parse(await fs.readFile(file, 'utf8')); }
      catch { return Date.now() - stat.mtimeMs > 30_000; }
      if (Number.isInteger(owner?.pid) && owner.pid! > 0) {
        try { process.kill(owner.pid!, 0); return false; }
        catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
      }
      return Date.now() - stat.mtimeMs > 30_000;
    } catch { return false; }
  }

  static getInstance(): CacheService {
    if (!CacheService.instance) { CacheService.instance = new CacheService(); }
    return CacheService.instance;
  }

  constructor(overrideFile?: string) {
    this.overrideFile = overrideFile;
  }

  setProviderId(id: string): void {
    this.providerId = id;
  }

  private get cacheFile(): string {
    return this.overrideFile ?? cacheFileFor(this.providerId);
  }

  private windowAnchorFile(providerId?: string): string {
    const resolvedProvider = providerId ?? this.providerId;
    if (!this.overrideFile) {
      return windowAnchorFileFor(resolvedProvider);
    }
    const suffix = resolvedProvider && resolvedProvider !== 'codex' ? `-${resolvedProvider}` : '';
    return path.join(path.dirname(this.overrideFile), `ai-status-hub-window-anchors${suffix}.json`);
  }

  async readCodexAccountId(): Promise<string | undefined> {
    try {
      const raw = await fs.readFile(path.join(os.homedir(), '.codex', 'auth.json'), 'utf-8');
      const parsed = JSON.parse(raw);
      return typeof parsed?.tokens?.account_id === 'string' ? parsed.tokens.account_id : undefined;
    } catch { return undefined; }
  }

  /** Read shared Kimi login files without changing the official client's credentials. */
  async readKimiCredentials(): Promise<unknown[]> {
    const home = os.homedir();
    const customRoot = process.env.KIMI_CODE_HOME || process.env.KIMI_SHARE_DIR;
    const roots = customRoot
      ? [path.resolve(customRoot.replace(/^~(?=[/\\]|$)/, home))]
      : [path.join(home, '.kimi-code'), path.join(home, '.kimi')];
    const credentials: unknown[] = [];
    for (const root of roots) {
      try {
        const raw = await fs.readFile(path.join(root, 'credentials', 'kimi-code.json'), 'utf-8');
        credentials.push(JSON.parse(raw));
      } catch {
        // Missing, partially written or unreadable credentials must not block other sources.
      }
    }
    return credentials;
  }

  async read(): Promise<CachedData | null> {
    try {
      const raw = await fs.readFile(this.cacheFile, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed.schema !== SCHEMA || parsed.version !== CURRENT_VERSION) {
        return null;
      }
      return parsed.data;
    } catch {
      return null;
    }
  }

  private async atomicWriteJson(file: string, payload: unknown): Promise<void> {
    const tmp = `${file}.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(tmp, JSON.stringify(payload, null, 2));
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await fs.rename(tmp, file);
          return;
        } catch (err: any) {
          if ((err?.code === 'EPERM' || err?.code === 'EBUSY') && attempt < 2) {
            await new Promise(resolve => setTimeout(resolve, 30 * (attempt + 1)));
            continue;
          }
          throw err;
        }
      }
    } catch {
      try { await fs.unlink(tmp); } catch { /* ignore cleanup errors */ }
    }
  }

  async write(data: CachedData): Promise<void> {
    const payload = {
      version: CURRENT_VERSION,
      schema: SCHEMA,
      writtenAt: new Date().toISOString(),
      data,
    };
    await this.atomicWriteJson(this.cacheFile, payload);
  }

  async clear(): Promise<void> {
    try { await fs.unlink(this.cacheFile); } catch { /* ignore */ }
  }

  async readWindowAnchors(providerId?: string): Promise<WindowAnchorData | null> {
    const resolvedProvider = providerId ?? this.providerId ?? 'codex';
    try {
      const raw = await fs.readFile(this.windowAnchorFile(resolvedProvider), 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed.schema !== WINDOW_ANCHOR_SCHEMA || parsed.version !== WINDOW_ANCHOR_VERSION) {
        return null;
      }
      const anchors = validateWindowAnchors(parsed.data, resolvedProvider);
      return anchors ? { ...anchors, source: 'disk' } : null;
    } catch {
      return null;
    }
  }

  async writeWindowAnchors(providerId: string, data: WindowAnchorData): Promise<void> {
    const validated = validateWindowAnchors(data, providerId);
    if (!validated) return;
    const anchors = { ...validated };
    try {
      const existing = await this.readWindowAnchors(providerId);
      if (existing && existing.providerId === providerId
        && Math.abs(existing.window7dResetAtMs - anchors.window7dResetAtMs) <= 60_000
        && existing.window7dStartMs > anchors.window7dStartMs) {
        anchors.window7dStartMs = existing.window7dStartMs;
      }
    } catch { /* Proceed with the caller's validated anchors if disk read fails. */ }
    const payload = {
      version: WINDOW_ANCHOR_VERSION,
      schema: WINDOW_ANCHOR_SCHEMA,
      writtenAt: new Date().toISOString(),
      data: anchors,
    };
    await this.atomicWriteJson(this.windowAnchorFile(providerId), payload);
  }
}
