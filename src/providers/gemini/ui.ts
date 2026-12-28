// DESIGN: v2-provider-abstraction.md#gemini-ui
// AGENTS: keep-minimal

import { IUIProvider } from '../base/types';

export const geminiUIProvider: IUIProvider = {
  mainIcon: '\u2726',
  statusBarName: 'Gemini CLI Usage',
  dashboardTitle: 'Gemini Dashboard',
  displayName: 'Gemini',
  officialUrl: 'https://ai.google.dev/gemini-api/docs/pricing',
  extensionDisplayName: 'GeminiStatusPro',
};
