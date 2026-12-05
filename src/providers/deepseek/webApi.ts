// DESIGN: v2-provider-abstraction.md#deepseek-web-billing
import fetch from 'node-fetch';
import { Agent } from 'https';
import { DeepseekBilling, DeepseekCostCurveResult } from '../../types';
import { parseDeepseekCostCurve, parseDeepseekWebSummary, parseDeepseekRecharge } from '../../calc';
import { makeT } from '../../i18n';
import { ConfigService } from '../../config';

export class DeepseekWebApi {
  private static instance?: DeepseekWebApi;
  static getInstance(): DeepseekWebApi {
    return this.instance ??= new DeepseekWebApi();
  }
  constructor(private readonly fetcher: typeof fetch = fetch) {}
  private readonly costCache = new Map<string, { expiresAt: number; result: DeepseekCostCurveResult }>();
  private readonly costPending = new Map<string, Promise<DeepseekCostCurveResult>>();

  invalidateCostCache(): void {
    this.costCache.clear();
  }

  /** Independent of balance polling: cache and coalesce only this website request. */
  async fetchCostCurve(token: string, currency: 'CNY' | 'USD', startMs: number, endMs: number): Promise<DeepseekCostCurveResult> {
    if (!token) return { status: 'missing' };
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs || endMs - startMs > 7 * 86400000
      || startMs % 1000 !== 0 || endMs % 1000 !== 0) return { status: 'error' };
    const key = JSON.stringify([token, currency, startMs, endMs]);
    const cached = this.costCache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.result;
    const pending = this.costPending.get(key);
    if (pending) return pending;
    const request = this.readCostCurve(token, currency, startMs, endMs);
    this.costPending.set(key, request);
    try {
      const result = await request;
      if (this.costCache.size >= 16) this.costCache.delete(this.costCache.keys().next().value!);
      this.costCache.set(key, { expiresAt: Date.now() + (result.status === 'ready' || result.status === 'empty' ? 60000 : 30000), result });
      return result;
    } finally { this.costPending.delete(key); }
  }

  private async readCostCurve(token: string, currency: 'CNY' | 'USD', startMs: number, endMs: number): Promise<DeepseekCostCurveResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let agent: Agent | undefined;
    try {
      agent = new Agent({ rejectUnauthorized: true });
      const query = new URLSearchParams({ start: String(startMs / 1000), end: String(endMs / 1000), tz: '28800' });
      const response = await this.fetcher('https://platform.deepseek.com/api/v0/usage/by_api_key/cost?' + query, {
        method: 'GET', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'x-client-platform': 'web' },
        redirect: 'error', agent, signal: controller.signal,
      });
      if (response.status === 401 || response.status === 403) return { status: 'auth' };
      if (!response.ok) return { status: 'error' };
      const raw = await response.json();
      if ([40002, 40003, 401, 403].includes(raw?.code) || [40002, 40003, 401, 403].includes(raw?.data?.biz_code)) return { status: 'auth' };
      const fetchedAt = Date.now();
      const data = parseDeepseekCostCurve(raw, currency, startMs, endMs, fetchedAt);
      return data ? { status: data.points.length ? 'ready' : 'empty', ...data, fetchedAt } : { status: 'error' };
    } catch { return { status: 'error' }; }
    finally { clearTimeout(timer); agent?.destroy(); }
  }

  async fetchBilling(token: string, currency: 'CNY' | 'USD', summaryOnly = false): Promise<{ ok: boolean; data?: DeepseekBilling; error?: string }> {
    const t = makeT(ConfigService.getInstance().effectiveLanguage);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    let agent: Agent | undefined;
    try {
      agent = new Agent({ rejectUnauthorized: true });
      const read = async (path: string): Promise<unknown> => {
        try {
          const response = await this.fetcher('https://platform.deepseek.com' + path, {
            method: 'GET', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            redirect: 'error', agent, signal: controller.signal,
          });
          return response.ok ? await response.json() : null;
        } catch { return null; }
      };
      const [summary, invoices] = await Promise.all([read('/api/v0/users/get_user_summary'), summaryOnly ? Promise.resolve(null) : read('/auth-api/v0/users/get_all_invoice')]);
      const data = parseDeepseekWebSummary(summary, currency);
      if (!data) return { ok: false, error: t('deepseek.webQueryFailed') };
      if (summaryOnly) return { ok: true, data };
      const recharge = parseDeepseekRecharge(invoices, currency);
      if (recharge) Object.assign(data, recharge);
      return { ok: true, data, error: recharge ? undefined : t('deepseek.webRechargeMissing') };
    } catch { return { ok: false, error: t('deepseek.webQueryFailed') }; }
    finally { clearTimeout(timer); agent?.destroy(); }
  }
}
