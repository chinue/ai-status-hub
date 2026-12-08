// DESIGN: v2-provider-abstraction.md#autodl-website
import * as vscode from 'vscode';
import { IAuthProvider } from '../base/types';
import { AUTODL_DASHBOARD_URL, normalizeAutoDLAuthorization } from '../../calc';
import { ConfigService } from '../../config';
import { makeT } from '../../i18n';
import { AutoDLWebApi } from './webApi';

export const AUTODL_WEB_SECRET = 'aiStatusHub.autodl.webAuthorization';

export class AutoDLAuthProvider implements IAuthProvider {
  private secrets?: vscode.SecretStorage;

  constructor(private readonly webApi: Pick<AutoDLWebApi, 'fetchBalance' | 'invalidateCache'> = AutoDLWebApi.getInstance()) {}

  initSecrets(secrets: vscode.SecretStorage): void { this.secrets = secrets; }
  invalidate(): void { this.webApi.invalidateCache(); }
  async resolveToken(): Promise<undefined> { return undefined; }

  async resolveWebToken(): Promise<string | undefined> {
    try { return normalizeAutoDLAuthorization(await this.secrets?.get(AUTODL_WEB_SECRET) ?? '') || undefined; }
    catch { return undefined; }
  }

  async startLoginFlow(): Promise<boolean> {
    const t = makeT(ConfigService.getInstance().effectiveLanguage);
    try {
      const open = t('autodl.viewBilling');
      const action = await vscode.window.showInformationMessage(t('autodl.connect'),
        { modal: true, detail: t('autodl.tokenGuide') }, open, t('autodl.enterToken'));
      if (!action) return false;
      if (action === open) await vscode.env.openExternal(vscode.Uri.parse(AUTODL_DASHBOARD_URL));
      const input = await vscode.window.showInputBox({ title: t('autodl.connect'),
        prompt: t('autodl.tokenPrompt'), password: true, ignoreFocusOut: true });
      if (input === undefined) return false;
      const token = normalizeAutoDLAuthorization(input);
      if (!token) {
        await vscode.window.showErrorMessage(t('autodl.tokenPrompt'));
        return false;
      }
      if (!this.secrets) {
        await vscode.window.showErrorMessage(t('autodl.storageFailed'));
        return false;
      }
      const result = await this.webApi.fetchBalance(token, true);
      if (result.status !== 'ready') {
        await vscode.window.showErrorMessage(t(result.status === 'auth' ? 'autodl.tokenExpired' : 'autodl.queryFailed'));
        return false;
      }
      await this.secrets.store(AUTODL_WEB_SECRET, token);
      await vscode.window.showInformationMessage(t('autodl.connected'));
      return true;
    } catch {
      await vscode.window.showErrorMessage(t('autodl.storageFailed'));
      return false;
    }
  }

  async signOut(): Promise<boolean> {
    try {
      if (!this.secrets) return false;
      await this.secrets.delete(AUTODL_WEB_SECRET);
      this.invalidate();
      return true;
    } catch {
      await vscode.window.showErrorMessage(makeT(ConfigService.getInstance().effectiveLanguage)('autodl.storageFailed'));
      return false;
    }
  }
}
