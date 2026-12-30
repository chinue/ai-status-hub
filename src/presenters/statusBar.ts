// DESIGN: v2-phase2-implementation.md#presentersstatusbarts
// AGENTS: fmt->calc.ts | err->try-catch | i18n->makeT() | no-disk-IO
import * as vscode from 'vscode';
import { Store } from '../store';
import { ConfigService } from '../config';
import { makeT } from '../i18n';
import { DeepseekWebApi } from '../providers/deepseek/webApi';
import { AutoDLWebApi } from '../providers/autodl/webApi';
import { CODEX_RESET_URL } from '../providers/codex/reset';
import { ANTIGRAVITY_RESET_URL } from '../providers/gemini/reset';
import { formatCodexReset, formatAutoDLStatus, formatAutoDLTooltip, formatDeepseekTooltipSections, formatAccountBalance, formatDeepseekBilling } from '../calc';
import {
  computeUtilization, formatPercent, formatPercentPadded, formatProviderStatus, remainingQuotaColor,
  fmtHours, fmtTokens, fmtCost, fmtDateTime, fmtResetTime, fmtReportedResetTime,
  buildMiniBar, drawBorderTable, deepseekCalendarWindows,
  resolveWeeklyPct, resolveWindowPct, resolveThirdPartyPct,
  resolveAuthDisplayMode, hasQuotaData,
} from '../calc';
import { AppState, AutoDLWebsiteSnapshot, DeepseekDailyCostSnapshot } from '../types';
import { IProvider } from '../providers/base/types';

const UPDATE_FRAMES = ['\uD83C\uDF11', '\uD83C\uDF12', '\uD83C\uDF13', '\uD83C\uDF14', '\uD83C\uDF15', '\uD83C\uDF16', '\uD83C\uDF17', '\uD83C\uDF18'];
// MOON_ANIMATION_INTERVAL_MS is now read from config.updateAnimationIntervalMs (default 300ms)

function alignmentFromString(raw: string): vscode.StatusBarAlignment {
  return raw === 'left' ? vscode.StatusBarAlignment.Left : vscode.StatusBarAlignment.Right;
}

function escapeTooltipText(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\[/g, '&#91;')
    .replace(/\]/g, '&#93;');
}

export class StatusBarPresenter {
  private itemWeekly: vscode.StatusBarItem;
  private config = ConfigService.getInstance();
  private disposables: vscode.Disposable[] = [];
  private updateAnimInterval: NodeJS.Timeout | null = null;
  private updateAnimTimeout: NodeJS.Timeout | null = null;
  private updateFrame = 0;
  private lastSeenWeeklyPct: number | null = null;
  private lastSeenWindowPct: number | null = null;
  private displayName: string;
  private disposed = false;
  private readonly deepseekWebApi = DeepseekWebApi.getInstance();
  private officialToday?: DeepseekDailyCostSnapshot;
  private officialRefreshInFlight = false;
  private websiteToken?: string;
  private autoDLWebsite?: AutoDLWebsiteSnapshot;
  private autoDLRequest = 0;

  constructor(private store: Store, private provider?: IProvider) {
    const alignment = this.config.statusBarAlignment;
    this.displayName = provider?.ui.displayName ?? 'Codex';
    const icon = provider?.ui.mainIcon ?? '$(openai)';

    // Explicit IDs keep each provider's persisted visibility independent.
    const providerId = provider?.id ?? store.getState().activeProvider;
    this.itemWeekly = vscode.window.createStatusBarItem(`provider.${providerId}`, alignment, 104);
    this.itemWeekly.name = `${this.displayName}StatusPro Weekly`;
    this.itemWeekly.command = this.dashboardCommand();
    this.itemWeekly.text = `$(sync~spin) ${this.displayName}…`;
    this.itemWeekly.show();

    const unsub = store.subscribe((state) => this.render(state));
    this.disposables.push({ dispose: unsub });

    // Initial render
    this.render(store.getState());
  }

  private dashboardCommand(): vscode.Command {
    return { command: 'aiStatusHub.showDashboard', title: this.displayName, arguments: [this.provider?.id ?? this.store.getState().activeProvider] };
  }

  clearAutoDLWebsite(): void {
    this.autoDLRequest++;
    this.websiteToken = undefined;
    this.autoDLWebsite = undefined;
  }

  private render(state: AppState): void {
    if (this.disposed) return;
    try {
      const t = makeT(ConfigService.resolveEffectiveLanguage(state.ui.language));
      const icon = this.provider?.ui.mainIcon ?? '$(openai)';
      this.itemWeekly.command = this.dashboardCommand();
      this.itemWeekly.backgroundColor = undefined;
      this.itemWeekly.color = undefined;
      if (state.activeProvider === 'autodl' && state.authStatus === 'missing') this.autoDLWebsite = undefined;
      if (state.ui.isPaused) {
        this.stopUpdateAnimation();
        this.itemWeekly.text = icon;
      } else if (state.activeProvider === 'autodl') {
        this.stopUpdateAnimation();
        this.updateAutoDLStatus(state);
      } else if (state.activeProvider !== 'autodl' && state.authStatus === 'missing' && !state.localEstimate && !state.quota) {
        this.stopUpdateAnimation();
        this.itemWeekly.text = `$(key) ${this.displayName}: ${t('statusBar.signIn')}`;
      } else if (resolveAuthDisplayMode(state) === 'blocked') {
        this.stopUpdateAnimation();
        const label = t(state.authStatus === 'expired' ? 'statusBar.authExpired' : 'statusBar.authFailed');
        this.itemWeekly.text = `$(warning) ${this.displayName}: ${label}`;
        this.itemWeekly.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
      } else if (!state.quota && !state.localEstimate) {
        this.stopUpdateAnimation();
        if (['glm', 'volcengine', 'kimi', 'deepseek', 'gemini'].includes(state.activeProvider) && state.error) {
          this.itemWeekly.text = `$(warning) ${this.displayName}: ${t(state.activeProvider === 'deepseek' ? 'deepseek.balanceUnavailableShort' : 'usage.quotaUnavailable')}`;
          this.itemWeekly.color = new vscode.ThemeColor('errorForeground');
        } else this.itemWeekly.text = `$(sync~spin) ${this.displayName}…`;
      } else {
        const weeklyPct = resolveWeeklyPct(state);
        const windowPct = resolveWindowPct(state);
        const kimiMonthlyPct = state.activeProvider === 'kimi'
          ? (state.quota?.monthlyUsedPct ?? state.quota?.monthlyCodeUsedPct)
          : undefined;
        const primaryPct = state.quota?.has7dLimit === false && kimiMonthlyPct !== undefined
          ? kimiMonthlyPct
          : weeklyPct;
        const first = this.lastSeenWeeklyPct === null;
        const changed = this.lastSeenWeeklyPct !== primaryPct || this.lastSeenWindowPct !== windowPct;
        this.lastSeenWeeklyPct = primaryPct;
        this.lastSeenWindowPct = windowPct;
        this.itemWeekly.text = formatProviderStatus(state, icon, this.displayName, this.config.displayMode, Date.now(), this.config.refreshIntervalSecondsFor(this.provider?.id ?? state.activeProvider), this.config.effectiveLanguage, this.config.currencyForProvider(this.provider?.id ?? this.store.getState().activeProvider).symbol);
        const nowMs = Date.now();
        const tpColorPct = resolveThirdPartyPct(state.quota?.thirdPartyWeeklyUsedPct, state.quota?.thirdPartyWeeklyResetAt, nowMs)
          ?? resolveThirdPartyPct(state.quota?.thirdParty5hUsedPct, state.quota?.thirdParty5hResetAt, nowMs);
        const colorPct = state.quota?.has5hLimit === false && state.quota?.has7dLimit === false
          ? (state.quota.monthlyUsedPct ?? state.quota.monthlyCodeUsedPct ?? tpColorPct ?? 0)
          : state.quota?.has7dLimit === false ? (kimiMonthlyPct ?? windowPct) : weeklyPct;
        this.itemWeekly.color = remainingQuotaColor(100 - colorPct, [
          this.config.statusBarUtilizationColorLt20, this.config.statusBarUtilizationColorLt40,
          this.config.statusBarUtilizationColorLt60, this.config.statusBarUtilizationColorLt80,
          this.config.statusBarUtilizationColorGte80,
        ]);
        if (!hasQuotaData(state) || state.quota?.balance?.isAvailable === false) this.itemWeekly.color = new vscode.ThemeColor('errorForeground');
        if (changed && !first) this.triggerUpdateAnimation();
      }
      this.itemWeekly.show();
      void this.buildTooltip(state).then(tooltip => {
        if (!this.disposed) this.itemWeekly.tooltip = tooltip;
      }).catch(err => console.error('Status bar tooltip error', err));
      if (state.activeProvider === 'deepseek' && !state.ui.isPaused) void this.refreshOfficialToday();
      if (state.activeProvider === 'autodl' && !state.ui.isPaused) void this.refreshAutoDLBilling();
    } catch (err) {
      console.error('StatusBar render error', err);
    }
  }

  private updateAutoDLStatus(state: AppState): void {
    const text = formatAutoDLStatus(this.provider?.ui.mainIcon ?? '⚡', this.displayName,
      ConfigService.resolveEffectiveLanguage(state.ui.language), this.autoDLWebsite);
    if (this.itemWeekly.text !== text) this.itemWeekly.text = text;
  }

  private async refreshAutoDLBilling(): Promise<void> {
    const auth = this.provider?.auth;
    const request = ++this.autoDLRequest;
    const { dayStart, dayEnd, weekStart, weekEnd } = deepseekCalendarWindows();
    const current = () => !this.disposed && request === this.autoDLRequest
      && this.store.getState().activeProvider === 'autodl' && !this.store.getState().ui.isPaused
      && deepseekCalendarWindows().dayStart === dayStart;
    try {
      const token = await auth?.resolveWebToken?.();
      if (!current()) return;
      if (token !== this.websiteToken) {
        this.websiteToken = token;
        this.autoDLWebsite = undefined;
        const state = this.store.getState();
        this.updateAutoDLStatus(state);
        const tooltip = await this.buildTooltip(state);
        if (!current()) return;
        this.itemWeekly.tooltip = tooltip;
      }
      const publish = async (fields: Partial<AutoDLWebsiteSnapshot>) => {
        if (!current() || await auth?.resolveWebToken?.() !== token || !current()) return;
        const previous = this.autoDLWebsite;
        this.autoDLWebsite = {
          balance: previous?.balance, ...(previous?.dayStartMs === dayStart ? previous : {}),
          ...fields, dayStartMs: dayStart,
        };
        const state = this.store.getState();
        this.updateAutoDLStatus(state);
        const tooltip = await this.buildTooltip(state);
        if (current()) this.itemWeekly.tooltip = tooltip;
      };
      if (!token) { await publish({}); return; }
      const api = AutoDLWebApi.getInstance();
      await Promise.all([
        api.fetchBalance(token).then(balance => publish({ balance })),
        api.fetchRecentSpend(token, dayStart).then(recentSpend => publish({ recentSpend })),
        Promise.all([api.fetchCostCurve(token, dayStart, dayEnd), api.fetchCostCurve(token, weekStart, weekEnd)])
          .then(([day, week]) => publish({ day, week })),
      ]);
    } catch { /* Keep the local tooltip if website data is unavailable. */ }
  }

  /** Keep the local hover immediately available; website IO shares the dashboard cache. */
  private async refreshOfficialToday(): Promise<void> {
    if (this.disposed || this.officialRefreshInFlight) return;
    this.officialRefreshInFlight = true;
    const startMs = deepseekCalendarWindows().dayStart;
    const currency = this.config.currencyForProvider('deepseek').code === 'USD' ? 'USD' : 'CNY';
    const current = () => !this.disposed && this.store.getState().activeProvider === 'deepseek'
      && !this.store.getState().ui.isPaused && deepseekCalendarWindows().dayStart === startMs
      && (this.config.currencyForProvider('deepseek').code === 'USD' ? 'USD' : 'CNY') === currency;
    try {
      const token = await this.provider?.auth.resolveWebToken?.();
      if (!current()) return;
      if (token !== this.websiteToken) {
        this.websiteToken = token;
        this.officialToday = undefined;
      }
      const result = token ? await this.deepseekWebApi.fetchCostCurve(token, currency, startMs, startMs + 86400000)
        : { status: 'missing' as const };
      if (!current()) return;
      const latestToken = token ? await this.provider?.auth.resolveWebToken?.() : undefined;
      if (!current()) return;
      if (token && latestToken !== token) {
        this.websiteToken = latestToken;
        this.officialToday = { startMs, currency, result: { status: latestToken ? 'error' : 'missing' } };
      } else {
        this.officialToday = { startMs, currency, result };
      }
    } catch {
      if (current()) this.officialToday = { startMs, currency, result: { status: 'error' } };
    } finally {
      this.officialRefreshInFlight = false;
    }
    try {
      if (current()) {
        const tooltip = await this.buildTooltip(this.store.getState());
        if (current()) this.itemWeekly.tooltip = tooltip;
      }
    } catch { /* Website enrichment must never interrupt the local hover. */ }
  }

  private createSvgBar(util: number): string {
    const width = 120;
    const height = 10;
    const safe = Math.max(0, Math.min(1, isFinite(util) ? util : 0));
    const filledWidth = Math.round(safe * width);

    const color = safe >= 0.80 ? this.config.statusBarUtilizationColorGte80
      : safe >= 0.60 ? this.config.statusBarUtilizationColorLt80
        : safe >= 0.40 ? this.config.statusBarUtilizationColorLt60
          : safe >= 0.20 ? this.config.statusBarUtilizationColorLt40
            : this.config.statusBarUtilizationColorLt20;

    const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
      <rect width="${width}" height="${height}" fill="#3c3c3c" rx="2"/>
      <rect width="${filledWidth}" height="${height}" fill="${color}" rx="2"/>
    </svg>`;

    const encoded = Buffer.from(svg).toString('base64');
    return `<img src="data:image/svg+xml;base64,${encoded}" alt="${Math.round(safe * 100)}%" style="vertical-align:middle;"/>`;
  }

  private preTable(header: string[], rows: string[][], aligns: string[]): string {
    const mapAlign = (a?: string): 'l' | 'r' | 'm' => {
      if (a === 'r') return 'r';
      if (a === 'c') return 'm';
      return 'l';
    };
    const lines = drawBorderTable(header, rows, aligns.map(mapAlign));
    return '<pre style="margin:0;padding:4px 0;line-height:1.4;">' + lines.join('\n') + '</pre>';
  }

  private async buildTooltip(state: AppState): Promise<vscode.MarkdownString> {
    const locale = ConfigService.resolveEffectiveLanguage(state.ui.language);
    const t = makeT(locale);
    const md = new vscode.MarkdownString();
    md.supportHtml = true;
    md.isTrusted = true;
    if (state.activeProvider === 'autodl') {
      md.appendMarkdown(formatAutoDLTooltip(state, locale, this.config.currencyForProvider('autodl').symbol, this.autoDLWebsite));
      return md;
    }
    const commandArgs = encodeURIComponent(JSON.stringify([this.provider?.id ?? state.activeProvider]));
    const rawError = ['glm', 'volcengine', 'kimi', 'deepseek', 'gemini'].includes(state.activeProvider) ? state.error : undefined;
    const glmError = rawError ? escapeTooltipText(rawError) : undefined;

    if (state.authStatus === 'missing' && !state.localEstimate && !state.quota) {
      md.appendMarkdown(`**${t('tooltip.title')}**\n\n${t('tooltip.notLoggedIn')}\n\n[$(key) ${t('tooltip.signInAction')}](command:aiStatusHub.signIn?${commandArgs})`);
      return md;
    }

    const authMode = resolveAuthDisplayMode(state);
    if (authMode === 'blocked') {
      const tip = state.authStatus === 'expired' ? t('tooltip.authExpired') : t('tooltip.authFailed');
      md.appendMarkdown(`**${t('tooltip.title')}**\n\n${glmError ?? tip}\n\n[$(key) ${t('tooltip.signInAction')}](command:aiStatusHub.signIn?${commandArgs})`);
      return md;
    }

    const hasApiData = !!state.quota;
    const hasEstimate = !!state.localEstimate;

    if (!hasApiData && !hasEstimate) {
      md.appendMarkdown(`**${t('tooltip.title')}**\n\n${glmError ?? t('dashboard.loading')}\n\n[${t('tooltip.signInAction')}](command:aiStatusHub.signIn?${commandArgs})`);
      return md;
    }

    const q = state.quota;
    const weeklyPct = resolveWeeklyPct(state);
    const windowPct = resolveWindowPct(state);
    const weeklyUtil = weeklyPct / 100;
    const windowUtil = windowPct / 100;

    const weeklyResetText = q?.percentOnly ? fmtReportedResetTime(q.weeklyResetAt) : fmtResetTime(q?.weeklyResetAt, 7 * 24 * 3600 * 1000);
    const windowResetText = q?.percentOnly ? fmtReportedResetTime(q.windowResetAt) : fmtResetTime(q?.windowResetAt, 5 * 3600 * 1000);

    let sourceLabel = '';
    if (state.dataSource === 'stale') { sourceLabel = '&nbsp;*' + t('tooltip.stale') + '*'; }
    else if (state.dataSource === 'local-only') { sourceLabel = '&nbsp;*' + t('dashboard.estimate') + '*'; }

    const parts: string[] = [];
    if (state.activeProvider === 'deepseek') {
      parts.push(formatDeepseekTooltipSections(state, locale, this.config.currencyForProvider('deepseek').symbol, this.officialToday), '');
      if (!q?.balance || state.authStatus === 'missing' || authMode === 'degraded') {
        parts.push(`[${t('tooltip.signInAction')}](command:aiStatusHub.signIn?${commandArgs})`, '');
      }
    } else {
      if (q?.balance && !q.accountBilling) parts.push(formatAccountBalance(q.balance, locale), '');
      if (q?.accountBilling) {
        const billing = formatDeepseekBilling(q.accountBilling, locale);
        parts.push(billing.usedText, billing.summary, billing.details, '');
      }
      if (glmError) parts.push(`⚠ ${glmError}`, '');
      if (!hasQuotaData(state) || state.authStatus === 'missing') {
        parts.push(`<span style="color:var(--vscode-errorForeground);">⚠ ${t('usage.quotaUnavailable')}</span> [${t('tooltip.signInAction')}](command:aiStatusHub.signIn?${commandArgs})`, '');
      }
      if (state.localEstimate) parts.push(t(state.activeProvider === 'volcengine' ? 'volcengine.costExplanation' : state.activeProvider === 'glm' ? 'glm.costExplanation' : 'usage.costEstimated'), '');
      if (authMode === 'degraded') {
        parts.push(`> \uD83D\uDD10 ${t('tooltip.authDegraded')} [${t('tooltip.signInAction')}](command:aiStatusHub.signIn?${commandArgs})`);
        parts.push('');
      }
      parts.push(`### ${this.provider?.ui.mainIcon ?? ''} ${t('tooltip.title')}${sourceLabel}`);
      parts.push('');

      // Progress bars as HTML block (layout only)
      if (hasQuotaData(state)) {
        parts.push(`<table style="border-collapse:collapse;width:100%;font-size:12px;">`);
        if (q?.has5hLimit !== false) {
          parts.push(`<tr><td style="padding:2px 6px;width:80px;"><strong>${t('tooltip.window5h')}</strong></td><td style="padding:2px 6px;">${this.createSvgBar(windowUtil)}</td><td style="padding:2px 6px;text-align:right;white-space:nowrap;"><strong>${formatPercent(windowPct, 2)}</strong></td></tr>`);
          parts.push(`<tr><td style="padding:2px 6px;color:var(--vscode-descriptionForeground);">${t('tooltip.nextReset')}</td><td colspan="2" style="padding:2px 6px;color:var(--vscode-descriptionForeground);">${windowResetText}</td></tr>`);
          if (state.activeProvider === 'gemini' && q?.has7dLimit === false && state.codexReset) {
            const notice = formatCodexReset(state.codexReset, locale, Date.now());
            if (notice) parts.push(`<tr><td colspan="3" style="padding:2px 6px;"><a href="${ANTIGRAVITY_RESET_URL}">${notice}</a></td></tr>`);
          }
        }
        if (q?.has7dLimit !== false) {
          parts.push(`<tr><td style="padding:2px 6px;"><strong>${t('tooltip.window7d')}</strong></td><td style="padding:2px 6px;">${this.createSvgBar(weeklyUtil)}</td><td style="padding:2px 6px;text-align:right;white-space:nowrap;"><strong>${formatPercent(weeklyPct, 2)}</strong></td></tr>`);
          parts.push(`<tr><td style="padding:2px 6px;color:var(--vscode-descriptionForeground);">${t('tooltip.nextReset')}</td><td colspan="2" style="padding:2px 6px;color:var(--vscode-descriptionForeground);">${weeklyResetText}</td></tr>`);
          if ((state.activeProvider === 'codex' || state.activeProvider === 'gemini') && state.codexReset) {
            const notice = formatCodexReset(state.codexReset, locale, Date.now());
            const url = state.activeProvider === 'gemini' ? ANTIGRAVITY_RESET_URL : CODEX_RESET_URL;
            if (notice) parts.push(`<tr><td colspan="3" style="padding:2px 6px;"><a href="${url}">${notice}</a></td></tr>`);
          }
        }
        if (q?.monthlyUsedPct != null) {
          parts.push(`<tr><td style="padding:2px 6px;"><strong>${t(state.activeProvider === 'kimi' ? 'dashboard.kimiMonthTotal' : 'dashboard.planMonth')}</strong></td><td style="padding:2px 6px;">${this.createSvgBar(q.monthlyUsedPct / 100)}</td><td style="padding:2px 6px;text-align:right;"><strong>${formatPercent(q.monthlyUsedPct, 2)}</strong></td></tr>`);
          parts.push(`<tr><td style="padding:2px 6px;">${t(q.monthlyFromMembership ? 'kimi.monthlyExpiry' : 'tooltip.nextReset')}</td><td colspan="2">${fmtReportedResetTime(q.monthlyResetAt)}</td></tr>`);
        }
        if (q?.monthlyCodeUsedPct != null) {
          parts.push(`<tr><td style="padding:2px 6px;"><strong>${t(q.monthlyCodeIsShared ? 'dashboard.kimiMonthCodeShare' : 'dashboard.kimiMonthCode')}</strong></td><td style="padding:2px 6px;">${this.createSvgBar(q.monthlyCodeUsedPct / 100)}</td><td style="padding:2px 6px;text-align:right;"><strong>${formatPercent(q.monthlyCodeUsedPct, 2)}</strong></td></tr>`);
          parts.push(`<tr><td style="padding:2px 6px;">${t(q.monthlyCodeIsShared ? 'kimi.monthlyExpiry' : 'tooltip.nextReset')}</td><td colspan="2">${fmtReportedResetTime(q.monthlyCodeResetAt)}</td></tr>`);
        }
        if (q?.thirdParty5hUsedPct != null) {
          const tp5hPct = resolveThirdPartyPct(q.thirdParty5hUsedPct, q.thirdParty5hResetAt) ?? 0;
          parts.push(`<tr><td style="padding:2px 6px;"><strong>${t('dashboard.thirdParty5hWindow')}</strong></td><td style="padding:2px 6px;">${this.createSvgBar(tp5hPct / 100)}</td><td style="padding:2px 6px;text-align:right;white-space:nowrap;"><strong>${formatPercent(tp5hPct, 2)}</strong></td></tr>`);
          if (q.thirdParty5hResetAt != null && q.thirdParty5hResetAt > 0) {
            parts.push(`<tr><td style="padding:2px 6px;color:var(--vscode-descriptionForeground);">${t('tooltip.nextReset')}</td><td colspan="2" style="padding:2px 6px;color:var(--vscode-descriptionForeground);">${fmtReportedResetTime(q.thirdParty5hResetAt)}</td></tr>`);
          }
        }
        if (q?.thirdPartyWeeklyUsedPct != null) {
          const tp7dPct = resolveThirdPartyPct(q.thirdPartyWeeklyUsedPct, q.thirdPartyWeeklyResetAt) ?? 0;
          parts.push(`<tr><td style="padding:2px 6px;"><strong>${t('dashboard.thirdParty7dWindow')}</strong></td><td style="padding:2px 6px;">${this.createSvgBar(tp7dPct / 100)}</td><td style="padding:2px 6px;text-align:right;white-space:nowrap;"><strong>${formatPercent(tp7dPct, 2)}</strong></td></tr>`);
          if (q.thirdPartyWeeklyResetAt != null && q.thirdPartyWeeklyResetAt > 0) {
            parts.push(`<tr><td style="padding:2px 6px;color:var(--vscode-descriptionForeground);">${t('tooltip.nextReset')}</td><td colspan="2" style="padding:2px 6px;color:var(--vscode-descriptionForeground);">${fmtReportedResetTime(q.thirdPartyWeeklyResetAt)}</td></tr>`);
          }
        }
        parts.push(`</table>`);
      }
      parts.push('');

      // Quota Summary — Markdown table
      if (q && !q.percentOnly) {
        parts.push(`**${t('tooltip.table.quotaSummary')}**`);
        parts.push('');
        parts.push(this.preTable(
          ['', t('tooltip.table.col.used'), t('tooltip.table.col.limit'), t('tooltip.table.col.remaining')],
          [
            ...(q.has5hLimit === false ? [] : [[t('tooltip.window5h'), String(q.windowUsed), String(q.windowLimit), String(q.windowRemaining)]]),
            ...(q.has7dLimit === false ? [] : [[t('tooltip.window7d'), String(q.weeklyUsed), String(q.weeklyLimit), String(q.weeklyLimit - q.weeklyUsed)]]),
          ],
          ['l', 'r', 'r', 'r']
        ));
        if (q.parallelLimit) {
          parts.push('');
          parts.push(`${t('tooltip.table.col.parallel')}: **${q.parallelLimit}**`);
        }
        parts.push('');
      }

      // Local Usage — Markdown table (trimmed to 4 columns for tooltip width)
      const lu = state.localEstimate;
      if (lu && (lu.requests5h > 0 || lu.requests7d > 0 || lu.requestsThisCycle > 0)) {
        parts.push(`**${t('tooltip.localUsage')}**`);
        parts.push(t('usage.localScope'));
        parts.push('');
        parts.push(this.preTable(
          ['', t('tooltip.table.col.input'), t('tooltip.table.col.output'), t('tooltip.table.col.cacheRead'), t('tooltip.table.col.cacheCreate'), t(state.activeProvider === 'glm' ? 'glm.apiEquivalentCost' : 'tooltip.table.col.cost')],
          [
            [t('tooltip.table.row.today'), fmtTokens(lu.tokensToday), fmtTokens(lu.tokensOutToday), fmtTokens(lu.tokensCacheReadToday), fmtTokens(lu.tokensCacheCreateToday), fmtCost(lu.costToday, this.config.currencyForProvider(this.provider?.id ?? state.activeProvider).symbol)],
            ...(q?.has5hLimit === false ? [] : [[t('tooltip.table.row.5h'), fmtTokens(lu.tokensIn5h), fmtTokens(lu.tokensOut5h), fmtTokens(lu.tokensCacheRead5h), fmtTokens(lu.tokensCacheCreate5h), fmtCost(lu.cost5h, this.config.currencyForProvider(this.provider?.id ?? state.activeProvider).symbol)]]),
            [t('tooltip.table.row.7d'), fmtTokens(lu.tokensIn7d), fmtTokens(lu.tokensOut7d), fmtTokens(lu.tokensCacheRead7d), fmtTokens(lu.tokensCacheCreate7d), fmtCost(lu.cost7d, this.config.currencyForProvider(this.provider?.id ?? state.activeProvider).symbol)],
          ],
          ['l', 'r', 'r', 'r', 'r', 'r']
        ));
        parts.push('');
      }

    }

    parts.push('---');
    parts.push('');
    const ext = vscode.extensions?.getExtension('kayuii.ai-status-hub');
    const version = ext?.packageJSON?.version ?? '0.0.0';
    const lastUpdateText = `${t('tooltip.lastUpdate')} ${state.lastFetchAt ? fmtDateTime(state.lastFetchAt) : '—'} · v${version}`;
    parts.push(`<span style="color:var(--vscode-descriptionForeground);font-size:11px;">${lastUpdateText}</span>`);
    parts.push('');
    parts.push('<div align="center">');
    parts.push('');
    const pauseLabel = state.ui.isPaused ? t('tooltip.resume') : t('tooltip.pause');
    const pauseIcon = state.ui.isPaused ? '▶️' : '⏸️';
    parts.push(`<a href="command:aiStatusHub.refresh?${commandArgs}">🔄 ${t('tooltip.refresh')}</a> · <a href="command:aiStatusHub.showDashboard?${commandArgs}">📊 ${t('tooltip.showDetails')}</a> · <a href="command:aiStatusHub.openSettings">⚙️ ${t('tooltip.settings')}</a> · <a href="command:aiStatusHub.togglePause">${pauseIcon} ${pauseLabel}</a>`);
    parts.push('');
    parts.push('</div>');

    md.appendMarkdown(parts.join('\n'));
    return md;
  }

  private triggerUpdateAnimation(): void {
    const duration = this.config.updateAnimationDurationMs;

    // If animation already running, just reset the end timer (debounce)
    if (this.updateAnimInterval) {
      if (this.updateAnimTimeout) {
        clearTimeout(this.updateAnimTimeout);
      }
      this.updateAnimTimeout = setTimeout(() => {
        this.stopUpdateAnimation();
        this.render(this.store.getState());
      }, duration);
      return;
    }

    // Start new animation — moon cycles while keeping the live percentage visible
    this.updateFrame = 0;
    const animState = this.store.getState();
    const animProviderId = this.provider?.id ?? animState.activeProvider;
    this.itemWeekly.text = formatProviderStatus(animState, UPDATE_FRAMES[0], this.displayName, this.config.displayMode, Date.now(), this.config.refreshIntervalSecondsFor(animProviderId), this.config.effectiveLanguage, this.config.currencyForProvider(animProviderId).symbol);
    this.itemWeekly.show();

    this.updateAnimInterval = setInterval(() => {
      this.updateFrame = (this.updateFrame + 1) % UPDATE_FRAMES.length;
      const tickState = this.store.getState();
      const tickProviderId = this.provider?.id ?? tickState.activeProvider;
      this.itemWeekly.text = formatProviderStatus(tickState, UPDATE_FRAMES[this.updateFrame], this.displayName, this.config.displayMode, Date.now(), this.config.refreshIntervalSecondsFor(tickProviderId), this.config.effectiveLanguage, this.config.currencyForProvider(tickProviderId).symbol);
    }, this.config.updateAnimationIntervalMs);

    this.updateAnimTimeout = setTimeout(() => {
      this.stopUpdateAnimation();
      this.render(this.store.getState());
    }, duration);
  }

  private stopUpdateAnimation(): void {
    if (this.updateAnimInterval) {
      clearInterval(this.updateAnimInterval);
      this.updateAnimInterval = null;
    }
    if (this.updateAnimTimeout) {
      clearTimeout(this.updateAnimTimeout);
      this.updateAnimTimeout = null;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopUpdateAnimation();
    this.itemWeekly.dispose();

    for (const d of this.disposables) { d.dispose(); }
  }
}
