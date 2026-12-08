// DESIGN: v2-provider-abstraction.md#autodl-website
import fetch from 'node-fetch';
import { Agent } from 'https';
import { AutoDLBalanceResult, DeepseekCostCurveResult } from '../../types';
import { formatAutoDLDateTime, parseAutoDLBalance, parseAutoDLCostCurve, websiteCostTotal } from '../../calc';

type QueryResult = { status: 'ready'; data: unknown } | { status: 'auth' | 'error' };
type CachedRequest<T> = { expiresAt: number; result: Promise<T> };
const HOST = 'https://www.autodl.art/api/v1/mllm';
const DAY = 86400000;

export class AutoDLWebApi {
  private static instance?: AutoDLWebApi;

  static getInstance(): AutoDLWebApi {
    return this.instance ??= new AutoDLWebApi();
  }

  constructor(private readonly fetcher: typeof fetch = fetch) {}

  private readonly balances = new Map<string, CachedRequest<AutoDLBalanceResult>>();
  private readonly costs = new Map<string, CachedRequest<DeepseekCostCurveResult>>();

  invalidateCache(): void {
    this.balances.clear();
    this.costs.clear();
  }

  async fetchBalance(token: string, force = false): Promise<AutoDLBalanceResult> {
    if (!token) return { status: 'missing' };
    if (force) this.balances.delete(token);
    return this.cached(this.balances, token, async () => {
      const response = await this.read('/user/info', token);
      return response.status === 'ready' ? parseAutoDLBalance(response.data) : response;
    });
  }

  async fetchCostCurve(token: string, startMs: number, endMs: number): Promise<DeepseekCostCurveResult> {
    return this.fetchCurve(token, startMs, endMs, 7);
  }

  async fetchRecentSpend(token: string, dayStartMs: number): Promise<number | undefined> {
    const result = await this.fetchCurve(token, dayStartMs - 29 * DAY, dayStartMs + DAY, 30);
    return websiteCostTotal(result);
  }

  private async fetchCurve(token: string, startMs: number, endMs: number, maxDays: number): Promise<DeepseekCostCurveResult> {
    if (!token) return { status: 'missing' };
    if (![startMs, endMs].every(ms => Number.isSafeInteger(ms) && ms % 60000 === 0 && Math.abs(ms) < 8e15)
      || endMs <= startMs || endMs - startMs > maxDays * DAY) return { status: 'error' };
    const key = JSON.stringify([token, startMs, endMs]);
    return this.cached(this.costs, key, async () => {
      const response = await this.read('/dashboard/assets_data', token, {
        start_time: formatAutoDLDateTime(startMs), end_time: formatAutoDLDateTime(endMs),
      });
      if (response.status !== 'ready') return response;
      const bucketSeconds = endMs - startMs > DAY ? 86400 : 3600;
      const fetchedAt = Date.now();
      const points = parseAutoDLCostCurve(response.data, startMs, endMs, bucketSeconds, fetchedAt);
      return points ? { status: 'ready', points, bucketSeconds, fetchedAt } : { status: 'error' };
    });
  }

  private cached<T extends { status: string }>(
    cache: Map<string, CachedRequest<T>>, key: string, read: () => Promise<T>,
  ): Promise<T> {
    const cached = cache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.result;
    cache.delete(key);
    if (cache.size >= 16) cache.delete(cache.keys().next().value!);
    const entry: CachedRequest<T> = {
      expiresAt: Infinity,
      result: read().then(result => {
        entry.expiresAt = Date.now() + (result.status === 'ready' ? 60000 : 30000);
        return result;
      }),
    };
    cache.set(key, entry);
    return entry.result;
  }

  private async read(path: '/user/info' | '/dashboard/assets_data', token: string,
    period?: { start_time: string; end_time: string }): Promise<QueryResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let agent: Agent | undefined;
    try {
      const agentOptions = { rejectUnauthorized: true, proxyEnv: process.env };
      agent = new Agent(agentOptions);
      const response = await this.fetcher(HOST + path, {
        method: period ? 'POST' : 'GET',
        headers: { Authorization: token, Accept: 'application/json', ...(period ? { 'Content-Type': 'application/json' } : {}) },
        body: period ? JSON.stringify(period) : undefined,
        redirect: 'error', agent, signal: controller.signal,
      });
      if (response.status === 401 || response.status === 403) return { status: 'auth' };
      if (!response.ok) return { status: 'error' };
      const raw = await response.json() as { code?: unknown; data?: unknown } | null;
      if (raw?.code === 'AuthorizeFailed') return { status: 'auth' };
      return raw?.code === 'Success' ? { status: 'ready', data: raw.data } : { status: 'error' };
    } catch { return { status: 'error' }; }
    finally { clearTimeout(timer); agent?.destroy(); }
  }
}
