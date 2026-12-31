// DESIGN: v2-dashboard-design.md#deepseek-official-cost-curve
// AGENTS: fmt->calc.ts | err->try-catch | i18n->makeT() | no-disk-IO
import * as vscode from 'vscode';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { CODEX_RESET_URL } from '../providers/codex/reset';
import { ANTIGRAVITY_RESET_URL } from '../providers/gemini/reset';
import { formatCodexReset } from '../calc';
import { Store } from '../store';
import { IAuthProvider } from '../providers/base/types';
import { DeepseekWebApi } from '../providers/deepseek/webApi';
import { AutoDLWebApi } from '../providers/autodl/webApi';
import { ConfigService } from '../config';
import { makeT } from '../i18n';
import { formatDeepseekWebsiteTotal, buildCostCurveGridLines, buildDeepseekPricingBands, deepseekCalendarDate, formatDeepseekCurveTime, deepseekCalendarWindows, formatDeepseekDay, formatCostCurveTitle, calculateHeatmapLayout, formatProviderLogo, formatAccountBalance, formatKimiMonthlyBreakdown, formatDeepseekBilling, buildDeepseekBalanceBilling, collectWeeklyResetTimestamps, formatWindowCostWithBudget, usesKimiMonthlyCurve, resolveKimiMonthlyRange } from '../calc';
import { formatPercent, fmtCurrency, fmtNumber, resolveWeeklyPct, resolveWindowPct, resolveFableWeeklyPct, resolveLocalWindowStart, resolveThirdPartyPct, fmtResetTime, fmtReportedResetTime, resolveResetTime, estimateStateMemory, formatMemorySize, hasQuotaData } from '../calc';
import { formatAutoDLBilling, usesDailyCostWindows } from '../calc';
import { HistoryService } from '../services/historyService';
import {
  AppState, UsageEntry, DashboardMessage, KimiUsageData, DashboardAggregates,
  AutoDLBalanceResult, HeatmapData, CostCurveOptions, TokenPricing, DeepseekCostCurveResult,
} from '../types';
import { listProviders, getProviderInfo, getProvider } from '../providers/registry';

const WINDOW_5H_MS = 5 * 3600 * 1000;
const WINDOW_7D_MS = 7 * 24 * 3600 * 1000;

function buildDashboardCurveOptions(
  historyService: HistoryService,
  state: AppState,
  entries: UsageEntry[],
  window5hStart: number,
  window7dStart: number,
  dailyCosts: boolean,
  now: number,
): CostCurveOptions {
  const isKimiMonthly = usesKimiMonthlyCurve(state);
  const monthlyRange = isKimiMonthly ? resolveKimiMonthlyRange(state, now) : undefined;
  const curveWindow7dStart = monthlyRange
    ? monthlyRange.startMs
    : (!dailyCosts && state.quota?.has7dLimit !== false && state.windowAnchors?.providerId === state.activeProvider && state.windowAnchors.window7dResetAtMs > now
      ? Math.round(state.windowAnchors.window7dResetAtMs - WINDOW_7D_MS)
      : window7dStart);
  return historyService.buildCostCurveOptions(entries, {
    window5hStartMs: window5hStart,
    window7dStartMs: curveWindow7dStart,
    calendarDays: dailyCosts,
    monthlyMode: isKimiMonthly,
    monthlyEndMs: monthlyRange?.endMs,
  });
}

export class DashboardPanel {
  private static instance: DashboardPanel | undefined;
  private panel: vscode.WebviewPanel;
  private disposables: vscode.Disposable[] = [];
  private nonce: string;
  private historyService = HistoryService.getInstance();

  private unsubscribeStore?: () => void;
  private selectionUpdate = Promise.resolve();
  private readonly deepseekWebApi = DeepseekWebApi.getInstance();
  private curveGeneration = 0;
  private autoDLBalanceRequest = 0;
  private readonly officialRequests = { '5h': 0, '7d': 0 };
  private readonly currentCostRequests = { '5h': 0, '7d': 0 };

  private constructor(private store: Store, private webAuth?: IAuthProvider) {
    this.nonce = crypto.randomBytes(16).toString('hex');
    const config = ConfigService.getInstance();
    const locale = config.effectiveLanguage;
    const i18n = makeT(locale);

    this.panel = vscode.window.createWebviewPanel(
      'aiStatusHubDashboard',
      i18n('dashboard.title'),
      vscode.ViewColumn.Beside,
      { enableScripts: true, retainContextWhenHidden: true }
    );

    this.panel.webview.onDidReceiveMessage(
      (msg) => this.handleMessage(msg),
      undefined,
      this.disposables
    );

    this.bindStore(store, webAuth);

    this.panel.onDidChangeViewState(({ webviewPanel }) => {
      if (webviewPanel.visible) this.sendUpdate(this.store.getState());
    }, undefined, this.disposables);
    this.panel.onDidDispose(() => this.dispose(), undefined, this.disposables);
  }

  private bindStore(store: Store, webAuth?: IAuthProvider): void {
    this.curveGeneration++;
    this.webAuth = webAuth;
    this.unsubscribeStore?.();
    this.store = store;
    const config = ConfigService.getInstance();
    this.panel.webview.html = this.getHtml(this.nonce, config.effectiveLanguage);
    this.unsubscribeStore = store.subscribe(state => this.sendUpdate(state));
  }

  static switchStore(store: Store, webAuth?: IAuthProvider): void {
    if (DashboardPanel.instance) DashboardPanel.instance.bindStore(store, webAuth);
  }

  static updateSelection(): void {
    if (!DashboardPanel.instance) return;
    void DashboardPanel.instance.panel.webview.postMessage({
      type: 'providerSelection', selected: ConfigService.getInstance().statusBarProviders,
    });
  }

  static refreshDeepseekWebsiteCosts(store: Store): void {
    const state = store.getState();
    if (state.activeProvider !== 'deepseek' || state.ui.isPaused) return;
    DeepseekWebApi.getInstance().invalidateCostCache();
    const dashboard = DashboardPanel.instance;
    if (dashboard?.store === store) dashboard.sendUpdate(state);
  }

  static refreshAutoDLWebsite(store: Store): void {
    const state = store.getState();
    if (state.activeProvider !== 'autodl' || state.ui.isPaused) return;
    AutoDLWebApi.getInstance().invalidateCache();
    const dashboard = DashboardPanel.instance;
    if (dashboard?.store === store) dashboard.sendUpdate(state);
  }

  static clearAutoDLWebsite(store: Store): void {
    const dashboard = DashboardPanel.instance;
    if (dashboard?.store !== store) return;
    dashboard.curveGeneration++;
    void dashboard.panel.webview.postMessage({ type: 'autoDLReset' });
  }

  static createOrShow(store: Store, webAuth?: IAuthProvider): void {
    if (DashboardPanel.instance) {
      if (DashboardPanel.instance.store !== store) DashboardPanel.instance.bindStore(store, webAuth);
      DashboardPanel.instance.panel.reveal(DashboardPanel.instance.panel.viewColumn);
      return;
    }
    DashboardPanel.instance = new DashboardPanel(store, webAuth);
  }

  private handleMessage(msg: any): void {
    if (!msg || typeof msg !== 'object') return;
    switch (msg.type) {
      case 'ready':
        this.sendUpdate(this.store.getState());
        break;
      case 'signIn':
        void vscode.commands.executeCommand('aiStatusHub.signIn', this.store.getState().activeProvider);
        break;
      case 'connectDeepseekWeb':
        if (this.store.getState().activeProvider === 'deepseek') void vscode.commands.executeCommand('aiStatusHub.deepseekConnectWeb');
        break;
      case 'connectKimiMembership':
        if (this.store.getState().activeProvider === 'kimi') void vscode.commands.executeCommand('aiStatusHub.kimiConnectMembership');
        break;
      case 'refresh':
        vscode.commands.executeCommand('aiStatusHub.refresh', this.store.getState().activeProvider);
        break;
      case 'toggleMode': {
        const next = ConfigService.getInstance().displayMode === 'percent' ? 'absolute' : 'percent';
        void ConfigService.getInstance().setDisplayMode(next);
        void this.panel.webview.postMessage({ type: 'setDisplayMode', mode: next });
        break;
      }
      case 'toggleLanguage': {
        void this.doToggleLanguage();
        break;
      }
      case 'openSettings':
        void vscode.commands.executeCommand('workbench.action.openSettings', '@ext:kayuii.ai-status-hub');
        break;
      case 'setProvider': {
        if (typeof msg.payload === 'string' && getProviderInfo(msg.payload)) {
          void vscode.commands.executeCommand('aiStatusHub.showDashboard', msg.payload);
        }
        break;
      }
      case 'setStatusBarProvider': {
        if (typeof msg.providerId !== 'string' || !getProviderInfo(msg.providerId) || typeof msg.checked !== 'boolean') break;
        this.selectionUpdate = this.selectionUpdate.then(async () => {
          const config = ConfigService.getInstance();
          const selected = new Set(config.statusBarProviders);
          if (msg.checked) selected.add(msg.providerId);
          else selected.delete(msg.providerId);
          if (await config.setStatusBarProviders([...selected])) {
            await vscode.commands.executeCommand('aiStatusHub.syncStatusBars');
          }
          DashboardPanel.updateSelection();
        }).catch(err => console.error('Provider selection update failed', err));
        break;
      }
      case 'getCostCurveOptions': {
        this.sendCostCurveOptions();
        break;
      }
      case 'getCostCurve': {
        const { window, startMs, endMs } = msg;
        if (!['5h', '7d'].includes(window) || !Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) break;
        this.sendCostCurve(window, startMs, endMs);
        break;
      }
      case 'getHourlyData': {
        const { date } = msg;
        if (!date) break;
        this.sendHourlyData(date);
        break;
      }
      case 'getDailyData': {
        const { month } = msg;
        if (!month) break;
        this.sendDailyData(month);
        break;
      }
      case 'setBudget': {
        const amount = msg.amount;
        if (amount === null || typeof amount === 'number') {
          void ConfigService.getInstance().setWeeklyBudget(typeof amount === 'number' ? amount : null)
            .then(() => vscode.commands.executeCommand('aiStatusHub.refresh'));
        }
        break;
      }
      case 'saveMemoryDetail': {
        const moduleName = msg.payload as string;
        if (!moduleName) break;
        void this.saveMemoryDetailToCsv(moduleName);
        break;
      }
      case 'saveAllMemoryDetail': {
        void this.saveAllMemoryDetailToFolder();
        break;
      }
    }
  }

  private async doToggleLanguage(): Promise<void> {
    const cfg = ConfigService.getInstance();
    const currentRaw = this.store.getState().ui.language;
    let nextLang: 'en' | 'zh-CN';
    if (currentRaw === 'auto') {
      nextLang = cfg.effectiveLanguage === 'zh-CN' ? 'en' : 'zh-CN';
    } else {
      nextLang = currentRaw === 'zh-CN' ? 'en' : 'zh-CN';
    }
    try {
      await cfg.setLanguage(nextLang);
    } catch {
      // ignore
    }
    this.store.dispatch({ type: 'UI_SET_LANGUAGE', payload: nextLang });
    this.curveGeneration++;
    this.panel.webview.html = this.getHtml(this.nonce, nextLang);
  }

  private sendUpdate(state: AppState): void {
    if (!this.panel.visible) return;
    const data = this.buildDashboardMessage(state);
    this.panel.webview.postMessage({ type: 'update', data });
    if (usesDailyCostWindows(state.activeProvider) && (state.activeProvider !== 'autodl' || !state.ui.isPaused)) {
      const windows = deepseekCalendarWindows();
      void this.sendOfficialCostCurve('5h', windows.dayStart, windows.dayEnd, 'current');
      void this.sendOfficialCostCurve('7d', windows.weekStart, windows.weekEnd, 'current');
    }
    if (state.activeProvider === 'autodl' && !state.ui.isPaused) void this.sendAutoDLBalance();
  }

  private buildDashboardMessage(state: AppState): DashboardMessage {
    const config = ConfigService.getInstance();
    const now = Date.now();
    const dailyCosts = usesDailyCostWindows(state.activeProvider);
    const entries = dailyCosts
      ? (state.usageEntries ?? []).filter(e => e.timestamp <= now) : state.usageEntries ?? [];
    const todayStart = dailyCosts ? deepseekCalendarWindows(now).dayStart : new Date().setHours(0, 0, 0, 0);
    const monthStart = dailyCosts
      ? deepseekCalendarDate(now).monthStartMs : new Date(now).setDate(1);

    let dashboard: DashboardAggregates | null = null;
    let heatmap: HeatmapData | null = null;
    let costCurveOptions: CostCurveOptions | null = null;

    try {
      if (entries.length > 0) {
        const { window5hStart, window7dStart } = this.resolveDashboardWindowStarts(state, now);
        dashboard = this.historyService.buildDashboardAggregates(entries, {
          todayStartMs: todayStart,
          window5hStartMs: window5hStart,
          window7dStartMs: window7dStart,
          window30dStartMs: now - 30 * 24 * 3600 * 1000,
          monthStartMs: monthStart,
          calendarDays: dailyCosts,
          defaultModelName: config.defaultModelName,
        });
        heatmap = this.historyService.buildHeatmapData(entries, {
          window5hStartMs: window5hStart,
          window7dStartMs: window7dStart,
          calendarDays: dailyCosts,
          defaultModelName: config.defaultModelName,
        });
        costCurveOptions = buildDashboardCurveOptions(this.historyService, state, entries, window5hStart, window7dStart, dailyCosts, now);
      }
      if (!costCurveOptions && dailyCosts) {
        const { window5hStart, window7dStart } = this.resolveDashboardWindowStarts(state, now);
        costCurveOptions = this.historyService.buildCostCurveOptions(entries, {
          window5hStartMs: window5hStart, window7dStartMs: window7dStart, calendarDays: true,
        });
      }
    } catch (err) {
      console.error('Dashboard aggregation error', err);
    }

    const usage = this.buildKimiUsageData(state);
    const providerPricing = getProvider(state.activeProvider)?.pricing;

    return {
      usage,
      dashboard,
      heatmap,
      costCurveOptions,
      pricing: providerPricing?.getPricing(providerPricing.defaultModelName) ?? config.getPricing(config.defaultModelName),
      modelPricing: {},
      settings: {
        provider: usage.providerType,
        apiEnabled: true,
        cacheTtlSeconds: config.refreshIntervalSecondsFor(state.activeProvider),
        weeklyBudget: config.weeklyBudget,
        chartHeightRatio: config.chartHeightRatio,
        officialUrl: config.pricingOfficialUrl,
        officialDate: config.pricingOfficialDate,
        currencySymbol: config.currency.symbol,
        memoryDetailMaxRows: config.memoryDetailMaxRows,
        memoryDetailDisplayMaxRows: config.memoryDetailDisplayMaxRows,
        memoryDetailCellMaxChars: config.memoryDetailCellMaxChars,
        apiHistoryMaxEntries: config.apiHistoryMaxEntries,
        apiHistoryPersistOnExit: config.apiHistoryPersistOnExit,
      },
      isLoading: state.isLoading,
    };
  }

  private resolveDashboardWindowStarts(state: AppState, now = Date.now()): { window5hStart: number; window7dStart: number } {
    if (usesDailyCostWindows(state.activeProvider)) {
      const w = deepseekCalendarWindows(now);
      return { window5hStart: w.dayStart, window7dStart: w.weekStart };
    }
    const isGemini = state.activeProvider === 'gemini';
    const anchors = state.windowAnchors;
    if (anchors?.providerId === state.activeProvider) {
      return {
        window5hStart: state.activeProvider === 'glm' || state.quota?.has5hLimit === false || (isGemini && anchors.window5hStartMs >= now)
          ? now - WINDOW_5H_MS : anchors.window5hStartMs,
        window7dStart: state.quota?.has7dLimit === false || (isGemini && anchors.window7dStartMs >= now)
          ? now - WINDOW_7D_MS : anchors.window7dStartMs,
      };
    }
    const quota = state.quota;
    if (quota) {
      const effectiveWindowReset = isGemini && quota.windowResetAt <= 0
        ? 0 : resolveResetTime(quota.windowResetAt, WINDOW_5H_MS, now).resetAt;
      const effectiveWeeklyReset = isGemini && quota.weeklyResetAt <= 0
        ? 0 : resolveResetTime(quota.weeklyResetAt, WINDOW_7D_MS, now).resetAt;
      return {
        window5hStart: state.activeProvider === 'glm' || quota.has5hLimit === false
          ? now - WINDOW_5H_MS
          : isGemini ? resolveLocalWindowStart(effectiveWindowReset, WINDOW_5H_MS, now) : effectiveWindowReset - WINDOW_5H_MS,
        window7dStart: quota.has7dLimit === false
          ? now - WINDOW_7D_MS
          : isGemini ? resolveLocalWindowStart(effectiveWeeklyReset, WINDOW_7D_MS, now) : effectiveWeeklyReset - WINDOW_7D_MS,
      };
    }
    return {
      window5hStart: now - WINDOW_5H_MS,
      window7dStart: now - WINDOW_7D_MS,
    };
  }

  private buildKimiUsageData(state: AppState): KimiUsageData {
    const le = state.localEstimate;
    const quota = state.quota;
    const now = Date.now();
    const cacheAge = state.lastFetchAt ? Math.max(0, Math.floor((now - state.lastFetchAt) / 1000)) : 0;

    // Use the same resolution logic as statusBar/tooltip for consistency
    const weeklyPct = resolveWeeklyPct(state);
    const windowPct = resolveWindowPct(state);
    const fableWeeklyPct = resolveFableWeeklyPct(state, now);
    const isClaude = state.activeProvider === 'claude';
    const anchors = state.windowAnchors?.providerId === state.activeProvider ? state.windowAnchors : null;
    const effectiveWindowReset = anchors?.window5hResetAtMs
      ?? resolveResetTime(quota?.windowResetAt, WINDOW_5H_MS, now).resetAt;
    const effectiveWeeklyReset = anchors?.window7dResetAtMs
      ?? resolveResetTime(quota?.weeklyResetAt, WINDOW_7D_MS, now).resetAt;

    const mem = estimateStateMemory(state);
    const config = ConfigService.getInstance();
    const locale = ConfigService.resolveEffectiveLanguage(state.ui.language);
    const t = makeT(locale);
    const maxRows = config.memoryDetailMaxRows;

    // Build memory detail samples for expandable rows
    const memoryEntrySamples = state.usageEntries && state.usageEntries.length > 0
      ? state.usageEntries.slice(-maxRows).reverse().map(e => ({
          timestamp: Math.round(e.timestamp),
          inputOther: e.inputOther,
          output: e.output,
          inputCacheRead: e.inputCacheRead,
          inputCacheCreation: e.inputCacheCreation,
          cost: e.cost,
          messageId: e.messageId,
          model: e.model,
        }))
      : undefined;
    const memoryLocalEstimate = state.localEstimate
      ? Object.fromEntries(
          Object.entries(state.localEstimate)
            .filter(([, v]) => v != null)
            .map(([k, v]) => [k, typeof v === 'number' ? Number(v.toFixed(4)) : v]),
        )
      : undefined;
    const memoryQuota = state.quota
      ? Object.fromEntries(
          Object.entries(state.quota)
            .filter(([, v]) => v != null && v !== 0),
        )
      : undefined;

    const account = state.activeProvider === 'deepseek' && quota?.balance
      ? formatDeepseekBilling(buildDeepseekBalanceBilling(quota.balance, config.deepseekInitialAmount, config.deepseekBaseCost), locale) : undefined;
    return {
      accountBilling: account,
      accountBillingError: undefined,
      isBalanceProvider: state.activeProvider === 'deepseek',
      balanceText: account?.summary ?? (quota?.balance ? formatAccountBalance(quota.balance, locale) : t('deepseek.balanceUnavailable')),
      monthlyUnavailableText: state.activeProvider === 'kimi' && quota?.monthlyUsedPct == null
        ? t('kimi.monthlyUnavailable') : undefined,
      percentOnly: quota?.percentOnly,
      hasMonthlyCodeLimit: quota?.monthlyCodeUsedPct != null,
      monthlyBreakdown: state.activeProvider === 'kimi' ? formatKimiMonthlyBreakdown(quota, locale) : undefined,
      monthlyCodeLabel: t(quota?.monthlyCodeIsShared ? 'dashboard.kimiMonthCodeShare' : 'dashboard.kimiMonthCode'),
      utilizationCodeMonth: (quota?.monthlyCodeUsedPct ?? 0) / 100,
      resetInCodeMonthText: t(quota?.monthlyCodeIsShared ? 'kimi.monthlyExpiry' : 'tooltip.nextReset') + ' ' + fmtReportedResetTime(quota?.monthlyCodeResetAt, now),
      hasMonthlyLimit: quota?.monthlyUsedPct != null,
      utilizationMonth: (quota?.monthlyUsedPct ?? 0) / 100,
      resetInMonthText: t(quota?.monthlyFromMembership ? 'kimi.monthlyExpiry' : 'tooltip.nextReset') + ' ' + fmtReportedResetTime(quota?.monthlyResetAt, now),
      utilization5h: windowPct / 100,
      quotaAvailable: hasQuotaData(state),
      weeklyQuotaAvailable: !usesDailyCostWindows(state.activeProvider) && hasQuotaData(state) && quota?.has7dLimit !== false,
      quotaError: ['glm', 'volcengine', 'kimi', 'deepseek', 'gemini'].includes(state.activeProvider) ? state.error ?? undefined : undefined,
      utilization7d: weeklyPct / 100,
      utilizationFable7d: isClaude ? (fableWeeklyPct ?? 0) / 100 : undefined,
      resetIn5h: (quota || anchors) ? Math.max(0, Math.floor((effectiveWindowReset - now) / 1000)) : 0,
      resetIn7d: (quota || anchors) ? Math.max(0, Math.floor((effectiveWeeklyReset - now) / 1000)) : 0,
      resetIn5hText: t('tooltip.nextReset') + ' ' + (quota?.percentOnly ? fmtReportedResetTime(quota.windowResetAt, now) : fmtResetTime(effectiveWindowReset, WINDOW_5H_MS, now)),
      codexResetText: (state.activeProvider === 'codex' || state.activeProvider === 'gemini') ? formatCodexReset(state.codexReset ?? null, locale, now) : '',
      resetIn7dText: t('tooltip.nextReset') + ' ' + (quota?.percentOnly ? fmtReportedResetTime(quota.weeklyResetAt, now) : fmtResetTime(effectiveWeeklyReset, WINDOW_7D_MS, now)),
      resetInFable7dText: quota?.fableWeeklyResetAt == null
        ? undefined
        : t('tooltip.nextReset') + ' ' + fmtResetTime(quota.fableWeeklyResetAt, WINDOW_7D_MS, now),
      limitStatus: 'allowed',
      has5hLimit: !usesDailyCostWindows(state.activeProvider) && quota?.has5hLimit !== false,
      has7dLimit: !!quota && quota.weeklyLimit > 0,
      hasFable7dLimit: isClaude && hasQuotaData(state),
      hasThirdParty5hLimit: hasQuotaData(state) && quota?.thirdParty5hUsedPct != null,
      utilizationThirdParty5h: quota?.thirdParty5hUsedPct != null
        ? (resolveThirdPartyPct(quota.thirdParty5hUsedPct, quota.thirdParty5hResetAt, now) ?? 0) / 100
        : undefined,
      resetInThirdParty5hText: quota?.thirdParty5hResetAt != null && quota.thirdParty5hResetAt > 0
        ? t('tooltip.nextReset') + ' ' + fmtReportedResetTime(quota.thirdParty5hResetAt, now)
        : undefined,
      hasThirdParty7dLimit: hasQuotaData(state) && quota?.thirdPartyWeeklyUsedPct != null,
      utilizationThirdParty7d: quota?.thirdPartyWeeklyUsedPct != null
        ? (resolveThirdPartyPct(quota.thirdPartyWeeklyUsedPct, quota.thirdPartyWeeklyResetAt, now) ?? 0) / 100
        : undefined,
      resetInThirdParty7dText: quota?.thirdPartyWeeklyResetAt != null && quota.thirdPartyWeeklyResetAt > 0
        ? t('tooltip.nextReset') + ' ' + fmtReportedResetTime(quota.thirdPartyWeeklyResetAt, now)
        : undefined,
      providerType: state.activeProvider,
      cost5h: le?.cost5h ?? 0,
      cost5hText: formatWindowCostWithBudget(
        le?.cost5h ?? 0,
        windowPct,
        config.currencyForProvider(state.activeProvider).symbol,
        !usesDailyCostWindows(state.activeProvider) && hasQuotaData(state) && quota?.has5hLimit !== false,
      ),
      officialCostDayStartMs: usesDailyCostWindows(state.activeProvider) ? deepseekCalendarWindows(now).dayStart : undefined,
      officialCostWeekStartMs: usesDailyCostWindows(state.activeProvider) ? deepseekCalendarWindows(now).weekStart : undefined,
      costDay: le?.costToday ?? 0,
      cost7d: le?.cost7d ?? 0,
      cost7dText: formatWindowCostWithBudget(
        le?.cost7d ?? 0,
        weeklyPct,
        config.currencyForProvider(state.activeProvider).symbol,
        !usesDailyCostWindows(state.activeProvider) && hasQuotaData(state) && quota?.has7dLimit !== false,
      ),
      tokensIn5h: le?.tokensIn5h ?? 0,
      tokensOut5h: le?.tokensOut5h ?? 0,
      tokensCacheRead5h: le?.tokensCacheRead5h ?? 0,
      tokensCacheCreate5h: le?.tokensCacheCreate5h ?? 0,
      tokensInDay: le?.tokensToday ?? 0,
      tokensOutDay: le?.tokensOutToday ?? 0,
      tokensCacheReadDay: le?.tokensCacheReadToday ?? 0,
      tokensCacheCreateDay: le?.tokensCacheCreateToday ?? 0,
      tokensIn7d: le?.tokensIn7d ?? 0,
      tokensOut7d: le?.tokensOut7d ?? 0,
      tokensCacheRead7d: le?.tokensCacheRead7d ?? 0,
      tokensCacheCreate7d: le?.tokensCacheCreate7d ?? 0,
      used5h: quota?.windowUsed ?? le?.tokensIn5h ?? 0,
      limit5h: quota?.windowLimit ?? 0,
      used7d: quota?.weeklyUsed ?? le?.tokensIn7d ?? 0,
      limit7d: quota?.weeklyLimit ?? 0,
      lastUpdated: state.lastFetchAt ?? now,
      cacheAge,
      dataSource: state.dataSource,
      memoryBreakdown: mem.items,
      memoryTotalBytes: mem.totalBytes,
      memoryEntrySamples,
      memoryEntryTotalCount: state.usageEntries?.length,
      memoryLocalEstimate,
      memoryQuota,
      estHistory: state.estHistory.slice(-config.memoryDetailMaxRows).reverse(),
      estHistoryCount: state.estHistory.length,
      memoryDetailDisplayMaxRows: config.memoryDetailDisplayMaxRows,
      memoryDetailCellMaxChars: config.memoryDetailCellMaxChars,
    };
  }

  private sendCostCurveOptions(): void {
    const state = this.store.getState();
    const dailyCosts = usesDailyCostWindows(state.activeProvider);
    const entries = dailyCosts
      ? (state.usageEntries ?? []).filter(e => e.timestamp <= Date.now()) : state.usageEntries ?? [];
    if (entries.length === 0 && !dailyCosts) return;
    try {
      const { window5hStart, window7dStart } = this.resolveDashboardWindowStarts(state);
      const opts = buildDashboardCurveOptions(this.historyService, state, entries, window5hStart, window7dStart, dailyCosts, Date.now());
      this.panel.webview.postMessage({ type: 'costCurveOptions', data: opts });
    } catch (err) {
      console.error('costCurveOptions error', err);
    }
  }

  private sendCostCurve(window: '5h' | '7d', startMs: number, endMs: number): void {
    const state = this.store.getState();
    const dailyCosts = usesDailyCostWindows(state.activeProvider);
    try {
      const isKimiMonthly = window === '7d' && usesKimiMonthlyCurve(state);
      const resetTimestamps = !dailyCosts && !isKimiMonthly && window === '7d' && state.quota?.has7dLimit !== false
        ? collectWeeklyResetTimestamps(state, startMs, endMs)
        : [];
      const points = this.historyService.buildCostCurve(state.usageEntries ?? [], window, startMs, endMs, 2000, resetTimestamps);
      const pricingBands = dailyCosts
        ? buildDeepseekPricingBands(window, startMs, endMs, ConfigService.getInstance().deepseekOffPeakDates) : undefined;
      const hasWindowLimit = isKimiMonthly
        || (window === '7d' ? state.quota?.has7dLimit !== false : state.quota?.has5hLimit !== false);
      const now = Date.now();
      const isActiveWindow = startMs <= now && now < endMs;
      const officialUsagePoints = !dailyCosts && hasQuotaData(state) && hasWindowLimit
        ? this.historyService.buildOfficialUsageCurve(
            state.estHistory ?? [], window, startMs, endMs, state.activeProvider !== 'glm' && isActiveWindow, isKimiMonthly,
          )
        : undefined;
      let titleOfficialPct: number | undefined;
      if (!dailyCosts && hasQuotaData(state) && hasWindowLimit) {
        const latestReset = resetTimestamps.length > 0 ? resetTimestamps[resetTimestamps.length - 1] : undefined;
        const eligible = officialUsagePoints
          ? (latestReset !== undefined ? officialUsagePoints.filter(p => p.x >= latestReset) : officialUsagePoints)
          : [];
        if (eligible.length > 0) {
          titleOfficialPct = eligible[eligible.length - 1].y;
        } else {
          if (isActiveWindow && latestReset === undefined) {
            titleOfficialPct = isKimiMonthly
              ? (state.quota?.monthlyUsedPct ?? state.quota?.monthlyCodeUsedPct)
              : (window === '7d' ? resolveWeeklyPct(state) : resolveWindowPct(state));
          }
        }
      }
      this.panel.webview.postMessage({ type: 'costCurve', window, startMs, endMs, points, pricingBands, officialUsagePoints, titleOfficialPct, ...(window === '7d' ? { isMonthly7d: isKimiMonthly } : {}) });
      if (dailyCosts) void this.sendOfficialCostCurve(window, startMs, endMs);
    } catch (err) {
      console.error('costCurve error', err);
    }
  }

  private async sendAutoDLBalance(): Promise<void> {
    const store = this.store;
    const auth = this.webAuth;
    const generation = this.curveGeneration;
    const request = ++this.autoDLBalanceRequest;
    const { dayStart } = deepseekCalendarWindows();
    const current = () => this.store === store && this.curveGeneration === generation
      && request === this.autoDLBalanceRequest && !store.getState().ui.isPaused
      && deepseekCalendarWindows().dayStart === dayStart;
    const send = (result: AutoDLBalanceResult | { status: 'loading' }) => {
      if (!current()) return;
      const text = result.status === 'ready' ? fmtCurrency(result.balance, '¥') : undefined;
      void this.panel.webview.postMessage({ type: 'autoDLBalance', status: result.status, text });
    };
    const sendSpending = (balance?: AutoDLBalanceResult, spent?: number) => {
      if (!current()) return;
      const billing = formatAutoDLBilling(balance, spent, ConfigService.getInstance().effectiveLanguage);
      void this.panel.webview.postMessage({ type: 'autoDLSpending', billing });
    };
    try {
      send({ status: 'loading' });
      const token = await auth?.resolveWebToken?.();
      if (!current()) return;
      if (!token) { send({ status: 'missing' }); sendSpending(); return; }
      const api = AutoDLWebApi.getInstance();
      const spending = api.fetchRecentSpend(token, dayStart).catch(() => undefined);
      const balance = await api.fetchBalance(token);
      if (!current() || await auth?.resolveWebToken?.() !== token) return;
      send(balance);
      if (balance.status !== 'ready') sendSpending(balance);
      const spent = await spending;
      if (current() && await auth?.resolveWebToken?.() === token) sendSpending(balance, spent);
    } catch { send({ status: 'error' }); sendSpending(); }
  }

  /** Never await website IO on the local dashboard update path. */
  private async sendOfficialCostCurve(window: '5h' | '7d', startMs: number, endMs: number, target: 'curve' | 'current' = 'curve'): Promise<void> {
    const store = this.store;
    const auth = this.webAuth;
    const provider = store.getState().activeProvider;
    const isAutoDL = provider === 'autodl';
    if (!usesDailyCostWindows(provider) || (isAutoDL && store.getState().ui.isPaused)) return;
    const generation = this.curveGeneration;
    const requests = target === 'current' ? this.currentCostRequests : this.officialRequests;
    const request = ++requests[window];
    const configuredCurrency = () => ConfigService.getInstance().currencyForProvider(provider);
    const currency = isAutoDL || configuredCurrency().code !== 'USD' ? 'CNY' : 'USD';
    const current = () => this.store === store && this.curveGeneration === generation
      && requests[window] === request && store.getState().activeProvider === provider
      && (target !== 'current' || startMs === (window === '5h' ? deepseekCalendarWindows().dayStart : deepseekCalendarWindows().weekStart))
      && (isAutoDL ? !store.getState().ui.isPaused : (configuredCurrency().code === 'USD' ? 'USD' : 'CNY') === currency);
    const send = (result: DeepseekCostCurveResult | { status: 'loading' }) => {
      if (!current()) return;
      const payload = target === 'current'
        ? { status: result.status, text: formatDeepseekWebsiteTotal(result, isAutoDL ? '¥' : configuredCurrency().symbol) }
        : result;
      void this.panel.webview.postMessage({ type: target === 'current' ? 'officialCurrentCost' : 'officialCostCurve', window, startMs, endMs, ...payload });
    };
    try {
      send({ status: 'loading' });
      const token = await auth?.resolveWebToken?.();
      if (!current()) return;
      if (!token) { send({ status: 'missing' }); return; }
      const result = isAutoDL ? await AutoDLWebApi.getInstance().fetchCostCurve(token, startMs, endMs)
        : await this.deepseekWebApi.fetchCostCurve(token, currency, startMs, endMs);
      if (!current() || await auth?.resolveWebToken?.() !== token) return;
      send(result);
    } catch { send({ status: 'error' }); }
  }

  private sendHourlyData(date: string): void {
    const state = this.store.getState();
    const entries = state.usageEntries ?? [];
    try {
      const data = this.historyService.aggregateHourlyForDate(entries, date, usesDailyCostWindows(state.activeProvider));
      this.panel.webview.postMessage({ type: 'hourlyDataResponse', date, data: data ?? [] });
    } catch (err) {
      console.error('hourlyData error', err);
    }
  }

  private sendDailyData(month: string): void {
    const state = this.store.getState();
    const entries = state.usageEntries ?? [];
    try {
      const data = this.historyService.aggregateDailyForMonth(entries, month, usesDailyCostWindows(state.activeProvider));
      this.panel.webview.postMessage({ type: 'dailyDataResponse', month, data: data ?? [] });
    } catch (err) {
      console.error('dailyData error', err);
    }
  }

  private formatTimestampSuffix(): string {
    const d = new Date();
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    return `${yyyy}${mm}${dd}_${hh}${min}${ss}`;
  }

  private buildMemoryDetailCsv(moduleName: string): { csv: string; defaultName: string } | null {
    const state = this.store.getState();
    let csv = '';
    let defaultName = '';

    if (moduleName === 'Store.usageEntries') {
      const entries = state.usageEntries ?? [];
      if (entries.length === 0) return null;
      const header = ['timestamp', 'inputOther', 'output', 'inputCacheRead', 'inputCacheCreation', 'cost', 'messageId', 'model'];
      csv = header.join(',') + '\n' + entries.slice().reverse().map(e =>
        [Math.round(e.timestamp), e.inputOther, e.output, e.inputCacheRead, e.inputCacheCreation, e.cost,
          e.messageId ? '"' + e.messageId.replace(/"/g, '""') + '"' : '',
          e.model ? '"' + e.model.replace(/"/g, '""') + '"' : ''].join(','),
      ).join('\n');
      defaultName = 'usage-entries.csv';
    } else if (moduleName === 'Store.localEstimate' && state.localEstimate) {
      const header = ['key', 'value'];
      csv = header.join(',') + '\n' + Object.entries(state.localEstimate)
        .filter(([, v]) => v != null)
        .map(([k, v]) => ['"' + String(k).replace(/"/g, '""') + '"', '"' + String(v).replace(/"/g, '""') + '"'].join(','))
        .join('\n');
      defaultName = 'local-estimate.csv';
    } else if (moduleName === 'Store.quota' && state.quota) {
      const header = ['key', 'value'];
      csv = header.join(',') + '\n' + Object.entries(state.quota)
        .filter(([, v]) => v != null && v !== 0)
        .map(([k, v]) => ['"' + String(k).replace(/"/g, '""') + '"', '"' + String(v).replace(/"/g, '""') + '"'].join(','))
        .join('\n');
      defaultName = 'quota.csv';
    } else if (moduleName === 'Store.estHistory' && state.estHistory.length > 0) {
      const header = ['timestamp', 'source', 'apiWeeklyPct', 'apiWindowPct', 'estimatedWeeklyPct', 'estimatedWindowPct', 'localCost7d', 'localCost5h', 'weeklyP', 'weeklyC', 'weeklyK', 'windowP', 'windowC', 'windowK', 'windowStartMs', 'weeklyStartMs'];
      csv = header.join(',') + '\n' + state.estHistory.slice().reverse().map(h =>
        [Math.round(h.timestamp),
          h.source,
          h.apiWeeklyPct ?? '', h.apiWindowPct ?? '',
          h.estimatedWeeklyPct, h.estimatedWindowPct,
          h.localCost7d, h.localCost5h,
          h.weeklyP, h.weeklyC, h.weeklyK,
          h.windowP, h.windowC, h.windowK,
          h.windowStartMs, h.weeklyStartMs].join(','),
      ).join('\n');
      defaultName = 'est-history.csv';
    } else {
      return null;
    }

    return { csv, defaultName };
  }

  private async saveMemoryDetailToCsv(moduleName: string): Promise<void> {
    try {
      const result = this.buildMemoryDetailCsv(moduleName);
      if (!result) return;
      const ts = this.formatTimestampSuffix();
      const defaultUri = vscode.Uri.file(result.defaultName.replace('.csv', '_' + ts + '.csv'));

      const uri = await vscode.window.showSaveDialog({
        defaultUri,
        filters: { 'CSV': ['csv'] },
      });
      if (!uri) return;
      fs.writeFileSync(uri.fsPath, '\uFEFF' + result.csv, { encoding: 'utf-8' });
    } catch {
      // ignore
    }
  }

  private async saveAllMemoryDetailToFolder(): Promise<void> {
    const state = this.store.getState();
    const modules: string[] = [];

    if (state.usageEntries && state.usageEntries.length > 0) modules.push('Store.usageEntries');
    if (state.localEstimate) modules.push('Store.localEstimate');
    if (state.quota) modules.push('Store.quota');
    if (state.estHistory.length > 0) modules.push('Store.estHistory');

    if (modules.length === 0) return;

    try {
      const folderUris = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        openLabel: 'Select Folder',
      });
      if (!folderUris || folderUris.length === 0) return;

      const parentPath = folderUris[0].fsPath;
      const ts = this.formatTimestampSuffix();
      const subDir = path.join(parentPath, ts);
      fs.mkdirSync(subDir, { recursive: true });

      for (const moduleName of modules) {
        const result = this.buildMemoryDetailCsv(moduleName);
        if (!result) continue;
        const filePath = path.join(subDir, result.defaultName);
        fs.writeFileSync(filePath, '\uFEFF' + result.csv, { encoding: 'utf-8' });
      }
    } catch {
      // ignore
    }
  }

  private dispose(): void {
    this.curveGeneration++;
    this.unsubscribeStore?.();
    DashboardPanel.instance = undefined;
    this.panel.dispose();
    for (const d of this.disposables) { d.dispose(); }
  }

  private getHtml(nonce: string, locale: string): string {
    const config = ConfigService.getInstance();
    const isZh = locale === 'zh-CN';
    const i18n = makeT(locale as any);
    const activeProvider = this.store.getState().activeProvider;
    const dailyCosts = usesDailyCostWindows(activeProvider);
    const isAutoDL = activeProvider === 'autodl';
    const autoDLSeparateAxis = isAutoDL && config.currencyForProvider(activeProvider).code === 'USD';
    const websiteCostHelp = i18n(isAutoDL ? 'autodl.websiteCostsHelp' : 'deepseek.currentCostsHelp');
    const websiteCurveHelp = i18n(isAutoDL ? 'autodl.websiteCostsHelp' : 'deepseek.curveHelp');
    const websiteStates = JSON.stringify({
      loading: i18n('deepseek.curveLoading'), missing: i18n('deepseek.curveMissing'),
      auth: i18n('deepseek.curveAuth'), error: i18n('deepseek.curveError'), empty: i18n('deepseek.curveEmpty'),
      ready: i18n('deepseek.curveOfficial'),
    });
    const costHelp = i18n(isAutoDL ? 'autodl.costExplanation' : activeProvider === 'deepseek' ? 'deepseek.accountHint'
      : activeProvider === 'volcengine' ? 'volcengine.costExplanation' : activeProvider === 'glm' ? 'glm.costExplanation' : 'usage.costEstimated');
    const costLabel = i18n(activeProvider === 'glm' ? 'glm.apiEquivalentCost' : 'dashboard.tokenCost');
    const providers = listProviders();
    const providerOptions = providers.map((p) => {
      const label = isZh ? p.displayNameZh : p.displayName;
      const checked = config.statusBarProviders.includes(p.id) ? ' checked' : '';
      const active = p.id === activeProvider ? ' active' : '';
      return `<span class="provider-choice${active}"><input type="checkbox" data-provider-check="${p.id}" aria-label="${i18n('dashboard.showProvider').replace('{provider}', label)}"${checked}><button class="provider-link" data-provider-open="${p.id}" aria-pressed="${p.id === activeProvider}">${label}</button></span>`;
    }).join('');
    const providerLogo = '<span class="provider-logo" aria-hidden="true">'
      + formatProviderLogo(getProvider(activeProvider)?.ui.mainIcon ?? '') + '</span>';
    const activeInfo = getProviderInfo(activeProvider);
    const activeName = activeInfo ? (isZh ? activeInfo.displayNameZh : activeInfo.displayName) : activeProvider;
    return `<!DOCTYPE html>
<html lang="${isZh ? 'zh-CN' : 'en'}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}' https://cdn.jsdelivr.net; style-src 'unsafe-inline'; img-src data:; connect-src 'none';">
  <title>${activeName} ${i18n('dashboard.title')}</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html { width: 100%; overflow-y: scroll; scrollbar-gutter: stable; }
    body {
      width: 100%; min-width: 0; overflow-wrap: anywhere;
      background: var(--vscode-editor-background);
      color: var(--vscode-editor-foreground);
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: var(--vscode-font-size);
      padding: 16px; margin: 0;
    }
    button, input, select { font-family: inherit; }
    .header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; }
    .header h1 { margin: 0; font-size: 1.2em; font-weight: 600; }
    .header-actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    .header { flex-wrap: wrap; gap: 10px; }
    .provider-list { display: flex; flex-basis: 100%; flex-wrap: wrap; gap: 6px; align-items: center; }
    .provider-choice { display: inline-flex; align-items: center; gap: 2px; padding: 2px 5px; border: 1px solid transparent; border-radius: 4px; }
    .provider-choice.active { border-color: var(--vscode-focusBorder); background: var(--vscode-button-secondaryBackground); }
    #codex-reset { font-size: 0.85em; padding: 2px 0 0; width: fit-content; color: var(--vscode-textLink-foreground); }
    .provider-link { border: none; background: transparent; color: var(--vscode-foreground); padding: 3px; text-decoration: underline; cursor: pointer; }
    .provider-choice input { cursor: pointer; }
    .provider-link:focus-visible, .provider-choice input:focus-visible { outline: 2px solid var(--vscode-focusBorder); }
    button {
      background: var(--vscode-button-background); color: var(--vscode-button-foreground);
      border: none; padding: 4px 12px; cursor: pointer; border-radius: 2px; font-size: 0.9em;
    }
    button:hover { background: var(--vscode-button-hoverBackground); }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    .card {
      background: var(--vscode-sideBar-background); border: 1px solid var(--vscode-panel-border);
      border-radius: 4px; padding: 12px 16px; margin-bottom: 12px;
    }
    .card-title { font-size: 0.75em; font-weight: 600; text-transform: uppercase; letter-spacing: 0.08em; color: var(--vscode-descriptionForeground); margin: 0 0 10px 0; }
    .provider-heading { display: flex; align-items: center; column-gap: 0.35em; }
    .card-title-row { display: flex; justify-content: space-between; align-items: center; margin: 0 0 10px 0; }
    .card-title-row .card-title { margin: 0; }
    .account-balance { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
    .provider-logo { display: inline-flex; width: 1.2em; height: 1.2em; flex: 0 0 1.2em; line-height: 1; vertical-align: middle; align-items: center; justify-content: center; }
    .provider-logo svg { display: block; width: 100%; height: 100%; }
    .provider-whale-mark { display: block; transform: translateY(-0.1em); }
    .card { min-width: 0; max-width: 100%; }
    canvas { max-width: 100%; }
    .help-tip { display: inline-flex; align-items: center; gap: 0.35em; line-height: 1; vertical-align: middle; cursor: help; text-transform: none; letter-spacing: normal; }
    .help-tip:focus-visible { outline: 1px solid var(--vscode-focusBorder); }
    .progress-row { margin-bottom: 10px; }
    .progress-labels { display: flex; justify-content: space-between; margin-bottom: 4px; font-size: 0.9em; }
    .deepseek-official-cost { color: #f44336; }
    .deepseek-calendar-totals { display: flex; flex-wrap: nowrap; gap: 24px; margin-top: 8px; white-space: nowrap; font-variant-numeric: tabular-nums; }
    .progress-meta-row { display: flex; gap: 16px; color: var(--vscode-descriptionForeground); font-size: 0.85em; margin-top: 2px; }
    .progress-track { height: 8px; background: var(--vscode-scrollbarSlider-background); border-radius: 4px; overflow: hidden; }
    .progress-fill { height: 100%; border-radius: 4px; background: var(--vscode-progressBar-background); transition: width 0.3s ease; }
    .monthly-track { display: flex; }
    .monthly-segment { height: 100%; flex-shrink: 0; }
    .month-kimi { background: var(--vscode-charts-blue, #3794ff); }
    .month-code { background: var(--vscode-charts-orange, #d18616); }
    .month-legend { display: flex; flex-wrap: wrap; gap: 16px; margin-top: 6px; font-size: 0.85em; }
    .month-legend-item { display: inline-flex; align-items: center; gap: 5px; }
    .month-swatch { width: 10px; height: 10px; border-radius: 2px; }
    .monthly-segment:focus-visible, .month-legend-item:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
    .progress-fill.warning { background: var(--vscode-editorWarning-foreground); }
    .progress-fill.error { background: var(--vscode-editorError-foreground); }
    .footer { color: var(--vscode-descriptionForeground); font-size: 0.8em; margin-top: 8px; }
    .placeholder { color: var(--vscode-descriptionForeground); font-style: italic; font-size: 0.9em; }
    .estimate-badge { font-size: 0.75em; color: var(--vscode-descriptionForeground); margin-left: 4px; }
    @keyframes spin { to { transform: rotate(360deg); } }
    .spinning { display: inline-block; animation: spin 1s linear infinite; }

    .detail-toggle {
      background: none; border: none; color: var(--vscode-textLink-foreground);
      cursor: pointer; padding: 0; font-size: 0.8em; text-decoration: none;
    }
    .detail-toggle:hover { opacity: 0.8; }

    .ccu-tabs {
      display: flex; gap: 6px; margin: 4px 0 12px 0;
      border-bottom: 1px solid var(--vscode-panel-border);
      padding-bottom: 8px; flex-wrap: wrap;
    }
    .ccu-tab, .autodl-connect { background: transparent; }
    .ccu-tab {
      color: var(--vscode-foreground);
      border: 1px solid var(--vscode-panel-border);
      padding: 4px 10px; border-radius: 999px; font-size: 0.85em;
    }
    .ccu-tab.active {
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
    }

    .summary-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
      gap: 10px; margin-bottom: 12px;
    }
    .summary-item {
      text-align: center; padding: 10px;
      background: var(--vscode-input-background);
      border: 1px solid var(--vscode-input-border);
      border-radius: 8px;
    }
    .summary-item .label { font-size: 0.8em; color: var(--vscode-descriptionForeground); margin-bottom: 6px; }
    .summary-item .value { font-size: 1.1em; font-weight: 700; }

    .section-title { margin: 14px 0 8px 0; font-size: 0.9em; font-weight: 700; }
    .model-list { display: flex; flex-direction: column; gap: 10px; }
    .model-item {
      padding: 10px;
      background: var(--vscode-input-background);
      border: 1px solid var(--vscode-input-border);
      border-radius: 6px;
    }
    .model-header { display: flex; justify-content: space-between; gap: 10px; margin-bottom: 6px; }
    .model-name { font-weight: 700; }
    .model-cost { font-weight: 700; }
    .model-metrics {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(108px, 1fr));
      gap: 8px 12px; font-size: 0.85em;
    }
    .model-metric { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
    .model-metric-val { color: var(--vscode-editor-foreground); }
    .model-metric-rate { color: var(--vscode-descriptionForeground); font-size: 0.92em; font-family: var(--vscode-editor-font-family, monospace); }

    .ccu-table {
      width: 100%; border-collapse: collapse; font-size: 0.9em;
      table-layout: fixed;
    }
    .ccu-table th, .ccu-table td {
      padding: 6px 8px; border: 1px solid var(--vscode-panel-border); vertical-align: middle;
    }
    .ccu-table th {
      position: sticky; top: 0;
      background: var(--vscode-sideBar-background); font-weight: 600;
    }
    .ccu-table th:first-child { text-align: left; }
    .ccu-table th:not(:first-child) { text-align: right; }
    .ccu-table td:first-child { text-align: left; }
    .ccu-table td:not(:first-child) { text-align: right; }
    .ccu-row { cursor: pointer; }
    .ccu-row:hover { background: var(--vscode-list-hoverBackground); }
    .ccu-key { white-space: nowrap; font-weight: 700; text-align: left; }
    .ccu-cost, .ccu-num { text-align: right; font-family: var(--vscode-editor-font-family, monospace); }

    .settings-row {
      display: flex; gap: 6px; flex-wrap: wrap;
      margin-top: 8px; font-size: 0.85em; align-items: center;
    }
    .settings-badge {
      background: var(--vscode-badge-background); color: var(--vscode-badge-foreground);
      padding: 1px 7px; border-radius: 10px; font-size: 0.85em;
    }
    .settings-badge.ok { background: #0e4429; color: #39d353; }
    .settings-badge.warn { background: var(--vscode-inputValidation-warningBackground); color: var(--vscode-editorWarning-foreground); }

    .budget-configure {
      margin-top: 10px; display: flex;
      align-items: center; gap: 6px; flex-wrap: wrap;
      font-size: 0.9em;
    }
    .budget-configure input {
      background: var(--vscode-input-background); color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border);
      padding: 3px 6px; border-radius: 2px; width: 80px; font-size: 0.9em;
    }
    .budget-configure label { color: var(--vscode-descriptionForeground); }
    .configure-link {
      background: none; border: none; color: var(--vscode-textLink-foreground);
      cursor: pointer; padding: 0; font-size: 0.85em; text-decoration: underline;
    }
    .configure-link:hover { opacity: 0.8; }

    /* Heatmap */
    .heatmap-container { overflow-x: auto; padding-bottom: 4px; }
    .hm-header { display: grid; grid-auto-columns: var(--hm-cell-size); grid-auto-flow: column; gap: var(--hm-gap); margin-bottom: var(--hm-gap); }
    .hm-col-label {
      min-width: 0; white-space: nowrap; overflow-wrap: normal;
      font-size: 0.6em; color: var(--vscode-descriptionForeground);
      text-align: left; overflow: hidden;
    }
    .heatmap-grid {
      display: grid;
      grid-template-rows: repeat(7, var(--hm-cell-size));
      grid-auto-flow: column;
      grid-auto-columns: var(--hm-cell-size);
      gap: var(--hm-gap);
    }
    .hm-cell {
      width: var(--hm-cell-size, 12px); height: var(--hm-cell-size, 12px); border-radius: 2px; cursor: default;
    }
    .hm-cell.l-empty,
    .hm-cell.l0 { background: var(--vscode-editor-background); border: 1px solid var(--vscode-panel-border); }
    .heatmap-legend {
      display: flex; align-items: center; gap: 3px;
      font-size: 0.8em; margin-top: 6px;
      color: var(--vscode-descriptionForeground);
    }
    .heatmap-legend .hm-cell { display: inline-block; flex-shrink: 0; }
    .heatmap-section-title {
      font-size: 0.9em; font-weight: 600;
      margin-top: 14px; margin-bottom: 4px;
    }
    .heatmap-section-title:first-of-type { margin-top: 0; }
    .heatmap-scale {
      font-size: 0.75em; color: var(--vscode-descriptionForeground);
      margin: 4px 0 6px;
    }
    .heatmap-hint {
      font-size: 0.72em; color: var(--vscode-descriptionForeground);
      margin-bottom: 4px;
    }
    .heatmap-pair {
      --hm-cell-size: 12px; --hm-gap: 2px; --hm-calendar-width: 138px; --hm-pair-gap: 28px;
      display: grid; grid-template-columns: repeat(2, var(--hm-calendar-width)); gap: var(--hm-pair-gap);
      align-items: start; margin-bottom: 8px;
    }
    .heatmap-block {
      min-width: 0; overflow-wrap: anywhere;
    }
    .heatmap-block .heatmap-section-title { margin-top: 0; }
    .hourly-title {
      font-size: 0.8em; color: var(--vscode-descriptionForeground);
      margin: 12px 0 4px;
    }

    .curve-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 6px; }
    .curve-title { font-variant-numeric: tabular-nums; font-size: 0.85em; font-weight: 600; }
    .curve-controls { display: flex; align-items: center; gap: 8px; }
    .curve-label { font-size: 0.75em; color: var(--vscode-descriptionForeground); }
    .ccu-select {
      background: var(--vscode-input-background); color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border); border-radius: 4px; padding: 2px 6px;
    }
  </style>
</head>
<body>
  <div class="header">
    <h1>${i18n('dashboard.title')}</h1>
    <div class="header-actions">
      <div class="provider-list" role="group" aria-label="${i18n('dashboard.providers')}">${providerOptions}</div>
      <button id="btn-signin" ${isAutoDL ? 'hidden' : ''} title="${i18n('dashboard.signIn')}" aria-label="${i18n('dashboard.signIn')}">${i18n('dashboard.signInIcon')}</button>
      <button id="btn-refresh">${i18n('dashboard.refresh')}</button>
      <button id="btn-toggle" title="${i18n('dashboard.toggleMode')}" aria-label="${i18n('dashboard.toggleMode')}">${i18n('dashboard.toggleModeIcon')}</button>
      <button id="btn-lang">${isZh ? 'EN' : '\u4e2d'}</button>
      <button id="btn-settings">&#9881;</button>
    </div>
  </div>

  <!-- Current Usage -->
  <div class="card">
    <div class="card-title provider-heading" title="${dailyCosts ? i18n('deepseek.calendarHint') : ''}">${i18n('dashboard.currentUsage')} <span class="help-tip" tabindex="0" title="${costHelp}" aria-label="${costHelp}">${providerLogo}</span></div>
    <div id="quota-warning" style="color:var(--vscode-errorForeground);${isAutoDL ? 'display:none;' : ''}">⚠ ${i18n('usage.quotaUnavailable')}</div>
    <div class="progress-row account-balance" id="row-balance" style="${activeProvider === 'deepseek' ? '' : 'display:none;'}">
      <strong id="lbl-balance">
        <span id="account-amounts" style="display:none;"><span id="account-spent" tabindex="0"></span> · <span id="account-available" tabindex="0"></span> · <span id="account-initial" tabindex="0"></span></span>
        <span id="account-balance-status">${i18n('deepseek.balanceUnavailable')}</span>
      </strong>
      <button id="btn-deepseek-web" title="${i18n('deepseek.webConnect')}" aria-label="${i18n('deepseek.webConnect')}">${i18n('deepseek.calibrateIcon')}</button>
    </div>
    <div class="progress-row" id="row-account-billing" style="display:none;">
      <div class="progress-labels"><span>${i18n('deepseek.webUsageLabel')}</span><span id="lbl-account-billing">—</span></div>
      <div class="progress-track" id="track-account-billing" tabindex="0"><div class="progress-fill" id="fill-account-billing" style="width:0%"></div></div>
    </div>
    ${isAutoDL ? `<div class="progress-row account-balance">
      <strong><span title="${i18n('autodl.spending30d')}">🌸 <span id="autodl-spent">—</span></span> ·
        <span title="${i18n('autodl.availableBalance')}">💰 <span id="autodl-available" aria-live="polite">—</span></span> ·
        <span title="${i18n('deepseek.totalLabel')}">🏠 <span id="autodl-total">—</span></span></strong>
      <button id="autodl-connect" class="autodl-connect" title="${i18n('autodl.connect')}" aria-label="${i18n('autodl.connect')}">🌏</button>
    </div>
    <div class="progress-row" title="${i18n('autodl.spendingHint')}">
      <div class="progress-labels"><span>🎯 ${i18n('autodl.spending30d')}</span><span id="autodl-spending-percent">—</span></div>
      <div class="progress-track" id="autodl-spending-track" tabindex="0" role="progressbar" aria-label="${i18n('autodl.spending30d')}">
        <div class="progress-fill" id="autodl-spending-fill" style="width:0%"></div>
      </div>
    </div>` : ''}
    <div id="deepseek-calendar-totals" class="deepseek-calendar-totals" style="${dailyCosts ? '' : 'display:none;'}" title="${websiteCostHelp}">
      <span title="${i18n('deepseek.dayWindow')}"><span aria-hidden="true">${i18n('deepseek.dayCostIcon')}</span><span id="deepseek-cost-day">—</span>/<span id="deepseek-cost-day-official" class="deepseek-official-cost">—</span></span>
      <span title="${i18n('deepseek.sevenDays')}"><span aria-hidden="true">${i18n('deepseek.weekCostIcon')}</span><span id="deepseek-cost-week">—</span>/<span id="deepseek-cost-week-official" class="deepseek-official-cost">—</span></span>
    </div>
    <div class="progress-row" id="row-5h" style="${isAutoDL || this.store.getState().quota?.has5hLimit === false ? 'display:none' : ''}">
      <div class="progress-labels">
        <span>${i18n(dailyCosts ? 'deepseek.dayWindow' : 'dashboard.window5h')}<span id="badge-5h" class="estimate-badge"></span></span>
        <span id="lbl-5h">—</span>
      </div>
      <div class="progress-track"><div class="progress-fill" id="fill-5h" style="width:0%"></div></div>
      <div class="progress-meta-row">
        <span class="progress-meta" id="meta-5h"></span>
        <span class="progress-cost" id="cost-5h"></span>
      </div>
    </div>
    <div class="progress-row" id="row-7d"${isAutoDL ? ' style="display:none"' : ''}>
      <div class="progress-labels">
        <span>${i18n(dailyCosts ? 'deepseek.sevenDays' : 'dashboard.window7d')}<span id="badge-7d" class="estimate-badge"></span></span>
        <span id="lbl-7d">—</span>
      </div>
      <div class="progress-track"><div class="progress-fill" id="fill-7d" style="width:0%"></div></div>
      <div class="progress-meta-row">
        <span class="progress-meta" id="meta-7d"></span>
        <span class="progress-cost" id="cost-7d"></span>
      </div>
    </div>
    <a id="codex-reset" class="provider-link" href="${activeProvider === 'gemini' ? ANTIGRAVITY_RESET_URL : CODEX_RESET_URL}" target="_blank" style="display:none"></a>
    <div class="progress-row" id="row-plan-month" style="${activeProvider === 'kimi' ? '' : 'display:none;'}">
      <div class="progress-labels"><span>${i18n(activeProvider === 'kimi' ? 'dashboard.kimiMonthTotal' : 'dashboard.planMonth')}</span><span id="lbl-plan-month">—</span></div>
      <div class="progress-track monthly-track">
        <div class="progress-fill" id="fill-plan-month" style="width:0%"></div>
        <span class="monthly-segment month-kimi" id="fill-month-kimi" tabindex="0" style="width:0%"></span>
        <span class="monthly-segment month-code" id="fill-month-code" tabindex="0" style="width:0%"></span>
      </div>
      <div class="month-legend" id="month-legend" style="display:none;">
        <span class="month-legend-item" id="legend-month-kimi" tabindex="0"><span class="month-swatch month-kimi" aria-hidden="true"></span><span id="legend-month-kimi-text">${i18n('dashboard.kimiMonthKimi')}</span></span>
        <span class="month-legend-item" id="legend-month-code" tabindex="0"><span class="month-swatch month-code" aria-hidden="true"></span><span id="legend-month-code-text">${i18n('dashboard.kimiMonthCodeLegend')}</span></span>
      </div>
      <div class="progress-meta-row"><span class="progress-meta" id="meta-plan-month">${activeProvider === 'kimi' ? i18n('kimi.monthlyUnavailable') : ''}</span></div>
      <a id="month-unavailable-link" class="provider-link" href="https://www.kimi.com/settings/subscription?tab=quota" target="_blank" style="${activeProvider === 'kimi' ? '' : 'display:none;'}">${i18n('kimi.viewMonthlyQuota')}</a>
      <button id="btn-kimi-membership" style="${activeProvider === 'kimi' ? '' : 'display:none;'}">${i18n('kimi.connectMembership')}</button>
    </div>
    <div class="progress-row" id="row-code-month" style="display:none;">
      <div class="progress-labels"><span id="label-code-month">${i18n('dashboard.kimiMonthCode')}</span><span id="lbl-code-month">—</span></div>
      <div class="progress-track"><div class="progress-fill" id="fill-code-month" style="width:0%"></div></div>
      <div class="progress-meta-row"><span class="progress-meta" id="meta-code-month"></span></div>
    </div>
    <div class="progress-row" id="row-fable-7d" style="${activeProvider === 'claude' ? '' : 'display:none;'}">
      <div class="progress-labels">
        <span>${i18n('dashboard.fable5Window')}</span>
        <span id="lbl-fable-7d">—</span>
      </div>
      <div class="progress-track"><div class="progress-fill" id="fill-fable-7d" style="width:0%"></div></div>
      <div class="progress-meta-row">
        <span class="progress-meta" id="meta-fable-7d"></span>
      </div>
    </div>
    <div class="progress-row" id="row-third-party-5h" style="display:none;">
      <div class="progress-labels">
        <span>${i18n('dashboard.thirdParty5hWindow')}</span>
        <span id="lbl-third-party-5h">—</span>
      </div>
      <div class="progress-track"><div class="progress-fill" id="fill-third-party-5h" style="width:0%"></div></div>
      <div class="progress-meta-row">
        <span class="progress-meta" id="meta-third-party-5h"></span>
      </div>
    </div>
    <div class="progress-row" id="row-third-party-7d" style="display:none;">
      <div class="progress-labels">
        <span>${i18n('dashboard.thirdParty7dWindow')}</span>
        <span id="lbl-third-party-7d">—</span>
      </div>
      <div class="progress-track"><div class="progress-fill" id="fill-third-party-7d" style="width:0%"></div></div>
      <div class="progress-meta-row">
        <span class="progress-meta" id="meta-third-party-7d"></span>
      </div>
    </div>
    <div class="memory-section" style="margin-top:10px;">
      <span style="display:flex;align-items:center;gap:20px;">
        <button class="detail-toggle" id="memory-toggle" style="font-size:0.85em;">🔺🖥️${i18n('dashboard.memoryUsage')}</button>
        <button class="detail-toggle" id="memory-save" style="font-size:0.85em;display:none;">💾</button>
        <button class="detail-toggle" id="memory-save-all" style="font-size:0.85em;display:none;">${i18n('dashboard.saveAll')}</button>
      </span>
      <div id="memory-body" style="display:none;margin-top:8px;">
        <table class="ccu-table" id="memory-table">
          <thead><tr><th>${i18n('dashboard.memoryModule')}</th><th>${i18n('dashboard.memorySize')}</th><th>${i18n('dashboard.memoryDescription')}</th></tr></thead>
          <tbody id="memory-tbody"></tbody>
        </table>
        <div style="margin-top:6px;font-size:0.85em;color:var(--vscode-descriptionForeground);text-align:right;">
          ${i18n('dashboard.memoryTotal')}: <span id="memory-total">—</span>
        </div>
      </div>
    </div>
  </div>

  <!-- Cost Curve -->
  <div class="card">
    <div class="card-title-row">
      <div class="card-title">${i18n('dashboard.costCurve')}</div>
      <button class="detail-toggle" id="costcurve-toggle">${i18n('dashboard.hide')}</button>
    </div>
    <div id="costcurve-body">
      <div class="placeholder">${i18n('dashboard.calculating')}</div>
    </div>
  </div>

  <!-- Pricing & Settings -->
  <div class="card">
    <div class="card-title-row">
      <div class="card-title">${i18n('dashboard.pricingSettings')}</div>
      <button class="detail-toggle" id="pricing-toggle">${i18n('dashboard.hide')}</button>
    </div>
    <div id="pricing-content"></div>
  </div>

  <!-- Detailed Usage -->
  <div class="card">
    <div class="card-title-row">
      <div class="card-title provider-heading">${i18n('dashboard.detailedUsage')} <span class="help-tip" tabindex="0" title="${i18n(dailyCosts ? 'deepseek.calendarHint' : 'usage.localScope')}" aria-label="${i18n(dailyCosts ? 'deepseek.calendarHint' : 'usage.localScope')}">${providerLogo}</span></div>
      <button class="detail-toggle" id="details-toggle">${i18n('dashboard.hide')}</button>
    </div>
    <div id="details-body">
      <div class="ccu-tabs" id="ccu-tabs">
        <button class="ccu-tab active" data-tab="w5h">${i18n(dailyCosts ? 'deepseek.dayWindow' : 'dashboard.range5h')}</button>
        <button class="ccu-tab" data-tab="w7d">${i18n(dailyCosts ? 'deepseek.sevenDays' : 'dashboard.range7d')}</button>
        <button class="ccu-tab" data-tab="w30d">${i18n('dashboard.window30d')}</button>
        <button class="ccu-tab" data-tab="today">${i18n('dashboard.today')}</button>
        <button class="ccu-tab" data-tab="month">${i18n('dashboard.thisMonth')}</button>
        <button class="ccu-tab" data-tab="all">${i18n('dashboard.allTime')}</button>
      </div>
      <div id="ccu-content">
        <div class="placeholder">${i18n('dashboard.calculating')}</div>
      </div>
    </div>
  </div>

  <!-- Usage History -->
  <div class="card">
    <div class="card-title-row">
      <div class="card-title">${i18n('dashboard.usageHistory')} (<span id="heatmap-days">—</span> ${i18n('dashboard.days')})</div>
      <button class="detail-toggle" id="history-toggle">${i18n('dashboard.hide')}</button>
    </div>
    <div id="history-body">
      <div class="ccu-tabs" id="history-tabs" style="margin-top:8px">
        <button class="ccu-tab active" data-range="5h">${i18n(dailyCosts ? 'deepseek.dayWindow' : 'dashboard.range5h')}</button>
        <button class="ccu-tab" data-range="7d">${i18n(dailyCosts ? 'deepseek.sevenDays' : 'dashboard.range7d')}</button>
        <button class="ccu-tab" data-range="30dwin">${i18n('dashboard.window30d')}</button>
        <button class="ccu-tab" data-range="30d">${i18n('dashboard.days30Daily')}</button>
      </div>
      <div id="heatmap-content">
        <div class="placeholder">${i18n('dashboard.loadingHistory')}</div>
      </div>
    </div>
  </div>

  <div class="footer" id="footer">—</div>

  <script nonce="${nonce}" src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();

    const CURRENCY_SYMBOL = '${config.currency.symbol}';

    const labels = {
      loading: '${i18n('dashboard.loading')}',
      quotaUnavailable: '${i18n('usage.quotaUnavailable')}',
      estimate: '${i18n('dashboard.estimate')}',
      justNow: '${i18n('dashboard.justNow')}',
      minutesAgo: '${i18n('dashboard.minutesAgo')}',
      lastUpdated: '${i18n('dashboard.lastUpdated')}',
      localEstimate: '${i18n('dashboard.localEstimate')}',
      cost: '${i18n('dashboard.cost')}',
      secondsAgo: '${i18n('dashboard.secondsAgo')}',
      refreshing: '${i18n('dashboard.refreshing')}',
      resetTime: '${i18n('tooltip.nextReset')}',
    };

    let lastFetchAt = 0;
    let currentIsLoading = false;
    let currentDisplayMode = 'percent';
    let lastData = null;
    let refreshing = false;
    let pricingOpen = true;
    let detailsOpen = true;
    let historyOpen = true;
    let costCurveOpen = true;
    let memoryOpen = false;
    let expandedMemoryRow = null;
    let chartHeightRatio = 0.4;
    let ccuTab = 'w5h';
    let historyRange = '5h';
    let historyViewMode = 'detail';
    let ccuExpandedDay = null;
    let ccuExpandedMonth = null;
    const ccuHourlyCache = new Map();
    const ccuDailyCache = new Map();

    function esc(str) {
      return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    function fmtNum(n) { return (isFinite(n) ? Math.round(n) : 0).toLocaleString('en-US'); }
    function fmtCurrency(n) { return CURRENCY_SYMBOL + (isFinite(n) ? n.toFixed(2) : '0.00'); }
    function fmtDateShort(iso) { const d = new Date(${dailyCosts} ? iso + 'T12:00:00' : iso); return (d.getMonth()+1) + '.' + d.getDate(); }
    function isSyntheticModel(model) { return String(model || '').trim().toLowerCase() === '<synthetic>'; }
    function modelRank(model) {
      const m = String(model || '').toLowerCase();
      if (m.includes('haiku')) return 0;
      if (m.includes('sonnet')) return 1;
      if (m.includes('opus')) return 2;
      return 10;
    }
    function compareModelNames(a, b) {
      const rankDiff = modelRank(a) - modelRank(b);
      if (rankDiff !== 0) return rankDiff;
      return String(a).localeCompare(String(b));
    }
    function heatmapColdWarmColor(t) {
      t = Math.max(0, Math.min(1, t));
      const c0 = [13, 71, 161];
      const c1 = [191, 54, 12];
      const r = Math.round(c0[0] + (c1[0] - c0[0]) * t);
      const g = Math.round(c0[1] + (c1[1] - c0[1]) * t);
      const b = Math.round(c0[2] + (c1[2] - c0[2]) * t);
      return 'rgb(' + r + ',' + g + ',' + b + ')';
    }

    function updateRefreshButton() {
      const btn = document.getElementById('btn-refresh');
      if (currentIsLoading) {
        const newText = '\u21bb ' + labels.refreshing;
        if (btn.textContent !== newText) btn.textContent = newText;
        btn.disabled = true;
        return;
      }
      btn.disabled = false;
      if (lastFetchAt === 0) {
        const newText = '${i18n('dashboard.refresh')}';
        if (btn.textContent !== newText) btn.textContent = newText;
        return;
      }
      const ageSec = Math.max(0, Math.floor((Date.now() - lastFetchAt) / 1000));
      const newText = '\u21bb ' + labels.secondsAgo.replace('{0}', ageSec);
      if (btn.textContent !== newText) btn.textContent = newText;
    }
    setInterval(updateRefreshButton, 1000);

    function fmtDuration(totalSeconds) {
      if (totalSeconds <= 0) return ' 0s';
      const days = Math.floor(totalSeconds / 86400);
      const hours = Math.floor((totalSeconds % 86400) / 3600);
      const mins = Math.floor((totalSeconds % 3600) / 60);
      const secs = totalSeconds % 60;
      const padSpace = (n) => String(n).padStart(2, ' ');
      const padZero = (n) => String(n).padStart(2, '0');
      if (days > 0) return padSpace(days) + 'd' + padZero(hours) + 'h';
      if (hours > 0) return padSpace(hours) + 'h' + padZero(mins) + 'm';
      if (mins > 0) return padSpace(mins) + 'm' + padZero(secs) + 's';
      return padSpace(secs) + 's';
    }

    function fmtReset(ms) {
      if (!ms || ms <= Date.now()) return '';
      const totalSeconds = Math.max(0, Math.floor((ms - Date.now()) / 1000));
      return labels.resetTime + ' ' + fmtDuration(totalSeconds);
    }

    document.getElementById('btn-signin').addEventListener('click', () => {
      vscode.postMessage({ type: 'signIn' });
    });
    document.getElementById('autodl-connect')?.addEventListener('click', () => vscode.postMessage({ type: 'signIn' }));
    document.getElementById('btn-refresh').addEventListener('click', () => {
      vscode.postMessage({ type: 'refresh' });
    });
    document.getElementById('btn-toggle').addEventListener('click', () => {
      vscode.postMessage({ type: 'toggleMode' });
    });
    document.getElementById('btn-lang').addEventListener('click', () => {
      vscode.postMessage({ type: 'toggleLanguage' });
    });
    document.getElementById('btn-settings').addEventListener('click', () => {
      vscode.postMessage({ type: 'openSettings' });
    });
    document.querySelectorAll('[data-provider-open]').forEach(button => {
      button.addEventListener('click', () => vscode.postMessage({ type: 'setProvider', payload: button.dataset.providerOpen }));
    });
    document.querySelectorAll('[data-provider-check]').forEach(checkbox => {
      checkbox.addEventListener('change', () => vscode.postMessage({ type: 'setStatusBarProvider', providerId: checkbox.dataset.providerCheck, checked: checkbox.checked }));
    });

    document.getElementById('pricing-toggle').addEventListener('click', togglePricing);
    document.getElementById('details-toggle').addEventListener('click', toggleDetails);
    document.getElementById('history-toggle').addEventListener('click', toggleHistory);
    document.getElementById('costcurve-toggle').addEventListener('click', toggleCostCurve);
    document.getElementById('memory-toggle').addEventListener('click', toggleMemory);
    document.getElementById('memory-save').addEventListener('click', () => {
      if (expandedMemoryRow) {
        vscode.postMessage({ type: 'saveMemoryDetail', payload: expandedMemoryRow });
      }
    });
    document.getElementById('memory-save-all').addEventListener('click', () => {
      vscode.postMessage({ type: 'saveAllMemoryDetail' });
    });
    document.getElementById('memory-tbody').addEventListener('click', (e) => {
      const row = e.target && e.target.closest && e.target.closest('tr[data-memory-row]');
      if (!row) return;
      const name = row.getAttribute('data-memory-row');
      if (!name) return;
      expandedMemoryRow = expandedMemoryRow === name ? null : name;
      if (lastData) renderCurrentUsage(lastData.usage, currentDisplayMode);
    });

    document.getElementById('ccu-tabs').addEventListener('click', (e) => {
      const btn = e.target && e.target.closest && e.target.closest('button.ccu-tab');
      if (!btn) return;
      const next = btn.getAttribute('data-tab');
      if (!next) return;
      ccuTab = next;
      document.querySelectorAll('#ccu-tabs .ccu-tab').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      renderCcu();
    });

    document.getElementById('history-tabs').addEventListener('click', (e) => {
      const btn = e.target && e.target.closest && e.target.closest('button.ccu-tab');
      if (!btn) return;
      const next = btn.getAttribute('data-range');
      if (!next) return;
      historyRange = next;
      document.querySelectorAll('#history-tabs .ccu-tab').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      if (lastData && lastData.heatmap) { updateHeatmap(lastData.heatmap); }
    });

    document.getElementById('ccu-content').addEventListener('click', (e) => {
      const t = e.target;
      if (!t || !t.closest) return;
      const dayRow = t.closest('[data-ccu-day]');
      if (dayRow) {
        const date = dayRow.getAttribute('data-ccu-day');
        if (date) toggleCcuDay(date);
        return;
      }
      const monthRow = t.closest('[data-ccu-month]');
      if (monthRow) {
        const month = monthRow.getAttribute('data-ccu-month');
        if (month) toggleCcuMonth(month);
      }
    });

    document.addEventListener('click', e => {
      const id = e.target && e.target.id;
      if (id === 'budget-configure-btn') { toggleBudgetConfig(); }
      else if (id === 'budget-save-btn') { saveBudget(); }
      else if (id === 'budget-clear-btn') { clearBudget(); }
      else if (id === 'pricing-settings-btn') { vscode.postMessage({ type: 'openSettings' }); }
      else if (e.target && e.target.closest && e.target.closest('#history-view-toggle')) { toggleHistoryView(); }
    });

    function toggleDetails() {
      detailsOpen = !detailsOpen;
      const el = document.getElementById('details-body');
      const btn = document.getElementById('details-toggle');
      if (el) el.style.display = detailsOpen ? '' : 'none';
      if (btn) btn.textContent = detailsOpen ? '${i18n('dashboard.hide')}' : '${i18n('dashboard.show')}';
    }

    function toggleHistoryView() {
      historyViewMode = historyViewMode === 'detail' ? 'total' : 'detail';
      const btn = document.getElementById('history-view-toggle');
      if (btn) btn.textContent = historyViewMode === 'detail' ? '${i18n('dashboard.viewTotal')}' : '${i18n('dashboard.viewDetail')}';
      if (lastData && lastData.heatmap) { updateHeatmap(lastData.heatmap); }
    }

    function toggleHistory() {
      historyOpen = !historyOpen;
      const el = document.getElementById('history-body');
      const btn = document.getElementById('history-toggle');
      if (el) el.style.display = historyOpen ? '' : 'none';
      if (btn) btn.textContent = historyOpen ? '${i18n('dashboard.hide')}' : '${i18n('dashboard.show')}';
    }

    function toggleCostCurve() {
      costCurveOpen = !costCurveOpen;
      const el = document.getElementById('costcurve-body');
      const btn = document.getElementById('costcurve-toggle');
      if (el) el.style.display = costCurveOpen ? '' : 'none';
      if (btn) btn.textContent = costCurveOpen ? '${i18n('dashboard.hide')}' : '${i18n('dashboard.show')}';
      if (costCurveOpen) renderCostCurveCard();
    }

    function togglePricing() {
      pricingOpen = !pricingOpen;
      const el = document.getElementById('pricing-content');
      const btn = document.getElementById('pricing-toggle');
      if (el) {
        el.style.display = pricingOpen ? '' : 'none';
        if (pricingOpen && lastData) {
          renderPricingContent(lastData.pricing, lastData.settings, lastData.modelPricing);
        }
      }
      if (btn) btn.textContent = pricingOpen ? '${i18n('dashboard.hide')}' : '${i18n('dashboard.show')}';
    }

    function toggleMemory() {
      memoryOpen = !memoryOpen;
      const el = document.getElementById('memory-body');
      const btn = document.getElementById('memory-toggle');
      const saveBtn = document.getElementById('memory-save');
      const saveAllBtn = document.getElementById('memory-save-all');
      if (el) el.style.display = memoryOpen ? '' : 'none';
      if (btn) {
        const totalText = lastData && lastData.usage && lastData.usage.memoryTotalBytes
          ? ' (' + fmtMemSize(lastData.usage.memoryTotalBytes) + ')'
          : '';
        btn.textContent = (memoryOpen ? '🔻🖥️' : '🔺🖥️') + '${i18n('dashboard.memoryUsage')}' + totalText;
      }
      if (saveBtn) saveBtn.style.display = (memoryOpen && expandedMemoryRow) ? '' : 'none';
      if (saveAllBtn) saveAllBtn.style.display = memoryOpen ? '' : 'none';
    }

    function renderMemoryDetail(name, usage) {
      const detailLabels = {
        'Store.usageEntries': '${i18n('dashboard.memoryDetail.usageEntries')}',
        'Store.localEstimate': '${i18n('dashboard.memoryDetail.localEstimate')}',
        'Store.quota': '${i18n('dashboard.memoryDetail.quota')}',
        'Store.storeOverhead': '${i18n('dashboard.memoryDetail.storeOverhead')}',
        'Store.estHistory': '${i18n('dashboard.memoryDetail.estHistory')}',
      };
      const baseTitle = detailLabels[name] || name;
      let title = baseTitle;
      let body = '';

      if (name === 'Store.usageEntries' && usage.memoryEntrySamples && usage.memoryEntrySamples.length > 0) {
        const x = usage.memoryEntrySamples.length;
        const y = usage.memoryEntryTotalCount || x;
        title = baseTitle + ' (' + x + '/' + y + ')';
        const headers = ['timestamp', 'inputOther', 'output', 'inputCacheRead', 'inputCacheCreation', 'cost', 'messageId', 'model'];
        const maxH = (usage.memoryDetailDisplayMaxRows || 40) * 22;
        body += '<div style="overflow-x:auto; max-height:' + maxH + 'px; overflow-y:auto;"><table class="ccu-table" style="margin:6px 0;font-size:0.78em;min-width:640px;"><thead><tr>' +
          headers.map(h => '<th>' + esc(h) + '</th>').join('') +
          '</tr></thead><tbody>';
        const cellMax = usage.memoryDetailCellMaxChars || 64;
        for (const s of usage.memoryEntrySamples) {
          body += '<tr>' +
            '<td class="ccu-key">' + fmtTimestamp(s.timestamp) + '</td>' +
            '<td class="ccu-num">' + fmtNum(s.inputOther) + '</td>' +
            '<td class="ccu-num">' + fmtNum(s.output) + '</td>' +
            '<td class="ccu-num">' + fmtNum(s.inputCacheRead) + '</td>' +
            '<td class="ccu-num">' + fmtNum(s.inputCacheCreation) + '</td>' +
            '<td class="ccu-num">' + (isFinite(s.cost) ? s.cost.toFixed(4) : '0.0000') + '</td>' +
            '<td class="ccu-key" title="' + esc(s.messageId || '') + '">' + esc(fmtCell(s.messageId, cellMax)) + '</td>' +
            '<td class="ccu-key">' + esc(fmtCell(s.model, cellMax)) + '</td>' +
            '</tr>';
        }
        body += '</tbody></table></div>';
      } else if (name === 'Store.localEstimate' && usage.memoryLocalEstimate) {
        const maxH = (usage.memoryDetailDisplayMaxRows || 40) * 22;
        const cellMax = usage.memoryDetailCellMaxChars || 64;
        body += '<div style="overflow-x:auto; max-height:' + maxH + 'px; overflow-y:auto;"><table class="ccu-table" style="margin:6px 0;font-size:0.82em;"><thead><tr><th>key</th><th>value</th><th>bytes (est.)</th></tr></thead><tbody>';
        const item = usage.memoryBreakdown && usage.memoryBreakdown.find(i => i.name === name);
        const entries = item && item.detailEntries ? item.detailEntries : [];
        let totalBytes = 0;
        for (const e of entries) {
          totalBytes += e.bytes;
          body += '<tr><td class="ccu-key">' + esc(fmtCell(e.label, cellMax)) + '</td><td class="ccu-num">' + esc(fmtCell(e.value, cellMax)) + '</td><td class="ccu-num">' + fmtNum(e.bytes) + '</td></tr>';
        }
        body += '<tr style="font-weight:600;border-top:2px solid var(--vscode-panel-border);"><td class="ccu-key">Total</td><td></td><td class="ccu-num">' + fmtNum(totalBytes) + '</td></tr>';
        body += '</tbody></table></div>';
      } else if (name === 'Store.quota' && usage.memoryQuota) {
        const maxH = (usage.memoryDetailDisplayMaxRows || 40) * 22;
        const cellMax = usage.memoryDetailCellMaxChars || 64;
        body += '<div style="overflow-x:auto; max-height:' + maxH + 'px; overflow-y:auto;"><table class="ccu-table" style="margin:6px 0;font-size:0.82em;"><thead><tr><th>key</th><th>value</th><th>bytes (est.)</th></tr></thead><tbody>';
        const item = usage.memoryBreakdown && usage.memoryBreakdown.find(i => i.name === name);
        const entries = item && item.detailEntries ? item.detailEntries : [];
        let totalBytes = 0;
        for (const e of entries) {
          totalBytes += e.bytes;
          let display = e.value;
          if (e.label.includes('At')) {
            const num = Number(e.value);
            if (!isNaN(num) && num > 1e12) {
              display = fmtTimestamp(num);
            }
          }
          body += '<tr><td class="ccu-key">' + esc(fmtCell(e.label, cellMax)) + '</td><td class="ccu-num">' + esc(fmtCell(display, cellMax)) + '</td><td class="ccu-num">' + fmtNum(e.bytes) + '</td></tr>';
        }
        body += '<tr style="font-weight:600;border-top:2px solid var(--vscode-panel-border);"><td class="ccu-key">Total</td><td></td><td class="ccu-num">' + fmtNum(totalBytes) + '</td></tr>';
        body += '</tbody></table></div>';
      } else if (name === 'Store.estHistory' && usage.estHistory && usage.estHistory.length > 0) {
        const x = usage.estHistory.length;
        const y = usage.estHistoryCount || x;
        title = baseTitle + ' (' + x + '/' + y + ')';
        const headers = ['timestamp', 'source', 'apiWeeklyPct', 'apiWindowPct', 'estimatedWeeklyPct', 'estimatedWindowPct', 'localCost7d', 'localCost5h', 'weeklyP', 'weeklyC', 'weeklyK', 'windowP', 'windowC', 'windowK', 'windowStartMs', 'weeklyStartMs'];
        const maxH = (usage.memoryDetailDisplayMaxRows || 40) * 22;
        const cellMax = usage.memoryDetailCellMaxChars || 64;
        body += '<div style="overflow-x:auto; max-height:' + maxH + 'px; overflow-y:auto;"><table class="ccu-table" style="margin:6px 0;font-size:0.78em;min-width:1400px;"><thead><tr>' +
          headers.map(h => '<th>' + esc(h) + '</th>').join('') +
          '</tr></thead><tbody>';
        for (const h of usage.estHistory) {
          body += '<tr>' +
            '<td class="ccu-key">' + fmtTimestamp(h.timestamp) + '</td>' +
            '<td class="ccu-key">' + esc(fmtCell(h.source, cellMax)) + '</td>' +
            '<td class="ccu-num">' + (h.apiWeeklyPct != null ? h.apiWeeklyPct.toFixed(4) : '-') + '</td>' +
            '<td class="ccu-num">' + (h.apiWindowPct != null ? h.apiWindowPct.toFixed(4) : '-') + '</td>' +
            '<td class="ccu-num">' + (isFinite(h.estimatedWeeklyPct) ? h.estimatedWeeklyPct.toFixed(4) : '0.0000') + '</td>' +
            '<td class="ccu-num">' + (isFinite(h.estimatedWindowPct) ? h.estimatedWindowPct.toFixed(4) : '0.0000') + '</td>' +
            '<td class="ccu-num">' + (isFinite(h.localCost7d) ? h.localCost7d.toFixed(4) : '0.0000') + '</td>' +
            '<td class="ccu-num">' + (isFinite(h.localCost5h) ? h.localCost5h.toFixed(4) : '0.0000') + '</td>' +
            '<td class="ccu-num">' + (isFinite(h.weeklyP) ? h.weeklyP.toFixed(4) : '0.0000') + '</td>' +
            '<td class="ccu-num">' + (isFinite(h.weeklyC) ? h.weeklyC.toFixed(4) : '0.0000') + '</td>' +
            '<td class="ccu-num">' + (isFinite(h.weeklyK) ? h.weeklyK.toFixed(4) : '0.0000') + '</td>' +
            '<td class="ccu-num">' + (isFinite(h.windowP) ? h.windowP.toFixed(4) : '0.0000') + '</td>' +
            '<td class="ccu-num">' + (isFinite(h.windowC) ? h.windowC.toFixed(4) : '0.0000') + '</td>' +
            '<td class="ccu-num">' + (isFinite(h.windowK) ? h.windowK.toFixed(4) : '0.0000') + '</td>' +
            '<td class="ccu-key">' + fmtTimestamp(h.windowStartMs) + '</td>' +
            '<td class="ccu-key">' + fmtTimestamp(h.weeklyStartMs) + '</td>' +
            '</tr>';
        }
        body += '</tbody></table></div>';
      } else if (name === 'Store.storeOverhead') {
        const maxH = (usage.memoryDetailDisplayMaxRows || 40) * 22;
        const cellMax = usage.memoryDetailCellMaxChars || 64;
        body += '<div style="overflow-x:auto; max-height:' + maxH + 'px; overflow-y:auto;"><table class="ccu-table" style="margin:6px 0;font-size:0.82em;"><thead><tr><th>component</th><th>value</th><th>bytes (est.)</th></tr></thead><tbody>';
        const overItem = usage.memoryBreakdown && usage.memoryBreakdown.find(i => i.name === name);
        const entries = overItem && overItem.detailEntries ? overItem.detailEntries : [];
        let totalBytes = 0;
        for (const e of entries) {
          body += '<tr>' +
            '<td class="ccu-key">' + esc(fmtCell(e.label, cellMax)) + '</td>' +
            '<td class="ccu-key">' + esc(fmtCell(e.value, cellMax)) + '</td>' +
            '<td class="ccu-num">' + (e.bytes != null ? fmtNum(e.bytes) : '') + '</td>' +
            '</tr>';
          if (e.bytes != null) totalBytes += e.bytes;
        }
        body += '<tr style="font-weight:600;border-top:2px solid var(--vscode-panel-border);"><td class="ccu-key">Total</td><td></td><td class="ccu-num">' + fmtNum(totalBytes) + '</td></tr>';
        body += '</tbody></table></div>';
      } else {
        body += '<div style="padding:6px 8px;font-size:0.82em;color:var(--vscode-descriptionForeground);">No detail available</div>';
      }
      return '<div style="background:var(--vscode-input-background);border:1px solid var(--vscode-panel-border);border-radius:4px;margin:2px 8px 6px;">' +
        '<div style="padding:4px 8px;font-weight:600;font-size:0.82em;border-bottom:1px solid var(--vscode-panel-border);">' + esc(title) + '</div>' +
        body +
        '</div>';
    }

    function fmtTimestamp(ms) {
      const d = new Date(ms);
      const yyyy = d.getFullYear();
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      const hh = String(d.getHours()).padStart(2, '0');
      const min = String(d.getMinutes()).padStart(2, '0');
      const ss = String(d.getSeconds()).padStart(2, '0');
      return yyyy + '-' + mm + '-' + dd + ' ' + hh + ':' + min + ':' + ss;
    }
    function fmtCell(str, maxChars) {
      if (!str) return '';
      const s = String(str);
      if (s.length <= maxChars) return s;
      return s.slice(0, maxChars) + '\u2026';
    }

    function fmtMemSize(bytes) {
      if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(2) + ' MB';
      if (bytes >= 1024) return (bytes / 1024).toFixed(2) + ' KB';
      return bytes + ' B';
    }

    function renderOfficialCurrentCost(msg) {
      if (!${dailyCosts} || !['5h', '7d'].includes(msg.window)) return;
      const node = document.getElementById(msg.window === '5h' ? 'deepseek-cost-day-official' : 'deepseek-cost-week-official');
      if (!node || node.__period !== msg.startMs) return;
      if (msg.status !== 'loading') {
        const text = msg.status === 'ready' && typeof msg.text === 'string' ? msg.text : '—';
        if (node.textContent !== text) node.textContent = text;
      }
      node.title = (${websiteStates}[msg.status] || '') + ' · ${websiteCostHelp}';
    }

    function renderAutoDLBalance(msg) {
      const node = document.getElementById('autodl-available');
      if (!node) return;
      if (msg.status !== 'loading') node.textContent = msg.status === 'ready' ? msg.text : '—';
      node.title = msg.status === 'ready' ? '${i18n('autodl.availableBalance')}' : ${websiteStates}[msg.status] || '';
      node.setAttribute('aria-label', msg.status === 'ready' ? msg.text : node.title);
      const connect = document.getElementById('autodl-connect');
      const label = connect.getAttribute('aria-label');
      connect.title = msg.status === 'ready' || !node.title ? label : label + ' · ' + node.title;
    }

    function renderAutoDLSpending(billing) {
      const track = document.getElementById('autodl-spending-track');
      if (!track) return;
      const pct = billing?.usedPct;
      const fill = Number.isFinite(pct) ? Math.min(100, Math.max(0, pct)) : 0;
      document.getElementById('autodl-spent').textContent = billing?.spentText ?? '—';
      document.getElementById('autodl-total').textContent = billing?.totalText ?? '—';
      document.getElementById('autodl-spending-percent').textContent = billing?.usedText ?? '—';
      document.getElementById('autodl-spending-fill').style.width = fill + '%';
      if (Number.isFinite(pct)) track.setAttribute('aria-valuenow', String(fill));
      else track.removeAttribute('aria-valuenow');
    }

    function renderCurrentUsage(usage, mode) {
      const memberButton = document.getElementById('btn-kimi-membership');
      if (memberButton) {
        memberButton.style.display = usage.providerType === 'kimi' && !usage.hasMonthlyLimit ? '' : 'none';
        memberButton.onclick = () => vscode.postMessage({ type: 'connectKimiMembership' });
      }
      const codeMonthLabel = document.getElementById('label-code-month');
      if (codeMonthLabel) codeMonthLabel.textContent = usage.monthlyCodeLabel || '';
      const balanceRow = document.getElementById('row-balance');
      if (balanceRow) balanceRow.style.display = usage.isBalanceProvider ? '' : 'none';
      const account = usage.isBalanceProvider ? usage.accountBilling : null;
      document.getElementById('account-amounts').style.display = account ? '' : 'none';
      const balanceStatus = document.getElementById('account-balance-status');
      balanceStatus.style.display = account ? 'none' : '';
      balanceStatus.textContent = usage.balanceText || '';
      ['account-spent', 'account-available', 'account-initial'].forEach((id, index) => {
        const node = document.getElementById(id);
        const item = account && account.items ? account.items[index] : null;
        node.textContent = item ? item.text : '';
        node.title = item ? item.label : '';
        node.ariaLabel = item ? item.label + ': ' + item.text : '';
      });
      document.getElementById('row-account-billing').style.display = account ? '' : 'none';
      document.getElementById('lbl-account-billing').textContent = account ? account.usedText : '';
      const accountFill = document.getElementById('fill-account-billing');
      accountFill.style.width = (account ? Math.max(0, Math.min(100, account.usedPct || 0)) : 0) + '%';
      accountFill.title = account ? account.details : '';
      document.getElementById('track-account-billing').title = account ? account.summary + '\\n' + account.details : '';
      document.getElementById('track-account-billing').ariaLabel = account ? account.details : '';
      for (const [id, text] of [['day', usage.cost5hText || ''], ['week', usage.cost7dText || '']]) {
        const node = document.getElementById('deepseek-cost-' + id);
        if (node.textContent !== text) node.textContent = text;
      }
      for (const [id, startMs] of [['day', usage.officialCostDayStartMs], ['week', usage.officialCostWeekStartMs]]) {
        const node = document.getElementById('deepseek-cost-' + id + '-official');
        if (node && node.__period !== startMs) {
          node.__period = startMs;
          node.textContent = '—';
          node.title = '${websiteCostHelp}';
        }
      }
      document.getElementById('btn-deepseek-web').onclick = () => vscode.postMessage({ type: 'connectDeepseekWeb' });
      document.getElementById('row-5h').style.display = usage.has5hLimit === false ? 'none' : '';
      const w5h = Math.min(100, usage.utilization5h * 100 || 0);
      const w7d = Math.min(100, usage.utilization7d * 100 || 0);
      const isEstimate = usage.dataSource === 'local-only' || usage.dataSource === 'stale';

      const fill5h = document.getElementById('fill-5h');
      fill5h.style.width = w5h + '%';
      fill5h.className = 'progress-fill' + (w5h >= 75 ? ' warning' : '') + (w5h >= 90 ? ' error' : '');
      const lbl5h = document.getElementById('lbl-5h');
      if (mode === 'absolute' && usage.has5hLimit && !usage.percentOnly) {
        lbl5h.textContent = usage.used5h + ' / ' + usage.limit5h;
      } else {
        lbl5h.textContent = w5h.toFixed(2) + '%';
      }
      document.getElementById('badge-5h').textContent = isEstimate ? labels.estimate : '';
      document.getElementById('meta-5h').textContent = usage.resetIn5hText || '';
      document.getElementById('cost-5h').textContent = labels.cost + usage.cost5hText;

      const fill7d = document.getElementById('fill-7d');
      fill7d.style.width = w7d + '%';
      fill7d.className = 'progress-fill' + (w7d >= 75 ? ' warning' : '') + (w7d >= 90 ? ' error' : '');
      const lbl7d = document.getElementById('lbl-7d');
      if (mode === 'absolute' && usage.has7dLimit && !usage.percentOnly) {
        lbl7d.textContent = usage.used7d + ' / ' + usage.limit7d;
      } else {
        lbl7d.textContent = w7d.toFixed(2) + '%';
      }
      document.getElementById('badge-7d').textContent = isEstimate ? labels.estimate : '';
      document.getElementById('meta-7d').textContent = usage.resetIn7dText || '';
      const earlyReset = document.getElementById('codex-reset');
      earlyReset.textContent = usage.codexResetText || '';
      earlyReset.style.display = usage.codexResetText ? 'block' : 'none';
      document.getElementById('cost-7d').textContent = labels.cost + usage.cost7dText;

      const quotaWarning = document.getElementById('quota-warning');
      quotaWarning.style.display = usage.providerType === 'autodl' || (usage.quotaAvailable && !usage.quotaError) ? 'none' : '';
      quotaWarning.textContent = '⚠ ' + (usage.quotaError || (usage.isBalanceProvider ? usage.balanceText : labels.quotaUnavailable));
      for (const id of ['5h', '7d']) {
        document.getElementById('lbl-' + id).style.color = '';
        if (!usage.quotaAvailable || (id === '7d' && usage.weeklyQuotaAvailable === false)) {
          const label = document.getElementById('lbl-' + id);
          label.textContent = '⚠ —';
          label.style.color = 'var(--vscode-errorForeground)';
          document.getElementById('fill-' + id).style.width = '0%';
          document.getElementById('meta-' + id).textContent = '';
          document.getElementById('badge-' + id).textContent = '';
        }
      }

      const weeklyRow = document.getElementById('row-7d');
      if (weeklyRow) weeklyRow.style.display = usage.weeklyQuotaAvailable === false ? 'none' : '';
      for (const [id, available, utilization, resetText] of [
        ['plan-month', usage.hasMonthlyLimit, usage.utilizationMonth, usage.resetInMonthText],
        ['code-month', usage.hasMonthlyCodeLimit, usage.utilizationCodeMonth, usage.resetInCodeMonthText],
      ]) {
        const row = document.getElementById('row-' + id);
        const showUnavailable = id === 'plan-month' && usage.providerType === 'kimi' && !available;
        if (row) row.style.display = available || showUnavailable ? '' : 'none';
        if (showUnavailable) {
          document.getElementById('lbl-' + id).textContent = '\u2014';
          document.getElementById('fill-' + id).style.width = '0%';
          document.getElementById('meta-' + id).textContent = usage.monthlyUnavailableText || '';
        }
        if (available) {
          const month = Math.max(0, Math.min(100, utilization * 100 || 0));
          document.getElementById('fill-' + id).style.width = month + '%';
          document.getElementById('lbl-' + id).textContent = month.toFixed(2) + '%';
          document.getElementById('meta-' + id).textContent = resetText || '';
        }
      }

      const breakdown = usage.hasMonthlyLimit ? usage.monthlyBreakdown : null;
      document.getElementById('month-legend').style.display = breakdown ? '' : 'none';
      document.getElementById('fill-plan-month').style.display = breakdown ? 'none' : '';
      if (breakdown) document.getElementById('row-code-month').style.display = 'none';
      for (const kind of ['kimi', 'code']) {
        const segment = document.getElementById('fill-month-' + kind);
        const legend = document.getElementById('legend-month-' + kind);
        const details = breakdown ? breakdown[kind + 'Text'] : '';
        segment.style.width = (breakdown ? breakdown[kind + 'Pct'] : 0) + '%';
        segment.title = details;
        segment.ariaLabel = details;
        segment.tabIndex = breakdown && breakdown[kind + 'Pct'] > 0 ? 0 : -1;
        document.getElementById('legend-month-' + kind + '-text').textContent = breakdown ? breakdown[kind + 'Legend'] : '';
        legend.title = details;
        legend.ariaLabel = details;
      }

      const monthLink = document.getElementById('month-unavailable-link');
      if (monthLink) monthLink.style.display = usage.providerType === 'kimi' && !usage.hasMonthlyLimit ? '' : 'none';

      const fableRow = document.getElementById('row-fable-7d');
      if (fableRow) {
        fableRow.style.display = usage.hasFable7dLimit ? '' : 'none';
      }
      if (usage.hasFable7dLimit) {
        const wFable7d = Math.min(100, usage.utilizationFable7d * 100 || 0);
        const fillFable7d = document.getElementById('fill-fable-7d');
        fillFable7d.style.width = wFable7d + '%';
        fillFable7d.className = 'progress-fill' + (wFable7d >= 75 ? ' warning' : '') + (wFable7d >= 90 ? ' error' : '');
        document.getElementById('lbl-fable-7d').textContent = wFable7d.toFixed(2) + '%';
        document.getElementById('meta-fable-7d').textContent = usage.resetInFable7dText || '';
      }
      for (const [id, available, utilization, resetText] of [
        ['third-party-5h', usage.hasThirdParty5hLimit, usage.utilizationThirdParty5h, usage.resetInThirdParty5hText],
        ['third-party-7d', usage.hasThirdParty7dLimit, usage.utilizationThirdParty7d, usage.resetInThirdParty7dText],
      ]) {
        const tpRow = document.getElementById('row-' + id);
        if (tpRow) tpRow.style.display = available ? '' : 'none';
        if (available) {
          const pct = Math.max(0, Math.min(100, utilization * 100 || 0));
          const fill = document.getElementById('fill-' + id);
          fill.style.width = pct + '%';
          fill.className = 'progress-fill' + (pct >= 75 ? ' warning' : '') + (pct >= 90 ? ' error' : '');
          document.getElementById('lbl-' + id).textContent = pct.toFixed(2) + '%';
          document.getElementById('meta-' + id).textContent = resetText || '';
        } else {
          const fill = document.getElementById('fill-' + id);
          if (fill) { fill.style.width = '0%'; fill.className = 'progress-fill'; }
          const lbl = document.getElementById('lbl-' + id);
          if (lbl) lbl.textContent = '\u2014';
          const meta = document.getElementById('meta-' + id);
          if (meta) meta.textContent = '';
        }
      }

      // Memory breakdown
      const memBtn = document.getElementById('memory-toggle');
      const memBody = document.getElementById('memory-body');
      const memTbody = document.getElementById('memory-tbody');
      const memTotal = document.getElementById('memory-total');
      const memSave = document.getElementById('memory-save');
      if (memBtn && usage.memoryTotalBytes != null) {
        memBtn.textContent = (memoryOpen ? '🔻🖥️' : '🔺🖥️') + '${i18n('dashboard.memoryUsage')}' + ' (' + fmtMemSize(usage.memoryTotalBytes) + ')';
      }
      if (memTbody && usage.memoryBreakdown) {
        let html = '';
        for (const item of usage.memoryBreakdown) {
          const isExpanded = expandedMemoryRow === item.name;
          html += '<tr class="ccu-row" data-memory-row="' + esc(item.name) + '">' +
            '<td class="ccu-key">' + esc(item.name) + '</td>' +
            '<td class="ccu-num">' + fmtMemSize(item.bytes) + '</td>' +
            '<td style="text-align:left;font-size:0.85em;color:var(--vscode-descriptionForeground);">' + esc(item.description) + '</td>' +
            '</tr>';
          if (isExpanded) {
            html += '<tr><td colspan="3" style="padding:0;border:none;">' + renderMemoryDetail(item.name, usage) + '</td></tr>';
          }
        }
        memTbody.innerHTML = html;
      }
      if (memTotal && usage.memoryTotalBytes != null) {
        memTotal.textContent = fmtMemSize(usage.memoryTotalBytes);
      }
      if (memBody) {
        memBody.style.display = memoryOpen ? '' : 'none';
      }
      if (memSave) {
        memSave.style.display = (memoryOpen && expandedMemoryRow) ? '' : 'none';
      }
      const memSaveAll = document.getElementById('memory-save-all');
      if (memSaveAll) {
        memSaveAll.style.display = memoryOpen ? '' : 'none';
      }
    }

    // ---- Pricing & Settings ----
    function renderPricingContent(pricing, settings, modelPricing) {
      const el = document.getElementById('pricing-content');
      if (!el || !pricing) return;
      const providerLabel = settings.provider === 'openai' ? 'OpenAI' : settings.provider;
      const apiStatus = settings.apiEnabled
        ? '<span class="settings-badge ok">' + '${i18n('dashboard.apiEnabled')}' + '</span>'
        : '<span class="settings-badge warn">' + '${i18n('dashboard.apiDisabled')}' + '</span>';
      const cacheMins = Math.round(settings.cacheTtlSeconds / 60);
      const officialLinkLabel = '${i18n('dashboard.officialPricing')}';
      const officialUrl = esc(settings.officialUrl || 'https://platform.kimi.com/docs/pricing/chat-k26');
      const officialDate = esc(settings.officialDate || '2026-05-13');
      let html =
        '<div class="settings-row">' +
        '<a href="' + officialUrl + '" target="_blank" class="settings-badge" style="text-decoration:none;cursor:pointer;">' + esc(providerLabel) + '</a>' +
        apiStatus +
        '<span class="settings-badge">${i18n('dashboard.cacheTtl')}: ' + cacheMins + 'm</span>' +
        '</div>' +
        '<div style="margin-top:8px;display:flex;gap:12px;align-items:center;">' +
        '<button class="configure-link" id="pricing-settings-btn">${i18n('dashboard.editSettings')}</button>' +
        '<a href="' + officialUrl + '" target="_blank" class="configure-link" style="text-decoration:none;">' + officialLinkLabel + ' [' + officialDate + ']</a>' +
        '</div>';
      el.innerHTML = html;
    }

    // ---- Detailed Usage ----
    function renderCcuSummary(data) {
      if (!data) return '<div class="placeholder">${i18n('dashboard.noData')}</div>';
      const rows = [
        ['${i18n('dashboard.totalTokens')}', fmtNum(data.totalTokens)],
        ['${costLabel}', fmtCurrency(data.totalCost)],
        ['${i18n('dashboard.messages')}', fmtNum(data.messageCount)],
        ['${i18n('dashboard.inputTokens')}', fmtNum(data.totalInputTokens)],
        ['${i18n('dashboard.outputTokens')}', fmtNum(data.totalOutputTokens)],
        ['${i18n('dashboard.cacheCreate')}', fmtNum(data.totalCacheCreationTokens)],
        ['${i18n('dashboard.cacheRead')}', fmtNum(data.totalCacheReadTokens)],
      ];
      return '<div class="summary-grid">' +
        rows.map(r => '<div class="summary-item"><div class="label">' + esc(r[0]) + '</div><div class="value">' + esc(r[1]) + '</div></div>').join('') +
        '</div>';
    }

    function renderModelBreakdown(data) {
      if (!data || !data.modelBreakdown) return '';
      const entries = Object.entries(data.modelBreakdown).filter(([model]) => !isSyntheticModel(model));
      if (entries.length === 0) return '';
      entries.sort((a, b) => compareModelNames(a[0], b[0]) || ((b[1].cost || 0) - (a[1].cost || 0)));
      return '<div class="model-breakdown"><div class="section-title">${i18n('dashboard.modelBreakdown')}</div><div class="model-list">' +
        entries.map(([model, m]) => {
          return '<div class="model-item"><div class="model-header"><span class="model-name">' + esc(model) + '</span><span class="model-cost">' + fmtCurrency(m.cost) + '</span></div>' +
            '<div class="model-metrics">' +
            '<div class="model-metric"><div class="model-metric-val">${i18n('dashboard.input')}: ' + fmtNum(m.inputTokens) + '</div><div class="model-metric-rate"></div></div>' +
            '<div class="model-metric"><div class="model-metric-val">${i18n('dashboard.output')}: ' + fmtNum(m.outputTokens) + '</div><div class="model-metric-rate"></div></div>' +
            '<div class="model-metric"><div class="model-metric-val">${i18n('dashboard.cacheCreate')}: ' + fmtNum(m.cacheCreationTokens) + '</div><div class="model-metric-rate"></div></div>' +
            '<div class="model-metric"><div class="model-metric-val">${i18n('dashboard.cacheRead')}: ' + fmtNum(m.cacheReadTokens) + '</div><div class="model-metric-rate"></div></div>' +
            '<div class="model-metric"><div class="model-metric-val">${i18n('dashboard.messages')}: ' + fmtNum(m.count) + '</div><div class="model-metric-rate"></div></div>' +
            '</div></div>';
        }).join('') +
        '</div></div>';
    }

    function renderBreakdownTable(rows, kind) {
      if (!rows || rows.length === 0) return '';
      const isHourly = kind === 'hourly';
      const header = isHourly ? '${i18n('dashboard.hourlyBreakdown')}' : (kind === 'daily' ? '${i18n('dashboard.dailyBreakdown')}' : '${i18n('dashboard.monthlyBreakdown')}');
      const firstCol = isHourly ? '${i18n('dashboard.hour')}' : '${i18n('dashboard.date')}';
      return '<div class="breakdown"><div class="section-title">' + header + '</div>' +
        '<table class="ccu-table"><thead><tr>' +
        '<th>' + firstCol + '</th>' +
        '<th>${costLabel}</th>' +
        '<th>${i18n('dashboard.inputTokens')}</th>' +
        '<th>${i18n('dashboard.outputTokens')}</th>' +
        '<th>${i18n('dashboard.cacheCreate')}</th>' +
        '<th>${i18n('dashboard.cacheRead')}</th>' +
        '<th>${i18n('dashboard.messages')}</th>' +
        '</tr></thead><tbody>' +
        rows.map(r => {
          const key = isHourly ? r.hour : r.date;
          const attr = isHourly ? '' : (kind === 'daily' ? (' data-ccu-day="' + key + '"') : (' data-ccu-month="' + key + '"'));
          return '<tr class="ccu-row"' + attr + '>' +
            '<td class="ccu-key">' + esc(key) + '</td>' +
            '<td class="ccu-cost">' + fmtCurrency(r.data.totalCost) + '</td>' +
            '<td class="ccu-num">' + fmtNum(r.data.totalInputTokens) + '</td>' +
            '<td class="ccu-num">' + fmtNum(r.data.totalOutputTokens) + '</td>' +
            '<td class="ccu-num">' + fmtNum(r.data.totalCacheCreationTokens) + '</td>' +
            '<td class="ccu-num">' + fmtNum(r.data.totalCacheReadTokens) + '</td>' +
            '<td class="ccu-num">' + fmtNum(r.data.messageCount) + '</td>' +
            '</tr>';
        }).join('') +
        '</tbody></table></div>';
    }

    function toggleCcuDay(date) {
      if (ccuExpandedDay === date) { ccuExpandedDay = null; renderCcu(); return; }
      ccuExpandedDay = date;
      if (!ccuHourlyCache.has(date)) {
        vscode.postMessage({ type: 'getHourlyData', date });
      }
      renderCcu();
    }

    function toggleCcuMonth(month) {
      if (ccuExpandedMonth === month) { ccuExpandedMonth = null; renderCcu(); return; }
      ccuExpandedMonth = month;
      if (!ccuDailyCache.has(month)) {
        vscode.postMessage({ type: 'getDailyData', month });
      }
      renderCcu();
    }

    function renderCcu() {
      const root = document.getElementById('ccu-content');
      if (!root) return;
      const d = lastData && lastData.dashboard;
      if (!d) { root.innerHTML = '<div class="placeholder">${i18n('dashboard.calculating')}</div>'; return; }

      if (ccuTab === 'today') {
        const localTodayKey = (() => { const n = new Date(); const yyyy = n.getFullYear(); const mm = String(n.getMonth()+1).padStart(2,'0'); const dd = String(n.getDate()).padStart(2,'0'); return yyyy+'-'+mm+'-'+dd; })();
        const hourlyPre = Array.isArray(d.hourlyForToday) ? d.hourlyForToday : [];
        const hourly = hourlyPre.length > 0 ? hourlyPre : (ccuHourlyCache.get(localTodayKey) || null);
        if (!hourly && !ccuHourlyCache.has(localTodayKey)) {
          vscode.postMessage({ type: 'getHourlyData', date: localTodayKey });
        }
        const hourlyBlock = hourly ? renderBreakdownTable(hourly, 'hourly') : '<div class="placeholder">${i18n('dashboard.calculating')}</div>';
        root.innerHTML = renderCcuSummary(d.today) + renderModelBreakdown(d.today) + hourlyBlock;
        return;
      }

      if (ccuTab === 'w5h') {
        root.innerHTML = renderCcuSummary(d.window5h) + renderModelBreakdown(d.window5h);
        return;
      }
      if (ccuTab === 'w7d') {
        root.innerHTML = renderCcuSummary(d.window7d) + renderModelBreakdown(d.window7d);
        return;
      }
      if (ccuTab === 'w30d') {
        root.innerHTML = renderCcuSummary(d.window30d) + renderModelBreakdown(d.window30d);
        return;
      }
      if (ccuTab === 'month') {
        const daily = d.dailyForThisMonth || [];
        const expanded = ccuExpandedDay
          ? (ccuHourlyCache.get(ccuExpandedDay) ? renderBreakdownTable(ccuHourlyCache.get(ccuExpandedDay), 'hourly') : '<div class="placeholder">${i18n('dashboard.calculating')}</div>')
          : '';
        root.innerHTML = renderCcuSummary(d.thisMonth) + renderModelBreakdown(d.thisMonth) + renderBreakdownTable(daily, 'daily') + expanded;
        return;
      }
      const months = d.monthlyForAllTime || [];
      const expandedDaily = ccuExpandedMonth
        ? (ccuDailyCache.get(ccuExpandedMonth) ? renderBreakdownTable(ccuDailyCache.get(ccuExpandedMonth), 'daily') : '<div class="placeholder">${i18n('dashboard.calculating')}</div>')
        : '';
      const expandedHourly = ccuExpandedDay && ccuHourlyCache.get(ccuExpandedDay)
        ? renderBreakdownTable(ccuHourlyCache.get(ccuExpandedDay), 'hourly')
        : '';
      root.innerHTML = renderCcuSummary(d.allTime) + renderModelBreakdown(d.allTime) + renderBreakdownTable(months, 'month') + expandedDaily + expandedHourly;
    }

    // ---- Heatmap ----
    const heatmapLayout = ${calculateHeatmapLayout.toString()};
    let heatmapColumns = 0;
    function fitHeatmaps() {
      const content = document.getElementById('heatmap-content');
      const pair = content && content.querySelector('.heatmap-pair');
      if (!pair || !heatmapColumns || !content.getBoundingClientRect) return;
      const width = content.getBoundingClientRect().width;
      if (!(width > 0)) return;
      const layout = heatmapLayout(width, heatmapColumns);
      pair.style.setProperty('--hm-cell-size', layout.cellSize + 'px');
      pair.style.setProperty('--hm-gap', layout.cellGap + 'px');
      pair.style.setProperty('--hm-pair-gap', layout.pairGap + 'px');
      pair.style.setProperty('--hm-calendar-width', layout.calendarWidth + 'px');
    }
    let hourlyChartTokens = null;
    let hourlyChartCost = null;

    function setCanvasHalfHeight(canvas, chart) {
      if (!canvas || !canvas.getBoundingClientRect) return;
      const w = canvas.getBoundingClientRect().width || canvas.clientWidth || 0;
      if (w > 0) {
        const ratio = Math.max(0.2, Math.min(1, Number(chartHeightRatio) || 0.4));
        const height = Math.max(80, Math.round(w * ratio));
        const aspectRatio = w / height;
        if (!chart) {
          canvas.height = height;
        } else if (chart.options.aspectRatio !== aspectRatio) {
          chart.options.aspectRatio = aspectRatio;
          chart.resize();
        }
        return aspectRatio;
      }
    }

    function buildHeatmapCalendarHtml(daily, getVal, fmtTitle) {
      const vals = daily.map(getVal);
      const maxV = Math.max(...vals, 0);
      const minV = Math.min(...vals);
      const span = maxV - minV;
      const firstDow = new Date(daily[0].date + 'T12:00:00').getDay();
      const monthLabels = [];
      const allCells = [...Array(firstDow).fill(null), ...daily];
      const numCols = Math.ceil(allCells.length / 7);
      let lastMonth = -1;
      for (let col = 0; col < numCols; col++) {
        let label = '';
        for (let row = 0; row < 7; row++) {
          const cell = allCells[col * 7 + row];
          if (cell) {
            const dd = new Date(cell.date + 'T12:00:00');
            const m = dd.getMonth();
            if (m !== lastMonth && (dd.getDate() <= 7 || col === 0)) {
              label = dd.toLocaleString('default', { month: 'short' });
              lastMonth = m;
            }
            break;
          }
        }
        if (label) monthLabels.push({ col, label });
      }
      const headerHtml = monthLabels.map((month, index) => {
        const nextCol = index + 1 < monthLabels.length ? monthLabels[index + 1].col : numCols;
        return '<div class="hm-col-label" style="grid-column:' + (month.col + 1) + ' / span ' + (nextCol - month.col) + '" title="' + esc(month.label) + '">' + esc(month.label) + '</div>';
      }).join('');
      let gridHtml = '';
      for (let i = 0; i < firstDow; i++) {
        gridHtml += '<div class="hm-cell l-empty"></div>';
      }
      for (const day of daily) {
        const v = getVal(day);
        const tt = span > 0 ? (v - minV) / span : (maxV > 0 && v >= maxV ? 1 : 0);
        const bg = v === 0 && maxV === 0
          ? 'var(--vscode-editor-background)'
          : heatmapColdWarmColor(tt);
        const border = '1px solid var(--vscode-panel-border)';
        const title = fmtTitle(day, v);
        gridHtml += '<div class="hm-cell" style="background-color:' + bg + ';border:' + border + '" title="' + esc(title) + '"></div>';
      }
      const scaleText = '${i18n('dashboard.heatmapScale')}: ' + fmtNum(minV) + ' \u2192 ' + fmtNum(maxV);
      return { headerHtml, gridHtml, scaleText, columns: numCols };
    }

    function updateHeatmap(heatmap) {
      const el = document.getElementById('heatmap-content');
      const daysEl = document.getElementById('heatmap-days');
      if (!heatmap || !heatmap.daily || heatmap.daily.length === 0) {
        el.__heatmapStatic = null;
        heatmapColumns = 0;
        if (daysEl) daysEl.textContent = '0';
        try { hourlyChartTokens?.destroy(); } catch { /* Chart cleanup must not block history recovery. */ }
        try { hourlyChartCost?.destroy(); } catch { /* Chart cleanup must not block history recovery. */ }
        hourlyChartTokens = null;
        hourlyChartCost = null;
        el.innerHTML = '<div class="placeholder">${i18n('dashboard.noUsageHistory')}</div>';
        return;
      }
      const daily = heatmap.daily;
      const byModel = historyRange === '5h'
        ? (heatmap.cycles5hByModel || [])
        : historyRange === '7d'
          ? (heatmap.cycles7dByModel || [])
          : historyRange === '30dwin'
            ? (heatmap.cycles30dByModel || [])
            : (heatmap.dailyByModel || []);
      if (daysEl) daysEl.textContent = daily.length;

      const tokCal = buildHeatmapCalendarHtml(
        daily,
        d => d.tokensTotal,
        (day, v) => day.date + ': ' + fmtNum(v) + ' tok' + (day.sessionCount > 0 ? ' (' + day.sessionCount + ' ${i18n('dashboard.msgs')})' : ''),
      );
      heatmapColumns = tokCal.columns;
      const costCal = buildHeatmapCalendarHtml(
        daily,
        d => d.cost,
        (day, v) => day.date + ': ' + fmtCurrency(v) + (day.sessionCount > 0 ? ' (' + day.sessionCount + ' ${i18n('dashboard.msgs')})' : ''),
      );

      const coldWarmLegend =
        '<div class="heatmap-legend">${i18n('dashboard.less')} ' +
        '<span style="display:inline-block;width:48px;height:10px;background:linear-gradient(90deg,' + heatmapColdWarmColor(0) + ',' + heatmapColdWarmColor(1) + ');border-radius:2px;vertical-align:middle"></span> ' +
        '${i18n('dashboard.more')}</div>';

      const costs = daily.map(d => d.cost);
      const costScalePlain = '${i18n('dashboard.heatmapScale')}: ' + fmtCurrency(Math.min(...costs)) + ' \u2192 ' + fmtCurrency(Math.max(...costs));

      const nextStatic =
        '<span class="heatmap-hint help-tip" tabindex="0" title="${i18n('dashboard.heatmapColdWarmHint')} ${i18n('dashboard.heatmapLocalTzHint')}">${providerLogo} ${i18n('dashboard.help')}</span>' +
        '<div class="heatmap-pair">' +
          '<div class="heatmap-block">' +
            '<div class="heatmap-section-title">${i18n('dashboard.heatmapTokensTitle')}</div>' +
            '<div class="heatmap-scale" id="hm-scale-tok"></div>' +
            '<div class="heatmap-container"><div class="hm-header" id="hm-header-tok"></div><div class="heatmap-grid" id="hm-grid-tok"></div></div>' +
            coldWarmLegend +
          '</div>' +
          '<div class="heatmap-block">' +
            '<div class="heatmap-section-title">${i18n('dashboard.heatmapCostTitle')}</div>' +
            '<div class="heatmap-scale" id="hm-scale-usd"></div>' +
            '<div class="heatmap-container"><div class="hm-header" id="hm-header-usd"></div><div class="heatmap-grid" id="hm-grid-usd"></div></div>' +
            coldWarmLegend +
          '</div>' +
        '</div>' +
        '<div style="display:flex;justify-content:flex-end;margin:8px 0 4px"><button class="detail-toggle" id="history-view-toggle">${i18n('dashboard.viewTotal')}</button></div>' +
        '<div class="hourly-title">${i18n('dashboard.dailyChartTokens')}</div>' +
        '<canvas id="hourlyChartTokens" height="200"></canvas>' +
        '<div class="hourly-title">${i18n('dashboard.dailyChartCost')}</div>' +
        '<canvas id="hourlyChartCost" height="200"></canvas>';

      if (!el.__heatmapStatic || el.__heatmapStatic !== nextStatic) {
        el.innerHTML = nextStatic;
        el.__heatmapStatic = nextStatic;
      }

      fitHeatmaps();
      const sTok = document.getElementById('hm-scale-tok');
      const sUsd = document.getElementById('hm-scale-usd');
      const hTok = document.getElementById('hm-header-tok');
      const hUsd = document.getElementById('hm-header-usd');
      const gTok = document.getElementById('hm-grid-tok');
      const gUsd = document.getElementById('hm-grid-usd');
      if (sTok) sTok.textContent = tokCal.scaleText;
      if (sUsd) sUsd.textContent = costScalePlain;
      if (hTok) hTok.innerHTML = tokCal.headerHtml;
      if (gTok) gTok.innerHTML = tokCal.gridHtml;
      if (hUsd) hUsd.innerHTML = costCal.headerHtml;
      if (gUsd) gUsd.innerHTML = costCal.gridHtml;

      if (byModel.length > 0 && typeof Chart !== 'undefined') {
        const style = getComputedStyle(document.body);
        const fg = style.getPropertyValue('--vscode-editor-foreground').trim() || '#cccccc';
        const labels = historyRange === '5h'
          ? byModel.map(d => {
            const s = String(d.date);
            const p = s.split(' ');
            if (p.length === 2) {
              const md = fmtDateShort(p[0]);
              const hh = p[1].split(':')[0];
              return md + '-' + hh;
            }
            return s;
          })
          : byModel.map(d => fmtDateShort(d.date));
        const xTicks = { color: fg, font: { size: 8 }, maxRotation: 50, autoSkip: true, maxTicksLimit: 16 };

        // Dynamic model colors
        const presetColors = ['#7c4dff', '#00a8e8', '#00c853', '#ff9800', '#ff5252', '#448aff'];
        const allModels = new Set();
        byModel.forEach(d => Object.keys(d.byModel).forEach(m => { if (!isSyntheticModel(m)) allModels.add(m); }));
        const modelList = Array.from(allModels).sort(compareModelNames);
        const modelColors = {};
        modelList.forEach((m, i) => { modelColors[m] = presetColors[i % presetColors.length]; });

        const canvasT = document.getElementById('hourlyChartTokens');
        if (canvasT) {
          const dsT = historyViewMode === 'detail'
            ? modelList.map(model => ({
                label: model,
                data: byModel.map(d => d.byModel[model]?.tokens || 0),
                backgroundColor: modelColors[model],
              }))
            : [];
          dsT.push({ label: '${i18n('dashboard.modelTotal')}', data: byModel.map(d => d.tokensTotal), backgroundColor: '#ff9800' });
          if (hourlyChartTokens) {
            setCanvasHalfHeight(canvasT, hourlyChartTokens);
            hourlyChartTokens.data.labels = labels;
            hourlyChartTokens.data.datasets = dsT;
            hourlyChartTokens.options.plugins.legend.labels.color = fg;
            hourlyChartTokens.update('none');
          } else {
            const aspectRatio = setCanvasHalfHeight(canvasT);
            hourlyChartTokens = new Chart(canvasT, {
              type: 'bar',
              data: { labels, datasets: dsT },
              options: {
                aspectRatio,
                responsive: true, animation: false,
                plugins: {
                  legend: { labels: { color: fg, font: { size: 10 } } },
                  tooltip: { callbacks: { title: items => { if (!items.length) return ''; return byModel[items[0].dataIndex].date; } } },
                },
                scales: {
                  x: { ticks: xTicks, grid: { display: false } },
                  y: { ticks: { color: fg, font: { size: 10 } }, beginAtZero: true },
                },
              },
            });
          }
        }

        const canvasC = document.getElementById('hourlyChartCost');
        if (canvasC) {
          const dsC = historyViewMode === 'detail'
            ? modelList.map(model => ({
                label: model,
                data: byModel.map(d => d.byModel[model]?.cost || 0),
                backgroundColor: modelColors[model],
              }))
            : [];
          dsC.push({ label: '${i18n('dashboard.modelTotal')}', data: byModel.map(d => d.costTotal), backgroundColor: '#ff9800' });
          if (hourlyChartCost) {
            setCanvasHalfHeight(canvasC, hourlyChartCost);
            hourlyChartCost.data.labels = labels;
            hourlyChartCost.data.datasets = dsC;
            hourlyChartCost.options.plugins.legend.labels.color = fg;
            hourlyChartCost.update('none');
          } else {
            const aspectRatio = setCanvasHalfHeight(canvasC);
            hourlyChartCost = new Chart(canvasC, {
              type: 'bar',
              data: { labels, datasets: dsC },
              options: {
                aspectRatio,
                responsive: true, animation: false,
                plugins: {
                  legend: { labels: { color: fg, font: { size: 10 } } },
                  tooltip: {
                    callbacks: {
                      title: items => { if (!items.length) return ''; return byModel[items[0].dataIndex].date; },
                      label: ctx => { const v = ctx.parsed.y; return (ctx.dataset.label || '') + ': ' + fmtCurrency(v); },
                    },
                  },
                },
                scales: {
                  x: { ticks: xTicks, grid: { display: false } },
                  y: { ticks: { color: fg, font: { size: 10 }, callback: v => CURRENCY_SYMBOL + Number(v).toFixed(2) }, beginAtZero: true },
                },
              },
            });
          }
        }
      } else {
        if (hourlyChartTokens) { hourlyChartTokens.data.labels = []; hourlyChartTokens.data.datasets = []; hourlyChartTokens.update('none'); }
        if (hourlyChartCost) { hourlyChartCost.data.labels = []; hourlyChartCost.data.datasets = []; hourlyChartCost.update('none'); }
      }
    }

    // ---- Cost Curve ----
    const buildCostCurveGridLines = ${buildCostCurveGridLines.toString()};
    const formatDeepseekCurveTime = ${formatDeepseekCurveTime.toString()};
    const costCurveTitle = ${formatCostCurveTitle.toString()};
    const formatDeepseekDay = ${formatDeepseekDay.toString()};
    const costCurveRanges = {};
    let isMonthly7d = false;
    function updateCostCurveTitle(windowKey, points, titleOfficialPct) {
      const title = document.getElementById('costcurve-title-' + windowKey);
      const pct = typeof titleOfficialPct === 'number' && isFinite(titleOfficialPct) ? titleOfficialPct : undefined;
      const label = windowKey === '5h'
        ? '${i18n('dashboard.costCurve5h')}'
        : (isMonthly7d ? '${i18n('dashboard.costCurve1m')}' : '${i18n('dashboard.costCurve7d')}');
      const text = costCurveTitle(${dailyCosts} ? '' : label, points || [], CURRENCY_SYMBOL, ${dailyCosts}, pct) || '—';
      if (title && title.textContent !== text) title.textContent = text;
    }
    let costCurveOptions = null;
    let costCurveChart5h = null;
    let costCurveChart7d = null;
    let costCurvePendingTimer5h = null;
    let costCurvePendingTimer7d = null;
    let selected5h = null;
    let selected5hDate = null;
    let selected5hHour = null;
    let selected7d = null;
    let latest5h = null;
    let latest7d = null;

    function renderCostCurveCard() {
      const root = document.getElementById('costcurve-body');
      if (!root) return;
      if (!costCurveOptions) {
        root.innerHTML = '<div class="placeholder">${i18n('dashboard.calculating')}</div>';
        vscode.postMessage({ type: 'getCostCurveOptions' });
        return;
      }
      const opts5h = costCurveOptions.options5h || [];
      const opts7d = costCurveOptions.options7d || [];
      isMonthly7d = !!costCurveOptions.isMonthly7d;
      if ((!selected5h || selected5h === latest5h || !opts5h.some(o => String(o.startMs) === selected5h)) && opts5h.length) {
        selected5h = String(opts5h[0].startMs);
        selected5hDate = null;
        selected5hHour = null;
      }
      if ((!selected7d || selected7d === latest7d || !opts7d.some(o => String(o.startMs) === selected7d)) && opts7d.length) {
        selected7d = String(opts7d[0].startMs);
      }

      // Follow rollover only while viewing the current window; retain explicit history.
      if (opts5h.length) latest5h = String(opts5h[0].startMs);
      if (opts7d.length) latest7d = String(opts7d[0].startMs);

      function fmtDateKey(ms) { if (${dailyCosts}) return formatDeepseekDay(ms); const d = new Date(ms); return (d.getMonth()+1) + '.' + d.getDate(); }
      function fmtHour(ms) { return String(new Date(ms).getHours()).padStart(2, '0'); }

      const groups5h = [];
      const byDate = new Map();
      for (const o of opts5h) {
        const dk = fmtDateKey(o.startMs);
        if (!byDate.has(dk)) { const g = { dateKey: dk, label: dk, items: [] }; byDate.set(dk, g); groups5h.push(g); }
        byDate.get(dk).items.push(o);
      }
      if (!selected5hDate && groups5h.length) selected5hDate = groups5h[0].dateKey;
      const curGroup = groups5h.find(g => g.dateKey === selected5hDate) || (groups5h[0] || null);
      if (curGroup && selected5hDate !== curGroup.dateKey) selected5hDate = curGroup.dateKey;
      const hourOpts5h = (curGroup ? curGroup.items : []).map(o => ({ startMs: o.startMs, endMs: o.endMs, label: fmtHour(o.startMs) }));
      if (!selected5hHour && hourOpts5h.length) selected5hHour = String(hourOpts5h[0].startMs);
      if (selected5hHour) selected5h = String(selected5hHour);

      if (!root.__costCurveStatic) {
        root.innerHTML =
          '<div class="curve-block">' +
            '<div class="curve-row">' +
              '<div class="curve-title">${dailyCosts ? i18n('deepseek.dayCurve') + ' (' : ''}<span id="costcurve-title-5h">${dailyCosts ? '—' : i18n('dashboard.costCurve5h')}</span>${dailyCosts ? '/<span id="costcurve-official-5h" class="deepseek-official-cost">—</span>)' : ''}</div>' +
              '<div class="curve-controls">' +
                '<select id="costcurve-sel-5h-date" class="ccu-select" aria-label="${i18n('dashboard.date')}"></select>' +
                '<select id="costcurve-sel-5h-hour" class="ccu-select" aria-label="${i18n('dashboard.hour')}" style="${dailyCosts ? 'display:none' : ''}"></select>' +
              '</div>' +
            '</div>' +
            '<canvas id="costcurve-5h" height="160"></canvas>' +
          '</div>' +
          '<div class="curve-block" style="margin-top:10px">' +
            '<div class="curve-row">' +
              '<div class="curve-title">${dailyCosts ? i18n('dashboard.costCurve7d') + ' (' : ''}<span id="costcurve-title-7d">${dailyCosts ? '—' : i18n('dashboard.costCurve7d')}</span>${dailyCosts ? '/<span id="costcurve-official-7d" class="deepseek-official-cost">—</span>)' : ''}</div>' +
              '<div class="curve-controls">' +
              '<select id="costcurve-sel-7d" class="ccu-select" aria-label="${i18n('dashboard.date')}"></select>' +
              '</div>' +
            '</div>' +
            '<canvas id="costcurve-7d" height="160"></canvas>' +
          '</div>';
        root.__costCurveStatic = true;
      }

      const s7 = document.getElementById('costcurve-sel-7d');
      if (s7) {
        s7.innerHTML = opts7d.map(o => '<option value="' + o.startMs + '"' + (String(o.startMs) === String(selected7d) ? ' selected' : '') + '>' + esc(o.label) + '</option>').join('');
      }
      const t7 = document.getElementById('costcurve-title-7d');
      if (!${dailyCosts} && t7 && (t7.textContent === '${i18n('dashboard.costCurve7d')}' || t7.textContent === '${i18n('dashboard.costCurve1m')}')) {
        t7.textContent = isMonthly7d ? '${i18n('dashboard.costCurve1m')}' : '${i18n('dashboard.costCurve7d')}';
      }
      const s5d = document.getElementById('costcurve-sel-5h-date');
      if (s5d) {
        s5d.innerHTML = groups5h.map(g => '<option value="' + g.dateKey + '"' + (String(g.dateKey) === String(selected5hDate) ? ' selected' : '') + '>' + esc(g.label) + '</option>').join('');
      }
      const s5h = document.getElementById('costcurve-sel-5h-hour');
      if (s5h) {
        s5h.innerHTML = hourOpts5h.map(o => '<option value="' + o.startMs + '"' + (String(o.startMs) === String(selected5hHour) ? ' selected' : '') + '>' + esc(o.label) + '</option>').join('');
      }

      // Replace handlers on render so they use the latest option lists.
      if (s5d && s5h) {
        s5d.onchange = () => {
          selected5hDate = s5d.value;
          const g = groups5h.find(x => x.dateKey === selected5hDate) || null;
          const items = g ? g.items : [];
          const newHourOpts = items.map(o => ({ value: String(o.startMs), label: fmtHour(o.startMs), endMs: o.endMs }));
          selected5hHour = newHourOpts.length ? String(newHourOpts[0].value) : null;
          selected5h = selected5hHour;
          s5h.innerHTML = newHourOpts.map(o => '<option value="' + o.value + '"' + (String(o.value) === String(selected5hHour) ? ' selected' : '') + '>' + esc(o.label) + '</option>').join('');
          const opt = items.find(o => String(o.startMs) === String(selected5hHour));
          if (opt) {
            scheduleCostCurvePending('5h', opt.startMs, opt.endMs);
            vscode.postMessage({ type: 'getCostCurve', window: '5h', startMs: opt.startMs, endMs: opt.endMs });
          }
        };
        s5h.onchange = () => {
          selected5hHour = s5h.value;
          selected5h = String(selected5hHour);
          const items = (groups5h.find(x => x.dateKey === selected5hDate)?.items) || [];
          const opt = items.find(o => String(o.startMs) === String(selected5hHour));
          if (opt) {
            scheduleCostCurvePending('5h', opt.startMs, opt.endMs);
            vscode.postMessage({ type: 'getCostCurve', window: '5h', startMs: opt.startMs, endMs: opt.endMs });
          }
        };
      }
      if (s7) {
        s7.onchange = () => {
          selected7d = s7.value;
          const opt = opts7d.find(o => String(o.startMs) === String(selected7d));
          if (opt) {
            scheduleCostCurvePending('7d', opt.startMs, opt.endMs);
            vscode.postMessage({ type: 'getCostCurve', window: '7d', startMs: opt.startMs, endMs: opt.endMs });
          }
        };
      }

      const items5 = (groups5h.find(x => x.dateKey === selected5hDate)?.items) || opts5h;
      const opt5 = items5.find(o => String(o.startMs) === String(selected5hHour || selected5h));
      if (opt5) {
        scheduleCostCurvePending('5h', opt5.startMs, opt5.endMs);
        vscode.postMessage({ type: 'getCostCurve', window: '5h', startMs: opt5.startMs, endMs: opt5.endMs });
      }
      const opt7 = opts7d.find(o => String(o.startMs) === String(selected7d));
      if (opt7) {
        scheduleCostCurvePending('7d', opt7.startMs, opt7.endMs);
        vscode.postMessage({ type: 'getCostCurve', window: '7d', startMs: opt7.startMs, endMs: opt7.endMs });
      }
    }

    function densifyCostCurveSeries(pts, maxGapMs) {
      if (!maxGapMs || !pts || pts.length < 2) return pts.slice();
      const out = [];
      const maxSteps = 64;
      for (let i = 0; i < pts.length; i++) {
        const cur = pts[i];
        if (i === 0) { out.push(cur); continue; }
        const prev = pts[i - 1];
        const x1 = prev.x, y1 = prev.y;
        const x2 = cur.x, y2 = cur.y;
        if (y1 != null && y2 != null && x2 > x1) {
          const gap = x2 - x1;
          if (gap > maxGapMs) {
            let steps = Math.ceil(gap / maxGapMs);
            if (steps > maxSteps) steps = maxSteps;
            for (let s = 1; s < steps; s++) {
              const t = s / steps;
              out.push({ x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t });
            }
          }
        }
        out.push(cur);
      }
      return out;
    }

    function renderOfficialCostCurve(msg) {
      if (!${dailyCosts} || !['5h', '7d'].includes(msg.window)) return;
      const chart = msg.window === '5h' ? costCurveChart5h : costCurveChart7d;
      if (!chart || chart.options.scales.x.min !== msg.startMs || chart.options.scales.x.max !== msg.endMs) return;
      const node = document.getElementById('costcurve-official-' + msg.window);
      if (node) {
        if (msg.status !== 'loading') {
          const text = msg.status === 'ready' ? costCurveTitle('', msg.points || [], ${isAutoDL ? "'¥'" : 'CURRENCY_SYMBOL'}, true) || '—' : '—';
          if (node.textContent !== text) node.textContent = text;
        }
        node.title = (${websiteStates}[msg.status] || '') + ' · ${websiteCurveHelp}';
      }
      if (msg.status === 'loading') return;
      chart.data.datasets = chart.data.datasets.slice(0, 1);
      if (msg.status === 'ready' && Array.isArray(msg.points) && msg.points.length) {
        chart.data.datasets.push({ type: 'line', label: '${i18n('deepseek.curveOfficial')}',
          yAxisID: ${autoDLSeparateAxis ? "'websiteY'" : "'y'"},
          data: msg.points.map(p => ({ x: Number(p.tMs), y: p.cumulativeRmb == null ? null : Number(p.cumulativeRmb) })),
          borderColor: '#f44336', borderWidth: 2, pointRadius: 2, tension: 0, stepped: 'after',
          fill: false, spanGaps: false,
        });
      }
      chart.update('none');
    }

    function renderCostCurveChart(windowKey, points, pricingBands = [], officialUsagePoints = [], titleOfficialPct) {
      updateCostCurveTitle(windowKey, points, titleOfficialPct);
      if (points && points.length) costCurveRanges[windowKey] = Number(points[0].tMs) + ':' + Number(points[points.length - 1].tMs);
      const canvas = document.getElementById(windowKey === '5h' ? 'costcurve-5h' : 'costcurve-7d');
      if (!canvas || typeof Chart === 'undefined') return;

      function fmtTick(ms, dayEndMs) {
        if (${dailyCosts}) return formatDeepseekCurveTime(ms, windowKey === '7d', dayEndMs);
        const d = new Date(ms);
        if (windowKey === '7d') {
          return (d.getMonth()+1) + '.' + d.getDate() + '-' + String(d.getHours()).padStart(2,'0') + ':' + String(d.getMinutes()).padStart(2,'0');
        }
        return String(d.getHours()).padStart(2,'0') + ':' + String(d.getMinutes()).padStart(2,'0') + ':' + String(d.getSeconds()).padStart(2,'0');
      }

      const xMin = points && points.length ? Number(points[0].tMs) : undefined;
      const xMax = points && points.length ? Number(points[points.length - 1].tMs) : undefined;
      const rawSeries = points.map(p => ({ x: Number(p.tMs), y: p.cumulativeRmb == null ? null : Number(p.cumulativeRmb) }));
      const maxGapMs = windowKey === '5h' ? 90 * 1000 : (isMonthly7d ? 60 * 60 * 1000 : 20 * 60 * 1000);
      const hasResetDrop = rawSeries.some((p, i) => i > 0 && p.x === rawSeries[i - 1].x && p.y === 0);
      const series = densifyCostCurveSeries(rawSeries, maxGapMs);

      const chartRef = windowKey === '5h' ? costCurveChart5h : costCurveChart7d;
      const lineColor = !${dailyCosts} && windowKey === '7d' ? '#7c4dff' : '#00c853';
      const showPricingBands = ${dailyCosts};
      const showOfficialUsage = !${dailyCosts} && Array.isArray(officialUsagePoints) && officialUsagePoints.length > 0;
      const usageDataset = showOfficialUsage ? {
        type: 'line',
        label: '${i18n('dashboard.curveOfficialUsage')}',
        data: officialUsagePoints,
        yAxisID: 'usageY',
        borderColor: '#ff9800',
        borderWidth: 1.75,
        pointRadius: officialUsagePoints.length === 1 ? 3 : 0,
        pointHoverRadius: 4,
        tension: 0,
        fill: false,
        spanGaps: true,
      } : null;
      if (chartRef) {
        if (${dailyCosts} && (chartRef.options.scales.x.min !== xMin || chartRef.options.scales.x.max !== xMax)) {
          chartRef.data.datasets = chartRef.data.datasets.slice(0, 1);
          const status = document.getElementById('costcurve-official-' + windowKey);
          if (status && status.textContent !== '—') status.textContent = '—';
        }
        setCanvasHalfHeight(canvas, chartRef);
        chartRef.data.datasets[0].data = series;
        chartRef.data.datasets[0].borderColor = lineColor;
        chartRef.data.datasets[0].tension = hasResetDrop ? 0 : (windowKey === '7d' ? 0.35 : 0.05);
        if (!${dailyCosts}) {
          if (usageDataset) {
            if (chartRef.data.datasets.length > 1) chartRef.data.datasets[1] = usageDataset;
            else chartRef.data.datasets.push(usageDataset);
          } else {
            chartRef.data.datasets = chartRef.data.datasets.slice(0, 1);
          }
          chartRef.options.plugins.legend.display = !!usageDataset;
        }
        if (showPricingBands) chartRef.options.plugins.costCurvePricingBands.bands = pricingBands;
        if (xMin != null && xMax != null) {
          chartRef.options.scales.x.min = xMin;
          chartRef.options.scales.x.max = xMax;
        }
        chartRef.update('none');
        return;
      }

      const style = getComputedStyle(document.body);
      const fg = style.getPropertyValue('--vscode-editor-foreground').trim() || '#cccccc';
      const tooltipMono = style.getPropertyValue('--vscode-editor-font-family').trim() || 'monospace';
      const tension = hasResetDrop ? 0 : (windowKey === '7d' ? 0.35 : 0.05);
      const peakColor = windowKey === '7d' ? 'rgba(255, 202, 40, 0.05)' : 'rgba(244, 67, 54, 0.05)';
      // Setting canvas.height clears its bitmap, even if the value is unchanged.
      // Size once at creation; use Chart.js resize for later ratio changes.
      const aspectRatio = setCanvasHalfHeight(canvas);
      const chart = new Chart(canvas, {
        plugins: [{
          id: 'costCurveVerticalGrid',
          beforeDatasetsDraw(chart) {
            const x = chart.scales.x;
            const area = chart.chartArea;
            if (!x || !area) return;
            const lines = buildCostCurveGridLines(x.min, x.max, windowKey, ${dailyCosts});
            const ctx = chart.ctx;
            ctx.save();
            ctx.lineWidth = 1;
            for (const line of lines) {
              const pixel = x.getPixelForValue(line.timeMs);
              ctx.strokeStyle = line.dashed ? fg + '22' : '#3794ff66';
              ctx.setLineDash(line.dashed ? [4, 4] : []);
              ctx.beginPath();
              ctx.moveTo(pixel, area.top);
              ctx.lineTo(pixel, area.bottom);
              ctx.stroke();
            }
            ctx.restore();
          },
        }, ...(showPricingBands ? [{
          id: 'costCurvePricingBands',
          beforeDraw(chart, _args, options) {
            const x = chart.scales.x;
            const area = chart.chartArea;
            if (!x || !area) return;
            const ctx = chart.ctx;
            ctx.save();
            for (const band of options.bands) {
              const start = Math.max(x.min, band.startMs);
              const end = Math.min(x.max, band.endMs);
              if (start >= end) continue;
              const left = x.getPixelForValue(start);
              ctx.fillStyle = band.peak ? peakColor : 'rgba(0, 200, 83, 0.05)';
              ctx.fillRect(left, area.top, x.getPixelForValue(end) - left, area.bottom - area.top);
            }
            ctx.restore();
          },
        }] : [])],
        data: {
          datasets: [{
            type: 'line',
            label: '${i18n('deepseek.curveLocal')}',
            data: series,
            borderColor: lineColor,
            borderWidth: 2,
            pointRadius: 0,
            tension,
            fill: false,
            spanGaps: false,
          }, ...(usageDataset ? [usageDataset] : [])],
        },
        options: {
          aspectRatio,
          responsive: true, animation: false,
          interaction: { mode: 'nearest', intersect: false },
          plugins: {
            costCurvePricingBands: showPricingBands ? { bands: pricingBands } : false,
            legend: { display: ${dailyCosts} || !!usageDataset, labels: { color: fg, boxWidth: 18, font: { size: 10 } } },
            tooltip: {
              titleFont: { family: tooltipMono, size: 12 },
              bodyFont: { family: tooltipMono, size: 12 },
              footerFont: { family: tooltipMono, size: 11 },
              callbacks: {
                title: items => { if (!items || !items.length) return ''; const x = items[0].parsed && typeof items[0].parsed.x === 'number' ? items[0].parsed.x : NaN; return isFinite(x) ? fmtTick(x, items[0].chart.options.scales.x.max) : ''; },
                label: ctx => {
                  if (ctx.dataset.yAxisID === 'usageY') return ctx.dataset.label + ': ' + Number(ctx.parsed.y || 0).toFixed(2) + '%';
                  return (${dailyCosts} ? ctx.dataset.label + ': ' : '') + (ctx.dataset.yAxisID === 'websiteY' ? '¥' : CURRENCY_SYMBOL) + Number(ctx.parsed.y || 0).toFixed(4);
                },
              },
            },
          },
          scales: {
            x: {
              type: 'linear', min: xMin, max: xMax,
              afterBuildTicks(scale) {
                scale.ticks = buildCostCurveGridLines(scale.min, scale.max, windowKey, ${dailyCosts})
                  .filter(line => !line.dashed).map(line => ({ value: line.timeMs }));
              },
              ticks: { color: '#3794ff', font: { size: 8 }, maxRotation: 0, autoSkip: true,
                maxTicksLimit: ${dailyCosts} && windowKey === '5h' ? 13 : 8,
                callback: function(v) {
                  if (${dailyCosts}) return formatDeepseekCurveTime(Number(v), windowKey === '7d', this.max, true);
                  if (isMonthly7d && windowKey === '7d') {
                    const d = new Date(Number(v));
                    return (d.getMonth() + 1) + '.' + d.getDate();
                  }
                  return fmtTick(Number(v), this.max);
                },
              },
              grid: { display: false },
            },
            y: { ticks: { color: fg, font: { size: 10 }, callback: v => CURRENCY_SYMBOL + v }, grid: { color: fg + '22' }, beginAtZero: true },
            ${autoDLSeparateAxis ? "websiteY: { axis: 'y', position: 'right', display: 'auto', ticks: { color: '#f44336', callback: v => '¥' + v }, grid: { drawOnChartArea: false }, beginAtZero: true }," : (!dailyCosts ? "usageY: { axis: 'y', position: 'right', display: 'auto', ticks: { color: '#ff9800', font: { size: 10 }, callback: v => Number(Number(v).toFixed(2)) + '%' }, grid: { drawOnChartArea: false }, beginAtZero: true }," : '')}
          },
        },
      });
      if (windowKey === '5h') costCurveChart5h = chart; else costCurveChart7d = chart;
    }

    function setCostCurvePending(windowKey, startMs, endMs) {
      const chartRef = windowKey === '5h' ? costCurveChart5h : costCurveChart7d;
      if (!chartRef) return;
      const x0 = Number(startMs), x1 = Number(endMs);
      // Preserve the current curve while refreshing the same window. Only hide
      // stale data when a different window has been selected.
      if (chartRef.options.scales.x.min === x0 && chartRef.options.scales.x.max === x1) return;
      chartRef.data.datasets = chartRef.data.datasets.slice(0, 1);
      if (!${dailyCosts} && chartRef.options.plugins && chartRef.options.plugins.legend) {
        chartRef.options.plugins.legend.display = false;
      }
      const status = document.getElementById('costcurve-official-' + windowKey);
      if (status && status.textContent !== '—') status.textContent = '—';
      chartRef.data.datasets[0].data = [{ x: x0, y: null }, { x: x1, y: null }];
      chartRef.options.scales.x.min = x0;
      chartRef.options.scales.x.max = x1;
      chartRef.update('none');
    }

    function scheduleCostCurvePending(windowKey, startMs, endMs) {
      const range = Number(startMs) + ':' + Number(endMs);
      if (costCurveRanges[windowKey] !== range) {
        updateCostCurveTitle(windowKey, []);
        const official = document.getElementById('costcurve-official-' + windowKey);
        if (official && official.textContent !== '—') official.textContent = '—';
      }
      costCurveRanges[windowKey] = range;
      if (windowKey === '5h') {
        if (costCurvePendingTimer5h) clearTimeout(costCurvePendingTimer5h);
        costCurvePendingTimer5h = setTimeout(() => { costCurvePendingTimer5h = null; setCostCurvePending('5h', startMs, endMs); }, 150);
      } else {
        if (costCurvePendingTimer7d) clearTimeout(costCurvePendingTimer7d);
        costCurvePendingTimer7d = setTimeout(() => { costCurvePendingTimer7d = null; setCostCurvePending('7d', startMs, endMs); }, 150);
      }
    }

    function cancelCostCurvePending(windowKey) {
      if (windowKey === '5h') {
        if (costCurvePendingTimer5h) { clearTimeout(costCurvePendingTimer5h); costCurvePendingTimer5h = null; }
      } else {
        if (costCurvePendingTimer7d) { clearTimeout(costCurvePendingTimer7d); costCurvePendingTimer7d = null; }
      }
    }

    // ---- Budget ----
    let budgetConfigOpen = false;
    function toggleBudgetConfig() {
      budgetConfigOpen = !budgetConfigOpen;
      const form = document.getElementById('budget-form');
      if (form) form.style.display = budgetConfigOpen ? 'flex' : 'none';
    }
    function saveBudget() {
      const input = document.getElementById('budget-input');
      const val = parseFloat(input ? input.value : '');
      if (!isNaN(val) && val >= 0) {
        vscode.postMessage({ type: 'setBudget', amount: val });
        budgetConfigOpen = false;
      }
    }
    function clearBudget() {
      vscode.postMessage({ type: 'setBudget', amount: null });
      budgetConfigOpen = false;
    }

    // ---- Main message handler ----
    window.addEventListener('message', event => {
      const msg = event.data;
      if (msg.type === 'providerSelection' && Array.isArray(msg.selected)) {
        document.querySelectorAll('[data-provider-check]').forEach(checkbox => {
          checkbox.checked = msg.selected.includes(checkbox.dataset.providerCheck);
        });
      }
      if (msg.type === 'update') {
        if (refreshing) { refreshing = false; }
        lastData = msg.data;
        lastFetchAt = msg.data.usage.lastUpdated || 0;
        currentIsLoading = msg.data.isLoading;
        chartHeightRatio = (msg.data && msg.data.settings && typeof msg.data.settings.chartHeightRatio === 'number') ? msg.data.settings.chartHeightRatio : 0.4;
        renderCurrentUsage(msg.data.usage, currentDisplayMode);
        if (msg.data.heatmap) { updateHeatmap(msg.data.heatmap); }
        renderCcu();
        renderPricingContent(msg.data.pricing, msg.data.settings, msg.data.modelPricing);
        if (msg.data.costCurveOptions) {
          costCurveOptions = msg.data.costCurveOptions;
          if (costCurveOpen) renderCostCurveCard();
        }
        // Footer
        const age = msg.data.usage.lastUpdated
          ? Math.max(0, Math.floor((Date.now() - msg.data.usage.lastUpdated) / 1000))
          : 0;
        const ageStr = age < 60 ? labels.justNow : Math.floor(age / 60) + labels.minutesAgo;
        const sourceLabel = msg.data.usage.dataSource === 'local-only' ? labels.localEstimate : '';
        document.getElementById('footer').textContent = labels.lastUpdated + ageStr + sourceLabel;
      } else if (msg.type === 'hourlyDataResponse') {
        if (msg.date && Array.isArray(msg.data)) {
          ccuHourlyCache.set(msg.date, msg.data);
          renderCcu();
        }
      } else if (msg.type === 'dailyDataResponse') {
        if (msg.month && Array.isArray(msg.data)) {
          ccuDailyCache.set(msg.month, msg.data);
          renderCcu();
        }
      } else if (msg.type === 'setDisplayMode') {
        currentDisplayMode = msg.mode;
        if (lastData) renderCurrentUsage(lastData.usage, currentDisplayMode);
      } else if (msg.type === 'costCurveOptions') {
        costCurveOptions = msg.data;
        if (costCurveOpen) renderCostCurveCard();
      } else if (msg.type === 'officialCurrentCost') {
        renderOfficialCurrentCost(msg);
      } else if (msg.type === 'autoDLBalance') {
        renderAutoDLBalance(msg);
      } else if (msg.type === 'autoDLSpending') {
        renderAutoDLSpending(msg.billing);
      } else if (msg.type === 'autoDLReset' && ${isAutoDL}) {
        renderAutoDLBalance({ status: 'missing' });
        renderAutoDLSpending();
        for (const [window, section, chart] of [['5h', 'day', costCurveChart5h], ['7d', 'week', costCurveChart7d]]) {
          const current = document.getElementById('deepseek-cost-' + section + '-official');
          renderOfficialCurrentCost({ window, status: 'missing', startMs: current.__period });
          if (chart) renderOfficialCostCurve({ window, status: 'missing', startMs: chart.options.scales.x.min, endMs: chart.options.scales.x.max });
        }
      } else if (msg.type === 'officialCostCurve') {
        renderOfficialCostCurve(msg);
      } else if (msg.type === 'costCurve') {
        if (msg.window && Array.isArray(msg.points)) {
          if (msg.window === '5h') {
            const cur = String(selected5hHour || selected5h || '');
            if (String(msg.startMs) !== cur) return;
          } else if (msg.window === '7d') {
            if (String(msg.startMs) !== String(selected7d || '')) return;
          }
          if (msg.window === '7d' && typeof msg.isMonthly7d === 'boolean') isMonthly7d = msg.isMonthly7d;
          cancelCostCurvePending(msg.window);
          renderCostCurveChart(msg.window, msg.points, msg.pricingBands, msg.officialUsagePoints, msg.titleOfficialPct);
        }
      }
    });

    window.addEventListener('resize', fitHeatmaps);
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(fitHeatmaps);
      observer.observe(document.getElementById('heatmap-content'));
    }
    vscode.postMessage({ type: 'ready' });
  </script>
</body>
</html>`;
  }
}
