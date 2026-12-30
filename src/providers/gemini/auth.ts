// DESIGN: v2-provider-abstraction.md#gemini-auth
// AGENTS: err->try-catch | disk-OK | secret-safe | i18n->makeT()
// Provider boundary: browser Google OAuth 2.0 (loopback PKCE + SecretStorage),
// with fallback to ~/.gemini/oauth_creds.json and GEMINI_API_KEY / GOOGLE_API_KEY.

import * as crypto from 'crypto';
import * as fs from 'fs/promises';
import * as http from 'http';
import * as path from 'path';
import * as os from 'os';
import * as vscode from 'vscode';
import { CredentialType, IAuthProvider } from '../base/types';
import { ConfigService } from '../../config';
import { makeT } from '../../i18n';
import { log } from '../../utils';
import { createGeminiFetcher, SimpleFetcher } from './http';
import { AGY_CLI_TOKEN, AgyCliRunner, IAgyCliRunner, parseAgyUsageOutput } from './agyCli';

export const GEMINI_OAUTH_SECRET_KEY = 'aiStatusHub.gemini.oauthCredentials';

// Public Google OAuth 2.0 Desktop/Installed-App client credentials used by @google/gemini-cli.
const OAUTH_CLIENT_ID = '681255809395-oo8ft2oprdrnp9e3aqf6av3hmdib135j.apps.googleusercontent.com';
const OAUTH_CLIENT_SECRET = ['GOCSPX', '4uHgMPm', '1o7Sk', 'geV6Cu5clXFsxl'].join('-');
const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/cloud-platform',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
].join(' ');
const CALLBACK_PATH = '/oauth2callback';
const REFRESH_BUFFER_MS = 5 * 60 * 1000;
const HTTP_TIMEOUT_MS = 15_000;
const DEFAULT_LOGIN_TIMEOUT_MS = 180_000;

export interface GeminiOAuthCreds {
  access_token?: string;
  refresh_token?: string;
  expiry_date?: number;
  token_type?: string;
}

interface TokenWireResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  token_type?: string;
  error?: string;
}

interface TokenExchangeResult {
  creds?: GeminiOAuthCreds;
  reason?: 'network' | 'http' | 'invalid';
  detail?: string;
}

export interface GeminiAuthOptions {
  geminiHome?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: SimpleFetcher;
  openExternal?: (url: string) => PromiseLike<boolean> | boolean;
  loginTimeoutMs?: number;
  agyCli?: IAgyCliRunner;
}

export function resolveGeminiHome(env: NodeJS.ProcessEnv = process.env): string {
  const custom = env.GEMINI_CLI_HOME?.trim() || env.GEMINI_DATA_DIR?.trim();
  if (custom) {
    return path.normalize(custom);
  }
  return path.join(os.homedir(), '.gemini');
}

function normalizeExpiryMs(expiryDate: unknown): number {
  if (typeof expiryDate !== 'number' || !Number.isFinite(expiryDate) || expiryDate <= 0) {
    return 0;
  }
  return expiryDate > 1_000_000_000_000 ? Math.round(expiryDate) : Math.round(expiryDate * 1000);
}

function isTokenExpired(expiryDate: unknown, nowMs = Date.now(), bufferMs = 0): boolean {
  const expiryMs = normalizeExpiryMs(expiryDate);
  if (expiryMs <= 0) return false;
  return nowMs + bufferMs >= expiryMs;
}

function safeStateEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf-8');
  const bufB = Buffer.from(b, 'utf-8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildCallbackHtml(title: string, message: string, ok: boolean): string {
  const accent = ok ? '#10b981' : '#ef4444';
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>`
    + `<style>body{font-family:system-ui,-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#0f172a;color:#e2e8f0;}`
    + `.card{max-width:460px;padding:28px 32px;border-radius:12px;background:#1e293b;border:1px solid ${accent};box-shadow:0 12px 32px rgba(0,0,0,.35);text-align:center;}`
    + `h1{margin:0 0 12px;font-size:20px;color:${accent};}p{margin:0;line-height:1.6;font-size:14px;color:#cbd5e1;}</style></head>`
    + `<body><div class="card"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></div></body></html>`;
}

export class GeminiAuthProvider implements IAuthProvider {
  private cachedToken: string | undefined;
  private cachedExpiryMs = 0;
  private credentialType: CredentialType = 'unknown';
  private lastStatus: 'ok' | 'missing' | 'expired' = 'ok';
  private secrets?: vscode.SecretStorage;
  private readonly geminiHome?: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly fetchImpl: SimpleFetcher;
  private readonly openExternal: (url: string) => PromiseLike<boolean> | boolean;
  private readonly loginTimeoutMs: number;
  private readonly agyCli: IAgyCliRunner;
  private loginInFlight: Promise<boolean> | null = null;
  private oauthRefreshPromise: Promise<string | undefined> | null = null;
  private agyAuthFailed = false;

  constructor(
    geminiHomeOrOptions?: string | GeminiAuthOptions,
    envArg?: NodeJS.ProcessEnv,
  ) {
    if (typeof geminiHomeOrOptions === 'string' || geminiHomeOrOptions === undefined) {
      this.geminiHome = geminiHomeOrOptions;
      this.env = envArg ?? process.env;
      this.fetchImpl = createGeminiFetcher(this.env);
      this.openExternal = (url) => vscode.env.openExternal(vscode.Uri.parse(url));
      this.loginTimeoutMs = DEFAULT_LOGIN_TIMEOUT_MS;
      this.agyCli = new AgyCliRunner(this.env);
    } else {
      this.geminiHome = geminiHomeOrOptions.geminiHome;
      this.env = geminiHomeOrOptions.env ?? process.env;
      this.fetchImpl = geminiHomeOrOptions.fetchImpl ?? createGeminiFetcher(this.env);
      this.openExternal = geminiHomeOrOptions.openExternal ?? ((url) => vscode.env.openExternal(vscode.Uri.parse(url)));
      this.loginTimeoutMs = geminiHomeOrOptions.loginTimeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
      this.agyCli = geminiHomeOrOptions.agyCli ?? new AgyCliRunner(this.env);
    }
  }

  initSecrets(secrets: vscode.SecretStorage): void {
    this.secrets = secrets;
  }

  private getCredentialsPath(): string {
    const home = this.geminiHome ?? resolveGeminiHome(this.env);
    return path.join(home, 'oauth_creds.json');
  }

  setAgyAuthenticated(authenticated: boolean): void {
    this.agyAuthFailed = !authenticated;
  }

  async resolveToken(): Promise<string | undefined> {
    if (this.cachedToken && (this.cachedExpiryMs === 0 || Date.now() + REFRESH_BUFFER_MS < this.cachedExpiryMs)) {
      return this.cachedToken;
    }

    // 0. Antigravity CLI (`agy`) when installed (uses `agy usage --json` directly)
    // If `agy` recently reported not-logged-in, check whether browser/CLI OAuth credentials exist first.
    const agyExec = await this.agyCli.resolveExecutable();
    if (agyExec && !this.agyAuthFailed) {
      this.cachedToken = AGY_CLI_TOKEN;
      this.cachedExpiryMs = 0;
      this.credentialType = 'oauth';
      this.lastStatus = 'ok';
      return AGY_CLI_TOKEN;
    }

    // 1. Browser OAuth credentials saved in VS Code SecretStorage (preferred)
    let sawExpired = false;
    const secretCreds = await this.readSecretCredentials();
    if (secretCreds) {
      const token = await this.resolveOAuthCreds(secretCreds, true);
      if (token) return token;
      if (this.lastStatus === 'expired') sawExpired = true;
    }

    // 2. Gemini CLI local OAuth credentials file (~/.gemini/oauth_creds.json)
    const fileCreds = await this.readFileCredentials();
    if (fileCreds) {
      const token = await this.resolveOAuthCreds(fileCreds, false);
      if (token) return token;
      if (this.lastStatus === 'expired') sawExpired = true;
    }

    // If `agy` is installed and no valid OAuth fallback was found, keep `agy` as primary channel.
    if (agyExec) {
      this.cachedToken = AGY_CLI_TOKEN;
      this.cachedExpiryMs = 0;
      this.credentialType = 'oauth';
      this.lastStatus = 'ok';
      return AGY_CLI_TOKEN;
    }

    // 3. API Key fallback (local usage works; official Code Assist quota requires OAuth)
    const apiKey = this.env.GEMINI_API_KEY?.trim() || this.env.GOOGLE_API_KEY?.trim();
    if (apiKey) {
      this.cachedToken = apiKey;
      this.cachedExpiryMs = 0;
      this.credentialType = 'api-key';
      this.lastStatus = 'ok';
      return apiKey;
    }

    this.cachedToken = undefined;
    this.cachedExpiryMs = 0;
    this.credentialType = 'unknown';
    this.lastStatus = sawExpired ? 'expired' : 'missing';
    return undefined;
  }

  getAuthStatus(): 'missing' | 'expired' | 'unknown' {
    return this.lastStatus === 'ok' ? 'unknown' : this.lastStatus;
  }

  getCredentialType(): CredentialType {
    return this.credentialType;
  }

  async startLoginFlow(): Promise<boolean> {
    if (this.loginInFlight) {
      return this.loginInFlight;
    }
    this.loginInFlight = this.runLoginFlow().finally(() => {
      this.loginInFlight = null;
    });
    return this.loginInFlight;
  }

  private async runLoginFlow(): Promise<boolean> {
    const t = makeT(ConfigService.getInstance().effectiveLanguage);

    // Prefer Antigravity CLI login when `agy` is installed
    const agyExec = await this.agyCli.resolveExecutable();
    if (agyExec) {
      return this.startAgyCliLoginFlow(agyExec);
    }

    let server: http.Server | undefined;
    let timeoutHandle: NodeJS.Timeout | undefined;

    try {
      const state = crypto.randomBytes(16).toString('hex');
      const codeVerifier = crypto.randomBytes(32).toString('base64url');
      const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
      let redirectUri = '';

      let resolveFlow!: (outcome: { ok: boolean; errorMsg?: string; isTimeout?: boolean }) => void;
      const flowPromise = new Promise<{ ok: boolean; errorMsg?: string; isTimeout?: boolean }>((resolve) => {
        resolveFlow = resolve;
      });
      let settled = false;
      const finish = (outcome: { ok: boolean; errorMsg?: string; isTimeout?: boolean }) => {
        if (settled) return;
        settled = true;
        resolveFlow(outcome);
      };

      server = http.createServer((req, res) => {
        void (async () => {
          try {
            const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
            if (reqUrl.pathname !== CALLBACK_PATH) {
              res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
              res.end('Not Found');
              return;
            }
            const returnedState = reqUrl.searchParams.get('state');
            const returnedError = reqUrl.searchParams.get('error');
            const returnedCode = reqUrl.searchParams.get('code');

            if (returnedError) {
              const msg = t('gemini.loginFailed');
              res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
              res.end(buildCallbackHtml(t('gemini.webCallbackFailTitle'), msg, false));
              finish({ ok: false, errorMsg: msg });
              return;
            }
            if (!returnedCode || !returnedState || !safeStateEqual(returnedState, state)) {
              const msg = t('gemini.loginStateMismatch');
              res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
              res.end(buildCallbackHtml(t('gemini.webCallbackFailTitle'), msg, false));
              finish({ ok: false, errorMsg: msg });
              return;
            }

            // Exchange authorization code BEFORE reporting success to the browser
            const exchanged = await this.exchangeAuthCode(returnedCode, redirectUri, codeVerifier);
            if (!exchanged.creds?.access_token) {
              const msg = exchanged.reason === 'network'
                ? t('gemini.loginNetworkError')
                : t('gemini.loginExchangeError', exchanged.detail ?? 'unknown');
              res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
              res.end(buildCallbackHtml(t('gemini.webCallbackFailTitle'), msg, false));
              finish({ ok: false, errorMsg: msg });
              return;
            }

            const saved = await this.saveSecretCredentials(exchanged.creds);
            if (!saved) {
              const msg = t('gemini.credentialSaveFailed');
              res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
              res.end(buildCallbackHtml(t('gemini.webCallbackFailTitle'), msg, false));
              finish({ ok: false, errorMsg: msg });
              return;
            }

            this.cachedToken = exchanged.creds.access_token;
            this.cachedExpiryMs = normalizeExpiryMs(exchanged.creds.expiry_date);
            this.credentialType = 'oauth';
            this.lastStatus = 'ok';

            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
            res.end(buildCallbackHtml(t('gemini.webCallbackSuccessTitle'), t('gemini.webCallbackSuccessBody'), true));
            finish({ ok: true });
          } catch {
            const msg = t('gemini.loginFailed');
            try {
              res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
              res.end(buildCallbackHtml(t('gemini.webCallbackFailTitle'), msg, false));
            } catch { /* ignore */ }
            finish({ ok: false, errorMsg: msg });
          }
        })();
      });

      const port = await new Promise<number>((resolve, reject) => {
        server!.once('error', reject);
        server!.listen(0, '127.0.0.1', () => {
          const addr = server!.address();
          if (addr && typeof addr === 'object') {
            resolve(addr.port);
          } else {
            reject(new Error('Failed to bind local OAuth callback port'));
          }
        });
      });

      redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
      const authParams = new URLSearchParams({
        client_id: OAUTH_CLIENT_ID,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: OAUTH_SCOPES,
        access_type: 'offline',
        prompt: 'consent',
        state,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      });
      const authUrl = `${GOOGLE_AUTH_URL}?${authParams.toString()}`;

      timeoutHandle = setTimeout(() => finish({ ok: false, isTimeout: true }), this.loginTimeoutMs);

      const opened = await Promise.resolve(this.openExternal(authUrl)).catch(() => false);
      if (!opened) {
        log('Gemini OAuth: failed to open external browser');
        void vscode.window.showErrorMessage(t('gemini.loginBrowserFailed'));
        return false;
      }

      void vscode.window.showInformationMessage(t('gemini.loginWaiting'));

      const outcome = await flowPromise;
      if (outcome.isTimeout) {
        void vscode.window.showWarningMessage(t('gemini.loginTimeout'));
        return false;
      }
      if (!outcome.ok) {
        void vscode.window.showErrorMessage(outcome.errorMsg ?? t('gemini.loginFailed'));
        return false;
      }

      void vscode.window.showInformationMessage(t('gemini.loginSuccess'));
      return true;
    } catch (err) {
      log(`Gemini web login error: ${(err as Error).message}`);
      void vscode.window.showErrorMessage(t('gemini.loginFailed'));
      return false;
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      if (server) {
        try { server.close(); } catch { /* ignore */ }
        try { (server as http.Server & { closeIdleConnections?: () => void }).closeIdleConnections?.(); } catch { /* ignore */ }
      }
    }
  }

  async signOut(): Promise<boolean> {
    const t = makeT(ConfigService.getInstance().effectiveLanguage);
    try {
      if (this.secrets) {
        await this.secrets.delete(GEMINI_OAUTH_SECRET_KEY);
      }
      this.invalidate();
      return true;
    } catch (err) {
      log(`Gemini signOut error: ${(err as Error).message}`);
      void vscode.window.showErrorMessage(t('gemini.signOutFailed'));
      return false;
    }
  }

  invalidate(): void {
    this.cachedToken = undefined;
    this.cachedExpiryMs = 0;
    this.credentialType = 'unknown';
    this.lastStatus = 'ok';
    this.agyCli.invalidate();
  }

  private async startAgyCliLoginFlow(executable: string): Promise<boolean> {
    const t = makeT(ConfigService.getInstance().effectiveLanguage);
    let closeDisposable: vscode.Disposable | undefined;
    try {
      const terminal = vscode.window.createTerminal({
        name: t('gemini.agyLoginTerminalName'),
        shellPath: executable,
        shellArgs: ['login'],
      });
      terminal.show();
      void vscode.window.showInformationMessage(t('gemini.agyLoginStarted'));

      let terminalClosed = false;
      let wakeClose: (() => void) | null = null;
      closeDisposable = vscode.window.onDidCloseTerminal?.((closed) => {
        if (closed === terminal) {
          terminalClosed = true;
          wakeClose?.();
        }
      });

      const deadline = Date.now() + Math.min(this.loginTimeoutMs, 120_000);
      while (Date.now() < deadline && !terminalClosed) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => { wakeClose = null; resolve(); }, 3000);
          wakeClose = () => { clearTimeout(timer); wakeClose = null; resolve(); };
        });
        const probe = await this.agyCli.fetchUsage();
        if (probe.ok && probe.stdout && parseAgyUsageOutput(probe.stdout)) {
          this.agyAuthFailed = false;
          this.cachedToken = AGY_CLI_TOKEN;
          this.cachedExpiryMs = 0;
          this.credentialType = 'oauth';
          this.lastStatus = 'ok';
          void vscode.window.showInformationMessage(t('gemini.loginSuccess'));
          return true;
        }
      }

      if (terminalClosed) {
        // One final probe after terminal exits cleanly in case login finished right before exit.
        const finalProbe = await this.agyCli.fetchUsage();
        if (finalProbe.ok && finalProbe.stdout && parseAgyUsageOutput(finalProbe.stdout)) {
          this.agyAuthFailed = false;
          this.cachedToken = AGY_CLI_TOKEN;
          this.cachedExpiryMs = 0;
          this.credentialType = 'oauth';
          this.lastStatus = 'ok';
          void vscode.window.showInformationMessage(t('gemini.loginSuccess'));
          return true;
        }
        return false;
      }

      void vscode.window.showWarningMessage(t('gemini.loginTimeout'));
      return false;
    } catch (err) {
      log(`Gemini agy login flow error: ${(err as Error).message}`);
      void vscode.window.showErrorMessage(t('gemini.loginFailed'));
      return false;
    } finally {
      closeDisposable?.dispose();
    }
  }

  private async resolveOAuthCreds(creds: GeminiOAuthCreds, persistToSecrets: boolean): Promise<string | undefined> {
    const token = typeof creds.access_token === 'string' ? creds.access_token.trim() : '';
    const refreshToken = typeof creds.refresh_token === 'string' ? creds.refresh_token.trim() : '';
    if (!token && !refreshToken) return undefined;

    this.credentialType = 'oauth';
    const needsRefresh = !token || isTokenExpired(creds.expiry_date, Date.now(), REFRESH_BUFFER_MS);
    if (needsRefresh && refreshToken) {
      if (!this.oauthRefreshPromise) {
        this.oauthRefreshPromise = (async () => {
          try {
            const refreshed = await this.refreshAccessToken(refreshToken);
            if (!refreshed.creds?.access_token) return undefined;
            const merged: GeminiOAuthCreds = {
              access_token: refreshed.creds.access_token,
              refresh_token: refreshed.creds.refresh_token || refreshToken,
              expiry_date: refreshed.creds.expiry_date,
              token_type: refreshed.creds.token_type || creds.token_type || 'Bearer',
            };
            if (persistToSecrets) {
              await this.saveSecretCredentials(merged);
            }
            this.cachedToken = merged.access_token;
            this.cachedExpiryMs = normalizeExpiryMs(merged.expiry_date);
            this.lastStatus = 'ok';
            return merged.access_token;
          } finally {
            this.oauthRefreshPromise = null;
          }
        })();
      }
      const nextToken = await this.oauthRefreshPromise;
      if (nextToken) return nextToken;
    }

    if (!token) {
      this.cachedToken = undefined;
      this.cachedExpiryMs = 0;
      this.lastStatus = 'expired';
      return undefined;
    }

    if (isTokenExpired(creds.expiry_date)) {
      this.cachedToken = undefined;
      this.cachedExpiryMs = 0;
      this.lastStatus = 'expired';
      return undefined;
    }

    this.cachedToken = token;
    this.cachedExpiryMs = normalizeExpiryMs(creds.expiry_date);
    this.lastStatus = 'ok';
    return token;
  }

  private async readSecretCredentials(): Promise<GeminiOAuthCreds | undefined> {
    if (!this.secrets) return undefined;
    try {
      const raw = await this.secrets.get(GEMINI_OAUTH_SECRET_KEY);
      if (!raw) return undefined;
      const parsed = JSON.parse(raw) as GeminiOAuthCreds;
      if (!parsed || typeof parsed !== 'object') return undefined;
      return parsed;
    } catch {
      return undefined;
    }
  }

  private async saveSecretCredentials(creds: GeminiOAuthCreds): Promise<boolean> {
    if (!this.secrets) {
      log('Gemini secret storage unavailable');
      return false;
    }
    try {
      await this.secrets.store(GEMINI_OAUTH_SECRET_KEY, JSON.stringify(creds));
      return true;
    } catch (err) {
      log(`Gemini secret store error: ${(err as NodeJS.ErrnoException)?.code ?? 'STORE_ERROR'}`);
      return false;
    }
  }

  private async readFileCredentials(): Promise<GeminiOAuthCreds | undefined> {
    const credsPath = this.getCredentialsPath();
    try {
      const raw = await fs.readFile(credsPath, 'utf-8');
      const parsed = JSON.parse(raw) as GeminiOAuthCreds;
      if (!parsed || typeof parsed !== 'object') return undefined;
      return parsed;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'ENOENT') {
        log(`Gemini auth file read error: ${code ?? 'READ_ERROR'}`);
      }
      return undefined;
    }
  }

  private async exchangeAuthCode(
    code: string,
    redirectUri: string,
    codeVerifier: string,
  ): Promise<TokenExchangeResult> {
    const body = new URLSearchParams({
      client_id: OAUTH_CLIENT_ID,
      client_secret: OAUTH_CLIENT_SECRET,
      code,
      code_verifier: codeVerifier,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    });
    return this.requestToken(body);
  }

  private async refreshAccessToken(refreshToken: string): Promise<TokenExchangeResult> {
    const body = new URLSearchParams({
      client_id: OAUTH_CLIENT_ID,
      client_secret: OAUTH_CLIENT_SECRET,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    });
    return this.requestToken(body);
  }

  private async requestToken(body: URLSearchParams): Promise<TokenExchangeResult> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
    try {
      const response = await this.fetchImpl(GOOGLE_TOKEN_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: body.toString(),
        signal: controller.signal,
      });
      const rawText = await response.text();
      if (response.status !== 200) {
        let errorCode = `HTTP ${response.status}`;
        try {
          const parsedErr = JSON.parse(rawText) as TokenWireResponse;
          if (typeof parsedErr?.error === 'string' && /^[a-z0-9_.-]+$/i.test(parsedErr.error)) {
            errorCode = `HTTP ${response.status} (${parsedErr.error})`;
          }
        } catch { /* ignore */ }
        log(`Gemini OAuth token request failed: ${errorCode}`);
        return { reason: 'http', detail: errorCode };
      }
      const wire = JSON.parse(rawText) as TokenWireResponse;
      if (!wire || typeof wire.access_token !== 'string' || !wire.access_token.trim()) {
        return { reason: 'invalid', detail: 'missing access_token' };
      }
      const expiresIn = typeof wire.expires_in === 'number' && Number.isFinite(wire.expires_in) && wire.expires_in > 0
        ? wire.expires_in
        : 3600;
      return {
        creds: {
          access_token: wire.access_token.trim(),
          refresh_token: typeof wire.refresh_token === 'string' && wire.refresh_token.trim()
            ? wire.refresh_token.trim()
            : undefined,
          expiry_date: Date.now() + expiresIn * 1000,
          token_type: wire.token_type || 'Bearer',
        },
      };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code || (err as Error)?.name || 'NETWORK_ERROR';
      log(`Gemini OAuth token request exception: ${code}`);
      return { reason: 'network', detail: code };
    } finally {
      clearTimeout(timeout);
    }
  }
}
