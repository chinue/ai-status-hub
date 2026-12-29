// DESIGN: v2-provider-abstraction.md#codex-reset
import fetch from 'node-fetch';
import type { CodexReset } from '../../types';
import type { Store } from '../../store';
import { parseCodexReset } from '../../calc';

export const CODEX_RESET_URL = 'https://aihot.news/codex-reset';

export async function fetchAihotReset(url: string, parse: (html: string) => CodexReset | null): Promise<CodexReset | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(url, {
      headers: { Accept: 'text/html', 'User-Agent': 'AI-Status-Hub/0.6' },
      signal: controller.signal, size: 1024 * 1024, redirect: 'error',
    });
    return response.ok ? parse(await response.text()) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchCodexReset(): Promise<CodexReset | null> {
  return fetchAihotReset(CODEX_RESET_URL, parseCodexReset);
}

// One polling loop per enabled Codex runtime, independent of panel lifetime.
export function watchCodexReset(store: Store, load = fetchCodexReset): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let paused = store.getState().ui.isPaused;

  async function refresh(): Promise<void> {
    const request = ++generation;
    const event = await load();
    if (request !== generation) return;
    const now = Date.now();
    const active = event && event.through > now ? event : null;
    const delay = active ? Math.min(600000, active.through - now) : 600000;
    timer = setTimeout(() => {
      if (active && active.through <= Date.now()) store.dispatch({ type: 'CODEX_RESET', payload: null });
      if (request === generation) void refresh();
    }, delay);
    store.dispatch({ type: 'CODEX_RESET', payload: active });
  }

  const unsubscribe = store.subscribe(state => {
    if (paused === state.ui.isPaused) return;
    paused = state.ui.isPaused;
    generation++;
    clearTimeout(timer);
    if (paused) store.dispatch({ type: 'CODEX_RESET', payload: null });
    else void refresh();
  });
  if (!paused) void refresh();
  return () => {
    unsubscribe();
    generation++;
    clearTimeout(timer);
    if (store.getState().codexReset) store.dispatch({ type: 'CODEX_RESET', payload: null });
  };
}
