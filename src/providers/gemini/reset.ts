// DESIGN: v2-provider-abstraction.md#antigravity-reset
import type { CodexReset } from '../../types';
import type { Store } from '../../store';
import { parseAntigravityReset } from '../../calc';
import { fetchAihotReset, watchCodexReset } from '../codex/reset';

export const ANTIGRAVITY_RESET_URL = 'https://aihot.news/antigravity-reset';

export async function fetchAntigravityReset(): Promise<CodexReset | null> {
  return fetchAihotReset(ANTIGRAVITY_RESET_URL, parseAntigravityReset);
}

export function watchAntigravityReset(store: Store, load = fetchAntigravityReset): () => void {
  return watchCodexReset(store, load);
}
