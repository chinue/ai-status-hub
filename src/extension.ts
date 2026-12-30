// DESIGN: v2-phase2-implementation.md#extensionts
// AGENTS: fmt->calc.ts | err->try-catch | i18n->makeT() | no-disk-IO
import * as vscode from 'vscode';
import { Store } from './store';
import { ConfigService } from './config';
import { makeT } from './i18n';
import { getProvider, getProviderInfo, resolveProviderId } from './providers/registry';
import { IProvider } from './providers/base/types';
import { CacheService } from './services/cacheService';
import { LocalUsageService } from './services/localUsageService';
import { ApiHistoryService } from './services/apiHistoryService';
import { Scheduler } from './services/scheduler';
import { KimiAuthProvider, KIMI_MEMBERSHIP_SECRET_KEY } from './providers/kimi/auth';
import { DeepseekAuthProvider } from './providers/deepseek/auth';
import { watchCodexReset } from './providers/codex/reset';
import { watchAntigravityReset } from './providers/gemini/reset';
import { StatusBarPresenter } from './presenters/statusBar';
import { DashboardPanel } from './presenters/dashboard';
import { log, writeApiKey, deleteApiKey, deleteOAuth } from './utils';

const PAUSE_STATE_KEY = 'aiStatusHub._pauseSignal';
interface ProviderRuntime {
  provider: IProvider;
  store: Store;
  cache: CacheService;
  local: LocalUsageService;
  history: ApiHistoryService;
  scheduler: Scheduler;
  statusBar?: StatusBarPresenter;
  stopResetWatch?: () => void;
  started: boolean;
}
const runtimes = new Map<string, ProviderRuntime>();

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const config = ConfigService.getInstance();
  config.initializeSelectionStorage(context.globalState);
  let activeId = await resolveProviderId(config.provider);
  if (!getProviderInfo(activeId)) activeId = 'codex';
  let disposed = false;
  let queue = Promise.resolve();

  // Serialize selection changes so slow cache restores cannot replace a newer selection.
  const enqueue = (work: () => Promise<void>): Promise<void> => {
    queue = queue.then(async () => { if (!disposed) await work(); })
      .catch(err => { log(`Provider update failed: ${err}`); });
    return queue;
  };

  async function ensureRuntime(id: string): Promise<ProviderRuntime> {
    const existing = runtimes.get(id);
    if (existing) return existing;
    const provider = getProvider(id)!;
    const store = new Store();
    store.dispatch({ type: 'SET_PROVIDER', payload: id });
    const cache = new CacheService();
    cache.setProviderId(id);
    const local = new LocalUsageService(undefined, cache);
    local.setProvider(provider);
    const history = new ApiHistoryService();
    history.setProviderId(id);
    history.setStore(store);
    provider.auth.initSecrets?.(context.secrets);
    const runtime: ProviderRuntime = {
      provider, store, cache, local, history, started: false,
      scheduler: new Scheduler(store, provider.auth, provider.api, cache, local, history),
    };
    runtimes.set(id, runtime);
    const cached = await cache.read();
    const diskAnchors = await cache.readWindowAnchors(id);
    const entries = await history.readFromDisk();
    if (entries.length) store.dispatch({ type: 'API_HISTORY_LOAD', payload: entries });
    if (diskAnchors) store.dispatch({ type: 'WINDOW_ANCHORS_SET', payload: diskAnchors });
    if (cached) {
      store.dispatch({ type: 'CACHE_LOADED', payload: cached.quota, fetchedAt: cached.fetchedAt });
      if (cached.calibration) store.dispatch({ type: 'LOCAL_ESTIMATE', payload: {
        weeklyP: cached.calibration.weeklyP ?? 0, weeklyC: cached.calibration.weeklyC ?? 0,
        weeklyK: cached.calibration.weeklyK ?? 0, windowP: cached.calibration.windowP ?? 0,
        windowC: cached.calibration.windowC ?? 0, windowK: cached.calibration.windowK ?? 0,
        calibratedAt: cached.calibration.calibratedAt,
      } });
    }
    return runtime;
  }

  async function reconcile(): Promise<void> {
    config.setActiveProviderId(activeId);
    const selected = config.statusBarProviders.filter(id => !!getProviderInfo(id));
    for (const id of new Set([activeId, ...selected])) await ensureRuntime(id);
    if (disposed) return;
    for (const [id, runtime] of runtimes) {
      const { store } = runtime;
      store.dispatch({ type: 'UI_SET_DISPLAY_MODE', payload: config.displayMode });
      store.dispatch({ type: 'UI_SET_LANGUAGE', payload: config.language });
      store.dispatch({ type: 'UI_SET_PAUSED', payload: context.globalState.get<boolean>(PAUSE_STATE_KEY, false) });
      if (selected.includes(id)) {
        if (!runtime.statusBar) runtime.statusBar = new StatusBarPresenter(store, runtime.provider);
      } else {
        runtime.statusBar?.dispose();
        runtime.statusBar = undefined;
      }
      const enabled = selected.includes(id) || id === activeId;
      if (enabled && !runtime.started) {
        runtime.scheduler.start();
        if (id === 'codex') runtime.stopResetWatch = watchCodexReset(store);
        if (id === 'gemini') runtime.stopResetWatch = watchAntigravityReset(store);
      }
      if (!enabled && runtime.started) {
        runtime.stopResetWatch?.();
        runtime.stopResetWatch = undefined;
        runtime.scheduler.stop();
        runtime.local.dispose();
      }
      runtime.started = enabled;
    }
    DashboardPanel.updateSelection();
  }

  const showDashboard = (id?: unknown): Promise<void> => enqueue(async () => {
    if (id !== undefined && (typeof id !== 'string' || !getProviderInfo(id))) return;
    if (typeof id === 'string') activeId = id;
    await reconcile();
    if (!disposed) {
      const runtime = runtimes.get(activeId)!;
      DashboardPanel.createOrShow(runtime.store, runtime.provider.auth);
      // A new runtime already has an immediate initial tick scheduled.
      const state = runtime.store.getState();
      if (state.lastFetchAt !== null && !state.isLoading) runtime.scheduler.force();
    }
  });
  const withRuntime = (id: unknown, work: (runtime: ProviderRuntime) => Promise<void> | void): Promise<void> => enqueue(async () => {
    const target = typeof id === 'string' ? id : activeId;
    if (!getProviderInfo(target)) return;
    await work(await ensureRuntime(target));
  });

  context.subscriptions.push(
    vscode.commands.registerCommand('aiStatusHub.showDashboard', showDashboard),
    vscode.commands.registerCommand('aiStatusHub.syncStatusBars', () => enqueue(reconcile)),
    vscode.commands.registerCommand('aiStatusHub.refresh', (id?: unknown) => withRuntime(id, runtime => {
      runtime.scheduler.force();
      DashboardPanel.refreshDeepseekWebsiteCosts(runtime.store);
      DashboardPanel.refreshAutoDLWebsite(runtime.store);
    })),
    vscode.commands.registerCommand('aiStatusHub.deepseekConnectWeb', async () => {
      let auth: DeepseekAuthProvider | undefined;
      await withRuntime('deepseek', runtime => { auth = runtime.provider.auth as DeepseekAuthProvider; });
      if (auth && await auth.startWebLoginFlow()) await withRuntime('deepseek', runtime => runtime.scheduler.force());
    }),
    vscode.commands.registerCommand('aiStatusHub.kimiConnectMembership', async () => {
      let auth: KimiAuthProvider | undefined;
      await withRuntime('kimi', runtime => { auth = runtime.provider.auth as KimiAuthProvider; });
      if (auth && await auth.startMembershipLoginFlow()) {
        await withRuntime('kimi', runtime => runtime.scheduler.force());
      }
    }),
    vscode.commands.registerCommand('aiStatusHub.signIn', async (id?: unknown) => {
      let target: ProviderRuntime | undefined;
      await withRuntime(id, runtime => { target = runtime; });
      if (!target) return;
      const runtime = target;
      // Browser authorization can take minutes; keep the provider-selection queue free.
      try {
        if (runtime.provider.auth.startLoginFlow) {
          if (await runtime.provider.auth.startLoginFlow()) {
            await enqueue(async () => {
              runtime.provider.auth.invalidate();
              if (runtime.provider.id === 'autodl') {
                DashboardPanel.clearAutoDLWebsite(runtime.store);
                runtime.statusBar?.clearAutoDLWebsite();
              } else runtime.local.invalidate();
              runtime.store.dispatch({ type: 'AUTH_STATUS', payload: 'authenticated' });
              runtime.scheduler.force();
            });
          }
        } else {
          const t = makeT(config.effectiveLanguage);
          await vscode.window.showInformationMessage(t('tooltip.loginCommand').replace('{provider}', runtime.provider.ui.displayName.toLowerCase()));
        }
      } catch {
        log('Provider sign-in failed.');
        void vscode.window.showErrorMessage(makeT(config.effectiveLanguage)('tooltip.authFailed'));
      }
    }),
    vscode.commands.registerCommand('aiStatusHub.signOut', (id?: unknown) => withRuntime(id, async runtime => {
      if (runtime.provider.auth.signOut) {
        if (!await runtime.provider.auth.signOut()) return;
      } else if (runtime.provider.id === 'kimi') {
        await context.secrets.delete('aiStatusHub.apiKey');
        await context.secrets.delete('aiStatusHub.oauthCredentials');
        await context.secrets.delete(KIMI_MEMBERSHIP_SECRET_KEY);
      } else {
        // CLI-managed providers (Codex/Claude) must never delete Kimi's private SecretStorage keys.
        void vscode.window.showInformationMessage(
          `${runtime.provider.ui.displayName} credentials are managed by its official CLI.`,
        );
        return;
      }
      runtime.provider.auth.invalidate();
      if (runtime.provider.id === 'autodl') {
        DashboardPanel.clearAutoDLWebsite(runtime.store);
        runtime.statusBar?.clearAutoDLWebsite();
        runtime.store.dispatch({ type: 'AUTH_STATUS', payload: 'missing' });
        return;
      }
      runtime.local.invalidate();
      runtime.store.dispatch({ type: 'SIGN_OUT' });
    })),
    vscode.commands.registerCommand('aiStatusHub.setApiKey', () => promptForApiKey(context, () => {
      const kimi = runtimes.get('kimi');
      if (kimi) {
        kimi.provider.auth.invalidate();
        kimi.scheduler.force();
      }
    })),
    vscode.commands.registerCommand('aiStatusHub.togglePause', () => enqueue(async () => {
      const next = !context.globalState.get<boolean>(PAUSE_STATE_KEY, false);
      await context.globalState.update(PAUSE_STATE_KEY, next);
      for (const runtime of runtimes.values()) {
        runtime.store.dispatch({ type: 'UI_SET_PAUSED', payload: next });
        if (!next && runtime.started) runtime.scheduler.force();
      }
      await vscode.workspace.getConfiguration('aiStatusHub').update('_pauseSignal', Date.now(), true);
    })),
    vscode.commands.registerCommand('aiStatusHub.openSettings', () => {
      void vscode.commands.executeCommand('workbench.action.openSettings', '@ext:kayuii.ai-status-hub');
    }),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (!e.affectsConfiguration('aiStatusHub')) return;
      void enqueue(async () => {
        if (e.affectsConfiguration('aiStatusHub.provider')) {
          const id = await resolveProviderId(config.provider);
          if (getProviderInfo(id)) activeId = id;
          await reconcile();
          DashboardPanel.switchStore(runtimes.get(activeId)!.store, runtimes.get(activeId)!.provider.auth);
        } else {
          await reconcile();
          if (e.affectsConfiguration('aiStatusHub.deepseek.initialAmount')) await config.clearDeepseekInitialAmountFallback();
          if (e.affectsConfiguration('aiStatusHub.deepseek.baseCost')) await config.clearDeepseekBaseCostFallback();
          if (e.affectsConfiguration('aiStatusHub.deepseek.initialAmount') || e.affectsConfiguration('aiStatusHub.deepseek.baseCost')) {
            runtimes.get('deepseek')?.scheduler.force();
          }
        }
      });
    }),
    { dispose: () => {
      disposed = true;
      for (const runtime of runtimes.values()) {
        runtime.stopResetWatch?.();
        runtime.scheduler.stop();
        runtime.local.dispose();
        runtime.statusBar?.dispose();
      }
    } },
  );
  await enqueue(reconcile);
  log(`AI Status Hub ${context.extension?.packageJSON?.version ?? 'unknown'} activated`);
}

export async function deactivate(): Promise<void> {
  for (const runtime of runtimes.values()) {
    runtime.stopResetWatch?.();
    runtime.scheduler.stop();
    runtime.local.dispose();
    runtime.statusBar?.dispose();
    const anchors = runtime.store.getState().windowAnchors;
    if (anchors) await runtime.cache.writeWindowAnchors(runtime.provider.id, anchors);
    await runtime.history.persistIfEnabled();
  }
  runtimes.clear();
  ConfigService.getInstance().initializeSelectionStorage();
  log('AI Status Hub deactivated');
}

async function promptForApiKey(context: vscode.ExtensionContext, onSaved?: () => void): Promise<void> {
  const value = await vscode.window.showInputBox({
    title: 'AI Status Hub – Set Kimi API Key',
    prompt: 'Paste your Kimi API key (sk-...).',
    password: true,
    ignoreFocusOut: true,
    placeHolder: 'sk-...',
  });
  if (!value?.trim()) return;
  await writeApiKey(context.secrets, value.trim());
  onSaved?.();
  void vscode.window.showInformationMessage('Kimi API key saved.');
}
