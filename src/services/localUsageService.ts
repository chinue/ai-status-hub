// DESIGN: v2-local-estimation-design.md#autodl-本地统计
// AGENTS: err->try-catch | retention->dataRetentionDays | disk-OK

import { UsageEntry } from '../types';
import { deepseekCalendarWindows, isCodexOfficialModel, isGpt56SolPromotion, isVolcenginePeak, claudeLogProvider, parseClineSessionUsage, resolveLocalWindowStart, usesDailyCostWindows } from '../calc';
import * as fs from 'fs/promises';
import { createReadStream, watch, FSWatcher } from 'fs';
import { createHash } from 'crypto';
import * as os from 'os';
import * as path from 'path';
import { log } from '../utils';
import { ConfigService } from '../config';
import { IProvider, UnifiedUsageEntry, TokenPricing, RateLimits } from '../providers/base/types';
import { CacheService, SharedLocalUsage } from './cacheService';

export interface LocalAggregatedUsage {
  tokensToday: number;
  tokensOutToday: number;
  tokensCacheReadToday: number;
  tokensCacheCreateToday: number;
  costToday: number;
  requestsToday: number;
  tokensIn5h: number;
  tokensOut5h: number;
  tokensCacheRead5h: number;
  tokensCacheCreate5h: number;
  requests5h: number;
  tokensIn7d: number;
  tokensOut7d: number;
  tokensCacheRead7d: number;
  tokensCacheCreate7d: number;
  cost7d: number;
  requests7d: number;
  cost5h: number;
  officialCost5h: number;
  tokensThisCycle: number;
  tokensOutThisCycle: number;
  tokensCacheReadThisCycle: number;
  tokensCacheCreateThisCycle: number;
  costThisCycle: number;
  officialCostThisCycle: number;
  requestsThisCycle: number;
  entries: UsageEntry[];
}

export interface LocalFileIndex {
  scan(): Promise<string[]>;
  invalidate(): void;
  dispose(): void;
}

interface LocalUsageOptions {
  cycleStartMs?: number;
  weeklyStartMs?: number;
  weeklyResetAtMs?: number;
  windowResetAtMs?: number;
  dataRetentionDays?: number;
  force?: boolean;
}

export class LocalUsageService {
  /** Watch topology changes; content polling remains with the parsers. No per-directory watchers. */
  static createFileIndex(roots: string[], matches: string | ((name: string) => boolean), maxDepth = 6,
    descend?: (dir: string, name: string) => boolean): LocalFileIndex {
    const directories = [...new Set(roots.map(root => path.resolve(root)))];
    const watchers = new Map<string, FSWatcher>();
    let files: string[] | undefined, lastScan = 0, generation = 0, scannedGeneration = -1;
    const invalidate = () => { generation++; };
    const close = (watcher: FSWatcher) => { try { watcher.close(); } catch { /* Optional log root. */ } };
    const attach = () => {
      // Other platforms may emulate recursion with thousands of individual watchers.
      if (process.platform !== 'win32' && process.platform !== 'darwin') return;
      for (const root of directories) {
        if (watchers.has(root)) continue;
        try {
          const watcher = watch(root, { recursive: true, persistent: false }, (event, filename) => {
            if (watchers.get(root) !== watcher) return;
            if (event === 'rename' || filename == null) {
              if (typeof filename === 'string' && descend) {
                const segs = filename.split(/[\\/]+/).filter(Boolean);
                let curDir = root;
                let relevant = true;
                for (let i = 0; i < segs.length - 1; i++) {
                  if (i >= maxDepth || !descend(curDir, segs[i])) {
                    relevant = false;
                    break;
                  }
                  curDir = path.join(curDir, segs[i]);
                }
                if (!relevant) return;
              }
              // Reopen after rediscovery: renamed/deleted roots can leave native handles unusable.
              watchers.delete(root); invalidate(); close(watcher);
            }
          });
          watchers.set(root, watcher);
          const remove = () => {
            if (watchers.get(root) !== watcher) return;
            watchers.delete(root); invalidate(); close(watcher);
          };
          watcher.on('error', remove);
          watcher.on('close', remove);
          watcher.unref();
        } catch { /* Missing roots / unsupported recursive watching use periodic discovery. */ }
      }
    };
    const walk = async (dir: string, depth: number, result: string[], visited: Set<string>): Promise<void> => {
      if (depth > maxDepth || visited.has(dir)) return;
      visited.add(dir);
      try {
        const items = await fs.readdir(dir, { withFileTypes: true });
        for (const item of items) {
          const full = path.join(dir, item.name);
          if (item.isDirectory() && (!descend || descend(dir, item.name))) await walk(full, depth + 1, result, visited);
          else if (item.isFile() && (typeof matches === 'string' ? item.name === matches : matches(item.name))) result.push(full);
        }
      } catch { /* Missing/unreadable directories must not disable other roots. */ }
    };
    return {
      async scan() {
        const now = Date.now();
        const interval = watchers.size === directories.length ? 60_000 : 30_000;
        if (files && generation === scannedGeneration && now >= lastScan && now - lastScan < interval) return files;
        attach();
        const version = generation;
        const result: string[] = [];
        const visited = new Set<string>();
        for (const root of directories) await walk(root, 0, result, visited);
        files = result; lastScan = now; scannedGeneration = version;
        return result;
      },
      invalidate,
      dispose() {
        const active = [...watchers.values()]; watchers.clear();
        for (const watcher of active) close(watcher);
        files = undefined; invalidate();
      },
    };
  }

  /** Verify the old prefix and boundary before resuming an append-only log. */
  static async jsonlFileStat(file: string): Promise<import('fs').Stats | null | undefined> {
    try { return await fs.stat(file); }
    catch (err) {
      return ['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '') ? null : undefined;
    }
  }

  static async jsonlCheckpoint(file: string, size: number): Promise<string | null> {
    let handle: fs.FileHandle | undefined;
    try {
      handle = await fs.open(file, 'r');
      const hash = createHash('sha256');
      const buffer = Buffer.alloc(128);
      for (const start of [0, Math.max(0, size - buffer.length)]) {
        const length = Math.min(buffer.length, size - start);
        const read = await handle.read(buffer, 0, length, start);
        if (read.bytesRead !== length) return null;
        hash.update(buffer.subarray(0, length));
      }
      return hash.digest('hex');
    } catch { return null; }
    finally { try { await handle?.close(); } catch { /* Optional log file. */ } }
  }

  /** Keep chat/tool payloads off the heap; cap a single JSONL record at 8 MiB. */
  static async readJsonl(filePath: string, onLine?: (line: string) => void, maxLineBytes = 8 * 1024 * 1024,
    range?: { start: number; end?: number }):
    Promise<{ fingerprint: string; lineCount: number; skippedLines: number; endsWithNewline: boolean } | null> {
    let stream: ReturnType<typeof createReadStream> | undefined;
    try {
      stream = createReadStream(filePath, { highWaterMark: 64 * 1024, ...range });
      const hash = createHash('md5');
      let endsWithNewline = false;
      let parts: Buffer[] = [], bytes = 0, dropping = false, lineCount = 0, skippedLines = 0;
      const finishLine = () => {
        lineCount++;
        if (dropping) skippedLines++;
        else {
          const buffer = Buffer.concat(parts, bytes);
          const end = buffer.length && buffer[buffer.length - 1] === 13 ? buffer.length - 1 : buffer.length;
          onLine?.(buffer.toString('utf8', 0, end));
        }
        parts = []; bytes = 0; dropping = false;
      };
      for await (const chunk of stream) {
        const buffer = chunk as Buffer;
        endsWithNewline = buffer[buffer.length - 1] === 10;
        hash.update(buffer);
        if (!onLine) continue; // Fingerprint-only pass never decodes or buffers records.
        let start = 0;
        while (start < buffer.length) {
          const newline = buffer.indexOf(10, start);
          const end = newline < 0 ? buffer.length : newline;
          const length = end - start;
          if (!dropping) {
            if (bytes + length > maxLineBytes) { dropping = true; parts = []; bytes = 0; }
            else { parts.push(buffer.subarray(start, end)); bytes += length; }
          }
          if (newline >= 0) finishLine();
          start = end + 1;
        }
      }
      if (onLine && (bytes > 0 || dropping)) finishLine();
      if (skippedLines) log(`Local JSONL: skipped ${skippedLines} oversized records (limit ${maxLineBytes} bytes).`);
      return { fingerprint: hash.digest('hex').slice(0, 16), lineCount, skippedLines, endsWithNewline };
    } catch { return null; }
    finally { stream?.destroy(); }
  }

  private static instance: LocalUsageService;
  private aggregate: LocalAggregatedUsage | null = null;
  private provider: IProvider | undefined;
  private pricedEntries = new WeakMap<UnifiedUsageEntry, UsageEntry>();
  private pricingSignature = '';
  private previousOrder: UsageEntry[] = [];
  private sortedEntries: UsageEntry[] = [];
  private sharedUsage?: SharedLocalUsage;
  private sharedUsageAt = 0;
  private lastUsageOptions?: LocalUsageOptions;
  private refreshShared = false;
  private forceScan = false;
  private clineStates = new Map<string, { signature: string; entries: UnifiedUsageEntry[] }>();
  private readonly clineIndex: LocalFileIndex;
  private lifecycleVersion = 0;

  constructor(private readonly clineRoots = LocalUsageService.defaultClineRoots(), private readonly sharedCache?: CacheService) {
    this.clineIndex = LocalUsageService.createFileIndex(clineRoots,
      name => name === 'ui_messages.json' || name.endsWith('.messages.json'), 7,
      (dir, name) => !['node_modules', '.git', 'checkpoints'].includes(name)
        && (path.basename(dir) !== 'globalStorage' || name === 'saoudrizwan.claude-dev'));
  }

  private static defaultClineRoots(): string[] {
    const home = os.homedir();
    const config = process.platform === 'win32' ? process.env.APPDATA || path.join(home, 'AppData', 'Roaming')
      : process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support')
        : process.env.XDG_CONFIG_HOME || path.join(home, '.config');
    const editorUsers = [path.join(home, '.vscode-server', 'data', 'User'),
      ...['Code', 'Code - Insiders', 'VSCodium', 'Cursor'].map(app => path.join(config, app, 'User'))];
    return [path.join(home, '.cline', 'data', 'tasks'), path.join(home, '.cline', 'tasks'),
      path.join(home, '.cline', 'data', 'sessions'), path.join(home, '.cline', 'sessions'),
      ...editorUsers.flatMap(user => [path.join(user, 'globalStorage', 'saoudrizwan.claude-dev'), path.join(user, 'profiles')])];
  }

  /** Cline disk access stays in LocalUsageService; provider parsers keep their native formats. */
  private async scanClineUsage(): Promise<UnifiedUsageEntry[]> {
    if (this.provider?.id !== 'kimi' && this.provider?.id !== 'glm') return [];
    const entries: UnifiedUsageEntry[] = [];
    const currentFiles = new Set<string>();
    const cachedRead = async (file: string, extra: string | undefined,
      read: () => Promise<UnifiedUsageEntry[]>): Promise<UnifiedUsageEntry[]> => {
      currentFiles.add(file);
      const existing = this.clineStates.get(file);
      try {
        const stamp = async (name: string) => {
          try { const s = await fs.stat(name); return `${s.mtimeMs}:${s.ctimeMs}:${s.size}:${s.ino}`; }
          catch (err) { return ['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '') ? 'missing' : null; }
        };
        const fileStamp = await stamp(file);
        if (fileStamp === null) return existing?.entries ?? [];
        if (fileStamp === 'missing') { this.clineStates.delete(file); return []; }
        const extraStamp = extra ? await stamp(extra) : '';
        if (extraStamp === null) return existing?.entries ?? [];
        const signature = fileStamp + (extra ? ':' + extraStamp : '');
        if (existing?.signature === signature) return existing.entries;
        const parsed = await read();
        this.clineStates.set(file, { signature, entries: parsed });
        return parsed;
      } catch { return []; }
    };
    const readTask = async (dir: string): Promise<UnifiedUsageEntry[]> => {
      const taskEntries: UnifiedUsageEntry[] = [];
      let models: Array<{ ts: number; model_id: string }> = [];
      try {
        const metadata = JSON.parse(await fs.readFile(path.join(dir, 'task_metadata.json'), 'utf8'));
        if (Array.isArray(metadata?.model_usage)) {
          models = metadata.model_usage.filter((m: any) => Number.isFinite(m?.ts) && typeof m?.model_id === 'string')
            .sort((a: any, b: any) => a.ts - b.ts);
        }
      } catch { /* Newer messages carry modelInfo directly. */ }
      try {
        const messages = JSON.parse(await fs.readFile(path.join(dir, 'ui_messages.json'), 'utf8'));
        if (!Array.isArray(messages)) return [];
        for (const message of messages) {
          try {
            if (message?.say !== 'api_req_started' || message.partial || !Number.isFinite(message.ts)) continue;
            const usage = JSON.parse(message.text);
            const history = models.filter(m => m.ts <= message.ts);
            const model = message.modelInfo?.modelId ?? usage?.model ?? usage?.modelId ?? history[history.length - 1]?.model_id;
            if (typeof model !== 'string' || claudeLogProvider(model) !== this.provider?.id) continue;
            const count = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
            const inputOther = count(usage.tokensIn);
            const output = count(usage.tokensOut);
            const inputCacheRead = count(usage.cacheReads);
            const inputCacheCreation = count(usage.cacheWrites);
            if (inputOther + output + inputCacheRead + inputCacheCreation === 0) continue;
            taskEntries.push({ timestamp: message.ts, model, inputOther, output, inputCacheRead, inputCacheCreation,
              cost: 0, messageId: `cline:${path.basename(dir)}:${message.ts}` });
          } catch { /* Skip malformed individual requests, retaining other task usage. */ }
        }
      } catch { return []; }
      return taskEntries;
    };
    for (const file of await this.clineIndex.scan()) {
      const dir = path.dirname(file), name = path.basename(file);
      if (name === 'ui_messages.json') {
        entries.push(...await cachedRead(file, path.join(dir, 'task_metadata.json'), () => readTask(dir)));
      } else {
        entries.push(...await cachedRead(file, undefined, async () => {
          const session = JSON.parse(await fs.readFile(file, 'utf8'));
          return parseClineSessionUsage(session, name.slice(0, -'.messages.json'.length))
            .filter(entry => claudeLogProvider(entry.model) === this.provider?.id);
        }));
      }
    }
    for (const file of this.clineStates.keys()) if (!currentFiles.has(file)) this.clineStates.delete(file);
    return entries;
  }

  static getInstance(): LocalUsageService {
    if (!LocalUsageService.instance) { LocalUsageService.instance = new LocalUsageService(); }
    return LocalUsageService.instance;
  }

  setProvider(provider: IProvider): void {
    if (this.provider !== provider) this.dispose();
    this.invalidate();
    this.provider = provider;
  }

  async getLocalUsage(opts?: LocalUsageOptions): Promise<LocalAggregatedUsage> {
    // Quota fallback retains the same scan scope without repeating a one-shot forced reparse.
    this.lastUsageOptions = { ...opts, force: undefined };
    const version = this.lifecycleVersion;
    const parser = this.provider?.localUsage;
    try {
      this.aggregate = await this.aggregateFromProvider(opts);
      return this.aggregate;
    } finally {
      // A pending parser can start another discovery phase after dispose() has run.
      if (version !== this.lifecycleVersion) {
        this.clineIndex.dispose();
        parser?.dispose?.();
      }
    }
  }

  async getRawEntries(): Promise<UsageEntry[]> {
    const usage = await this.getLocalUsage();
    return usage.entries;
  }

  async getRateLimits(): Promise<RateLimits | null> {
    if (!this.provider) return null;
    if (this.sharedCache) {
      // A long API request may outlive the local snapshot collected at tick start.
      const now = Date.now();
      if (!this.sharedUsage || now < this.sharedUsageAt
        || now - this.sharedUsageAt >= ConfigService.getInstance().shortRefreshIntervalSeconds * 1000) await this.getLocalUsage(this.lastUsageOptions);
      return this.sharedUsage?.rateLimits ?? null;
    }
    return this.provider.localUsage.getRateLimits();
  }

  invalidate(): void {
    this.clineIndex.invalidate();
    this.forceScan = !!this.provider;
    this.provider?.localUsage.invalidate();
    this.aggregate = null;
    this.sharedUsage = undefined;
    this.sharedUsageAt = 0;
    this.lastUsageOptions = undefined;
    this.pricedEntries = new WeakMap();
    this.previousOrder = [];
    this.sortedEntries = [];
    this.clineStates.clear();
  }

  /** Bypass shared freshness for an explicit refresh, retaining incremental parser state. */
  refresh(): void {
    this.refreshShared = true;
    this.clineIndex.invalidate();
    this.provider?.localUsage.refresh?.();
  }

  dispose(): void {
    this.lifecycleVersion++;
    this.clineIndex.dispose();
    this.provider?.localUsage.dispose?.();
  }

  private async aggregateFromProvider(opts?: LocalUsageOptions): Promise<LocalAggregatedUsage> {
    const empty: LocalAggregatedUsage = {
      tokensToday: 0, tokensOutToday: 0, tokensCacheReadToday: 0, tokensCacheCreateToday: 0,
      costToday: 0, requestsToday: 0,
      tokensIn5h: 0, tokensOut5h: 0, tokensCacheRead5h: 0, tokensCacheCreate5h: 0,
      requests5h: 0,
      tokensIn7d: 0, tokensOut7d: 0, tokensCacheRead7d: 0, tokensCacheCreate7d: 0,
      cost7d: 0, requests7d: 0,
      cost5h: 0, officialCost5h: 0,
      tokensThisCycle: 0, tokensOutThisCycle: 0, tokensCacheReadThisCycle: 0, tokensCacheCreateThisCycle: 0,
      costThisCycle: 0, officialCostThisCycle: 0, requestsThisCycle: 0,
      entries: [],
    };

    if (!this.provider) {
      return empty;
    }

    let unifiedEntries: UnifiedUsageEntry[];
    const force = opts?.force || this.forceScan;
    const fresh = this.refreshShared;
    this.forceScan = false;
    this.refreshShared = false;
    try {
      const collect = async (): Promise<SharedLocalUsage> => ({
        entries: (await this.provider!.localUsage.scanSessions({ ...opts, force })).concat(await this.scanClineUsage()),
        rateLimits: this.sharedCache ? await this.provider!.localUsage.getRateLimits() : null,
      });
      if (this.sharedCache) {
        const cfg = ConfigService.getInstance();
        // Ignore snapshots from windows missing wzopt-ds41 AutoDL routing or DeepSeek Harness (~/.dsh) logs.
        const version = this.provider.id === 'deepseek'
          ? 'local-usage-v7' : this.provider.id === 'autodl'
            ? 'local-usage-v6' : this.provider.id === 'codex'
              ? JSON.stringify(['codex-v4', ...cfg.codexThirdPartyModels]) : 'local-usage-v3';
        const key = JSON.stringify([version, this.provider.id, this.clineRoots, opts?.dataRetentionDays ?? 365,
          cfg.claudeLogSessionProviders, cfg.claudeLogModelProviders, cfg.claudeLogGlmVolcengineCutover]);
        this.sharedUsage = await this.sharedCache.collectLocalUsage(key, collect,
          force || fresh ? 0 : cfg.shortRefreshIntervalSeconds * 1000);
        this.sharedUsageAt = Date.now();
        unifiedEntries = this.sharedUsage.entries;
      } else unifiedEntries = (await collect()).entries;
    } catch (err) {
      this.refreshShared = true;
      log(`Local usage scan error: ${(err as Error).message}`);
      unifiedEntries = this.sharedUsage?.entries ?? [];
    }

    const now = Date.now();
    const retentionDays = opts?.dataRetentionDays ?? 365;
    const retentionStart = now - retentionDays * 24 * 3600 * 1000;
    const calendar = usesDailyCostWindows(this.provider.id) ? deepseekCalendarWindows(now) : undefined;
    const todayStart = calendar?.dayStart ?? new Date().setHours(0, 0, 0, 0);
    const day24hAgo = now - 24 * 3600 * 1000;
    // GLM credits recover per request after five hours, not as a fixed reset bucket.
    const isGemini = this.provider.id === 'gemini';
    const window5hStart = calendar ? calendar.dayStart : this.provider.id === 'glm' ? now - 5 * 3600 * 1000
      : isGemini ? resolveLocalWindowStart(opts?.windowResetAtMs, 5 * 3600 * 1000, now)
        : opts?.windowResetAtMs ? opts.windowResetAtMs - 5 * 3600 * 1000 : day24hAgo;
    const window7dStart = calendar?.weekStart ?? opts?.weeklyStartMs
      ?? (isGemini
        ? resolveLocalWindowStart(opts?.weeklyResetAtMs, 7 * 24 * 3600 * 1000, now)
        : ((opts?.weeklyResetAtMs || now) - 7 * 24 * 3600 * 1000));
    const cycleStart = opts?.cycleStartMs ?? window7dStart;

    const entries: UsageEntry[] = [];
    const seenMessageIds = new Set<string>();
    const config = ConfigService.getInstance();
    const pricingSignature = config.localUsagePricingSignature;
    if (pricingSignature !== this.pricingSignature) {
      this.pricedEntries = new WeakMap();
      this.pricingSignature = pricingSignature;
    }
    const excluded = this.provider.id === 'codex' ? config.codexThirdPartyModels : undefined;
    const prices = new Map<string, TokenPricing>();

    for (const entry of unifiedEntries) {
      // Deduplicate by messageId
      if (entry.messageId) {
        if (seenMessageIds.has(entry.messageId)) continue;
        seenMessageIds.add(entry.messageId);
      }

      // Discard entries older than retention period or bogus future/microsecond timestamps.
      if (!Number.isFinite(entry.timestamp) || entry.timestamp < retentionStart
        || entry.timestamp > (calendar ? now : now + 5 * 60_000)) continue;

      // Calculate cost using provider pricing
      let usageEntry = this.pricedEntries.get(entry);
      if (!usageEntry) {
        const model = entry.model ?? this.provider.pricing.defaultModelName;
        // DeepSeek and AutoDL use per-date exceptions to their peak rates.
        const timeKey = calendar ? `${Math.floor((entry.timestamp + 8 * 3600000) / 86400000)}:${isVolcenginePeak(entry.timestamp)}`
          : this.provider.id === 'volcengine' ? String(isVolcenginePeak(entry.timestamp))
          : this.provider.id === 'codex' && isGpt56SolPromotion(entry.timestamp) ? 'promo' : '';
        const priceKey = `${model}:${timeKey}`;
        let pricing = prices.get(priceKey);
        if (!pricing) { pricing = this.provider.pricing.getPricing(model, entry.timestamp); prices.set(priceKey, pricing); }
        const cost = this.provider.pricing.calculateCost(entry, pricing);
        usageEntry = {
          timestamp: entry.timestamp,
          inputOther: entry.inputOther,
          output: entry.output,
          inputCacheRead: entry.inputCacheRead,
          inputCacheCreation: entry.inputCacheCreation,
          cost,
          messageId: entry.messageId,
          model: entry.model,
        };
        this.pricedEntries.set(entry, usageEntry);
      }
      const cost = usageEntry.cost;

      entries.push(usageEntry);

      // Aggregate by time windows
      const ts = entry.timestamp;
      const officialCost = this.provider.id !== 'codex' || isCodexOfficialModel(entry.model, excluded);
      if (ts >= todayStart) {
        empty.tokensToday += entry.inputOther;
        empty.tokensOutToday += entry.output;
        empty.tokensCacheReadToday += entry.inputCacheRead;
        empty.tokensCacheCreateToday += entry.inputCacheCreation;
        empty.costToday += cost;
        empty.requestsToday++;
      }
      if (ts >= window5hStart) {
        empty.tokensIn5h += entry.inputOther;
        empty.tokensOut5h += entry.output;
        empty.tokensCacheRead5h += entry.inputCacheRead;
        empty.tokensCacheCreate5h += entry.inputCacheCreation;
        empty.cost5h += cost;
        if (officialCost) empty.officialCost5h += cost;
        empty.requests5h++;
      }
      if (ts >= window7dStart) {
        empty.tokensIn7d += entry.inputOther;
        empty.tokensOut7d += entry.output;
        empty.tokensCacheRead7d += entry.inputCacheRead;
        empty.tokensCacheCreate7d += entry.inputCacheCreation;
        empty.cost7d += cost;
        empty.requests7d++;
      }
      if (ts >= cycleStart) {
        empty.tokensThisCycle += entry.inputOther;
        empty.tokensOutThisCycle += entry.output;
        empty.tokensCacheReadThisCycle += entry.inputCacheRead;
        empty.tokensCacheCreateThisCycle += entry.inputCacheCreation;
        empty.costThisCycle += cost;
        if (officialCost) empty.officialCostThisCycle += cost;
        empty.requestsThisCycle++;
      }
    }

    if (entries.length !== this.previousOrder.length || entries.some((entry, i) => entry !== this.previousOrder[i])) {
      this.previousOrder = entries.slice();
      this.sortedEntries = entries.sort((a, b) => a.timestamp - b.timestamp);
    }
    empty.entries = this.sortedEntries;
    return empty;
  }
}
