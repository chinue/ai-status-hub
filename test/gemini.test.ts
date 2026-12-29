import { expect } from 'chai';
import * as fs from 'fs/promises';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { getProvider, getProviderInfo, listProviders } from '../src/providers/registry';
import { GeminiAuthProvider, GEMINI_OAUTH_SECRET_KEY } from '../src/providers/gemini/auth';
import { AGY_CLI_TOKEN, IAgyCliRunner, parseAgyUsageOutput } from '../src/providers/gemini/agyCli';
import { resolveProxyUrl } from '../src/providers/gemini/http';
import { GeminiApiProvider, parseGeminiQuotaResponse, extractGoogleErrorReason } from '../src/providers/gemini/api';
import { GeminiLocalParser, defaultGeminiSessionRoots, normalizeGeminiModel, parseAntigravityTranscriptRecord, parseGeminiMessageRecord } from '../src/providers/gemini/localParser';
import { GeminiPricingProvider, DEFAULT_GEMINI_PRICING } from '../src/providers/gemini/pricing';
import { ClaudePricingProvider } from '../src/providers/claude/pricing';
import { formatProviderLogo, normalizeStatusBarProviders, pricingModelKey, resolveLocalWindowStart, resolveThirdPartyPct } from '../src/calc';
import { ConfigService } from '../src/config';
import { makeT } from '../src/i18n';

const noAgyCli: IAgyCliRunner = {
  resolveExecutable: async () => undefined,
  fetchUsage: async () => ({ ok: false, notFound: true }),
  invalidate: () => {},
};

describe('Gemini provider', () => {
  describe('registration, UI, and pricing', () => {
    it('registers gemini in provider registry and status bar choices', () => {
      const info = getProviderInfo('gemini');
      expect(info).to.exist;
      expect(info!.displayName).to.equal('Gemini');
      expect(listProviders().some(p => p.id === 'gemini')).to.equal(true);
      expect(normalizeStatusBarProviders(['gemini', 'codex'])).to.deep.equal(['gemini', 'codex']);

      const provider = getProvider('gemini');
      expect(provider).to.exist;
      expect(provider!.id).to.equal('gemini');
      expect(provider!.currency).to.deep.equal({ code: 'USD', symbol: '$' });
      expect(formatProviderLogo(provider!.ui.mainIcon)).to.include('<svg');

      const config = ConfigService.getInstance();
      expect(config.currencyForProvider('gemini')).to.deep.equal({ code: 'USD', symbol: '$' });
      try {
        config.setActiveProviderId('gemini');
        expect(config.defaultModelName).to.equal('gemini-2.5-pro');
        expect(config.pricingOfficialUrl).to.include('ai.google.dev');
      } finally {
        config.setActiveProviderId('codex');
      }
    });

    it('maps Gemini model names to pricing keys and computes USD costs', () => {
      expect(pricingModelKey('gemini-3.1-pro-preview', 'gemini')).to.equal('gemini3_1Pro');
      expect(pricingModelKey('models/gemini-3-pro', 'gemini')).to.equal('gemini3_1Pro');
      expect(pricingModelKey('gemini-3.8-flash', 'gemini')).to.equal('gemini3Flash');
      expect(pricingModelKey('gemini-2.5-pro', 'gemini')).to.equal('gemini2_5Pro');
      expect(pricingModelKey('gemini-2.5-flash', 'gemini')).to.equal('gemini2_5Flash');
      expect(pricingModelKey('gemini-2.5-flash-lite', 'gemini')).to.equal('gemini2_5FlashLite');
      expect(pricingModelKey('gemini-2.0-flash', 'gemini')).to.equal('gemini2_0Flash');
      expect(pricingModelKey('gemini-2.0-flash-lite', 'gemini')).to.equal('gemini2_0FlashLite');
      expect(pricingModelKey('gemini-4-neon-medium', 'gemini')).to.equal('gemini4Neon');
      expect(pricingModelKey('gemini-4-carbon-high', 'gemini')).to.equal('gemini4Carbon');
      expect(pricingModelKey('gemini-4-hydrogen-low', 'gemini')).to.equal('gemini4Hydrogen');
      expect(pricingModelKey('gemini-helium-medium', 'gemini')).to.equal('geminiHelium');

      const pricingProvider = new GeminiPricingProvider();
      const claudeProvider = new ClaudePricingProvider();
      expect(pricingProvider.getPricing('claude-sonnet-4')).to.deep.equal(claudeProvider.getPricing('claude-sonnet-4'));
      expect(pricingProvider.getPricing('claude-opus-5-5')).to.deep.equal(claudeProvider.getPricing('claude-opus-5-5'));
      const pro = pricingProvider.getPricing('gemini-2.5-pro');
      expect(pro.inputPerMillion).to.equal(DEFAULT_GEMINI_PRICING.gemini2_5Pro.inputPerMillion);
      const cost = pricingProvider.calculateCost(
        { inputOther: 1_000_000, output: 500_000, inputCacheRead: 2_000_000, inputCacheCreation: 0 },
        pro,
      );
      // 1.25 + 5.00 + 0.25 = 6.50
      expect(cost).to.be.closeTo(6.5, 1e-6);
    });

    it('registers every DEFAULT_GEMINI_PRICING model key in package.json', async () => {
      const pkg = JSON.parse(await fs.readFile(path.join(process.cwd(), 'package.json'), 'utf-8'));
      const props = pkg.contributes.configuration.properties;
      for (const [key, defaults] of Object.entries(DEFAULT_GEMINI_PRICING)) {
        for (const field of ['inputPerMillion', 'outputPerMillion', 'cacheReadPerMillion', 'cacheCreatePerMillion'] as const) {
          const propKey = `aiStatusHub.pricing.gemini.models.${key}.${field}`;
          expect(props, `missing pricing key ${propKey}`).to.have.property(propKey);
          expect(props[propKey].default, `default mismatch for ${propKey}`).to.equal(defaults[field]);
        }
      }
      expect(ConfigService.getInstance().refreshIntervalSecondsFor('gemini')).to.equal(120);
      expect(ConfigService.getInstance().refreshIntervalSecondsFor('codex')).to.equal(300);

      // Local window clamping prevents zeroed stats when resetAt is 0 or > window duration
      const now = 1_750_000_000_000;
      const fiveHours = 5 * 3600 * 1000;
      const sevenDays = 7 * 24 * 3600 * 1000;
      expect(resolveLocalWindowStart(0, sevenDays, now)).to.equal(now - sevenDays);
      expect(resolveLocalWindowStart(now + 12 * 3600 * 1000, fiveHours, now)).to.equal(now - fiveHours);
      expect(resolveLocalWindowStart(now + 3 * 3600 * 1000, fiveHours, now)).to.equal(now - 2 * 3600 * 1000);

      // Third-party quota percentage resets to 0 after resetAt passes
      expect(resolveThirdPartyPct(75, now + 60_000, now)).to.equal(75);
      expect(resolveThirdPartyPct(75, now - 1_000, now)).to.equal(0);
      expect(resolveThirdPartyPct(75, 0, now)).to.equal(75);
    });

    it('provides bilingual translations for Gemini messages', () => {
      const en = makeT('en');
      const zh = makeT('zh-CN');
      expect(en('provider.gemini')).to.equal('Gemini');
      expect(zh('provider.gemini')).to.equal('Gemini');
      expect(en('gemini.oauthRequired')).to.not.equal('gemini.oauthRequired');
      expect(zh('gemini.oauthRequired')).to.not.equal('gemini.oauthRequired');
      expect(zh('gemini.oauthRequired')).to.not.equal(en('gemini.oauthRequired'));
    });
  });

  describe('GeminiAuthProvider', () => {
    let tmpDir: string;

    beforeEach(async () => {
      tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-status-hub-gemini-auth-'));
    });

    afterEach(async () => {
      await fs.rm(tmpDir, { recursive: true, force: true });
    });

    it('reads valid OAuth access_token from oauth_creds.json', async () => {
      await fs.writeFile(
        path.join(tmpDir, 'oauth_creds.json'),
        JSON.stringify({ access_token: 'ya29.valid', expiry_date: Date.now() + 3600_000 }),
        'utf-8',
      );
      const auth = new GeminiAuthProvider({ geminiHome: tmpDir, env: {}, agyCli: noAgyCli });
      expect(await auth.resolveToken()).to.equal('ya29.valid');
      expect(auth.getCredentialType()).to.equal('oauth');
      expect(auth.getAuthStatus()).to.equal('unknown');
    });

    it('marks expired OAuth token as expired and returns undefined so fallbacks can run', async () => {
      await fs.writeFile(
        path.join(tmpDir, 'oauth_creds.json'),
        JSON.stringify({ access_token: 'ya29.expired', expiry_date: Date.now() - 60_000 }),
        'utf-8',
      );
      const auth = new GeminiAuthProvider({ geminiHome: tmpDir, env: {}, agyCli: noAgyCli });
      expect(await auth.resolveToken()).to.equal(undefined);
      expect(auth.getCredentialType()).to.equal('unknown');
      expect(auth.getAuthStatus()).to.equal('expired');
    });

    it('falls back to GEMINI_API_KEY when OAuth file token is expired and cannot refresh', async () => {
      await fs.writeFile(
        path.join(tmpDir, 'oauth_creds.json'),
        JSON.stringify({ access_token: 'ya29.expired', expiry_date: Date.now() - 60_000 }),
        'utf-8',
      );
      const auth = new GeminiAuthProvider({ geminiHome: tmpDir, env: { GEMINI_API_KEY: 'AIza-fallback' }, agyCli: noAgyCli });
      expect(await auth.resolveToken()).to.equal('AIza-fallback');
      expect(auth.getCredentialType()).to.equal('api-key');
    });

    it('falls back to GEMINI_API_KEY when OAuth file is absent', async () => {
      const auth = new GeminiAuthProvider({ geminiHome: tmpDir, env: { GEMINI_API_KEY: 'AIza-test-key' }, agyCli: noAgyCli });
      expect(await auth.resolveToken()).to.equal('AIza-test-key');
      expect(auth.getCredentialType()).to.equal('api-key');
    });

    it('handles missing or malformed credentials safely', async () => {
      await fs.writeFile(path.join(tmpDir, 'oauth_creds.json'), '{not-json', 'utf-8');
      const auth = new GeminiAuthProvider({ geminiHome: tmpDir, env: {}, agyCli: noAgyCli });
      expect(await auth.resolveToken()).to.equal(undefined);
      expect(auth.getAuthStatus()).to.equal('missing');
    });

    it('completes browser OAuth loopback flow with PKCE and saves credentials to SecretStorage', async () => {
      const store = new Map<string, string>();
      const secrets = {
        get: async (k: string) => store.get(k),
        store: async (k: string, v: string) => { store.set(k, v); },
        delete: async (k: string) => { store.delete(k); },
      } as any;

      let exchangedForm: URLSearchParams | null = null;
      const mockFetch = async (_url: string, init: any) => {
        exchangedForm = new URLSearchParams(init.body);
        return {
          status: 200,
          text: async () => JSON.stringify({
            access_token: 'ya29.web-token',
            refresh_token: '1//refresh-web',
            expires_in: 3600,
            token_type: 'Bearer',
          }),
        };
      };

      let openedUrl = '';
      const auth = new GeminiAuthProvider({
        geminiHome: tmpDir,
        env: {},
        agyCli: noAgyCli,
        fetchImpl: mockFetch as any,
        loginTimeoutMs: 5000,
        openExternal: async (url) => {
          openedUrl = url;
          const parsed = new URL(url);
          const redirectUri = parsed.searchParams.get('redirect_uri')!;
          const state = parsed.searchParams.get('state')!;
          setTimeout(() => {
            http.get(`${redirectUri}?code=auth-code-123&state=${encodeURIComponent(state)}`, res => {
              res.resume();
            });
          }, 20);
          return true;
        },
      });
      auth.initSecrets(secrets);

      const ok = await auth.startLoginFlow();
      expect(ok).to.equal(true);
      expect(openedUrl).to.include('https://accounts.google.com/o/oauth2/v2/auth');
      expect(openedUrl).to.include('code_challenge_method=S256');
      expect(exchangedForm).to.exist;
      expect(exchangedForm!.get('code')).to.equal('auth-code-123');
      expect(exchangedForm!.get('grant_type')).to.equal('authorization_code');
      expect(store.has(GEMINI_OAUTH_SECRET_KEY)).to.equal(true);
      expect(await auth.resolveToken()).to.equal('ya29.web-token');
      expect(auth.getCredentialType()).to.equal('oauth');

      // Sign out removes only the private Gemini OAuth secret
      expect(await auth.signOut()).to.equal(true);
      expect(store.has(GEMINI_OAUTH_SECRET_KEY)).to.equal(false);
    });

    it('rejects OAuth callback when state does not match', async () => {
      const auth = new GeminiAuthProvider({
        geminiHome: tmpDir,
        env: {},
        agyCli: noAgyCli,
        loginTimeoutMs: 5000,
        openExternal: async (url) => {
          const parsed = new URL(url);
          const redirectUri = parsed.searchParams.get('redirect_uri')!;
          setTimeout(() => {
            http.get(`${redirectUri}?code=evil&state=wrong-state`, res => {
              res.resume();
            });
          }, 20);
          return true;
        },
      });
      expect(await auth.startLoginFlow()).to.equal(false);
    });

    it('renders failure HTML in browser when token exchange fails over network', async () => {
      let callbackHtml = '';
      let resolveBody!: () => void;
      const bodyDone = new Promise<void>(r => { resolveBody = r; });
      const auth = new GeminiAuthProvider({
        geminiHome: tmpDir,
        env: {},
        agyCli: noAgyCli,
        loginTimeoutMs: 5000,
        fetchImpl: async () => {
          const err = new Error('connect ETIMEDOUT') as NodeJS.ErrnoException;
          err.code = 'ETIMEDOUT';
          throw err;
        },
        openExternal: async (url) => {
          const parsed = new URL(url);
          const redirectUri = parsed.searchParams.get('redirect_uri')!;
          const state = parsed.searchParams.get('state')!;
          setTimeout(() => {
            http.get(`${redirectUri}?code=ok-code&state=${encodeURIComponent(state)}`, res => {
              const chunks: Buffer[] = [];
              res.on('data', c => chunks.push(Buffer.from(c)));
              res.on('end', () => {
                callbackHtml = Buffer.concat(chunks).toString('utf-8');
                resolveBody();
              });
            });
          }, 20);
          return true;
        },
      });
      expect(await auth.startLoginFlow()).to.equal(false);
      await bodyDone;
      expect(callbackHtml).to.include('Failed');
      expect(callbackHtml).to.include('http.proxy');
    });

    it('resolves HTTPS_PROXY and respects NO_PROXY exclusions', () => {
      expect(resolveProxyUrl('https://oauth2.googleapis.com/token', {
        HTTPS_PROXY: 'http://127.0.0.1:7890',
      })).to.equal('http://127.0.0.1:7890/');
      expect(resolveProxyUrl('https://oauth2.googleapis.com/token', {
        HTTPS_PROXY: 'http://127.0.0.1:7890',
        NO_PROXY: 'googleapis.com',
      })).to.equal(undefined);
    });

    it('refreshes expired OAuth access_token automatically using refresh_token', async () => {
      const store = new Map<string, string>();
      store.set(GEMINI_OAUTH_SECRET_KEY, JSON.stringify({
        access_token: 'ya29.old',
        refresh_token: '1//refresh-keep',
        expiry_date: Date.now() - 10_000,
      }));
      const secrets = {
        get: async (k: string) => store.get(k),
        store: async (k: string, v: string) => { store.set(k, v); },
        delete: async (k: string) => { store.delete(k); },
      } as any;

      const mockFetch = async (_url: string, init: any) => {
        const form = new URLSearchParams(init.body);
        expect(form.get('grant_type')).to.equal('refresh_token');
        expect(form.get('refresh_token')).to.equal('1//refresh-keep');
        return {
          status: 200,
          text: async () => JSON.stringify({
            access_token: 'ya29.refreshed',
            expires_in: 3600,
            token_type: 'Bearer',
          }),
        };
      };

      const auth = new GeminiAuthProvider({
        geminiHome: tmpDir,
        env: {},
        agyCli: noAgyCli,
        fetchImpl: mockFetch as any,
      });
      auth.initSecrets(secrets);

      expect(await auth.resolveToken()).to.equal('ya29.refreshed');
      expect(auth.getCredentialType()).to.equal('oauth');
      expect(auth.getAuthStatus()).to.equal('unknown');
      const persisted = JSON.parse(store.get(GEMINI_OAUTH_SECRET_KEY)!);
      expect(persisted.access_token).to.equal('ya29.refreshed');
      expect(persisted.refresh_token).to.equal('1//refresh-keep');
    });
  });

  describe('GeminiApiProvider & parseGeminiQuotaResponse', () => {
    it('selects the most constrained daily bucket when no weekly bucket exists', () => {
      const now = Date.parse('2026-12-28T12:00:00Z');
      const quota = parseGeminiQuotaResponse({
        buckets: [
          { modelId: 'gemini-2.5-flash', remainingFraction: 0.9, resetTime: '2026-12-29T00:00:00Z' },
          { modelId: 'gemini-2.5-pro', remainingFraction: 0.35, resetTime: '2026-12-28T20:00:00Z' },
        ],
      }, now);
      expect(quota).to.exist;
      expect(quota!.has5hLimit).to.equal(true);
      expect(quota!.has7dLimit).to.equal(false);
      expect(quota!.percentOnly).to.equal(true);
      expect(quota!.windowUsedPct).to.be.closeTo(65, 1e-6);
      expect(quota!.windowResetAt).to.equal(Date.parse('2026-12-28T20:00:00Z'));
      expect(quota!.weeklyLimit).to.equal(0);
    });

    it('maps both 5h and weekly buckets when both are returned', () => {
      const now = Date.parse('2026-12-28T12:00:00Z');
      const quota = parseGeminiQuotaResponse({
        buckets: [
          { modelId: 'gemini-5h', remainingFraction: 0.75, resetTime: '2026-12-28T15:00:00Z' },
          { modelId: 'gemini-weekly', remainingFraction: 0.6, resetTime: '2027-01-03T12:00:00Z' },
        ],
      }, now);
      expect(quota).to.exist;
      expect(quota!.has5hLimit).to.equal(true);
      expect(quota!.has7dLimit).to.equal(true);
      expect(quota!.windowUsedPct).to.be.closeTo(25, 1e-6);
      expect(quota!.weeklyUsedPct).to.be.closeTo(40, 1e-6);
    });

    it('returns null for empty or invalid payloads instead of fabricating zero usage', () => {
      expect(parseGeminiQuotaResponse(null)).to.equal(null);
      expect(parseGeminiQuotaResponse({ buckets: [] })).to.equal(null);
      expect(parseGeminiQuotaResponse({ buckets: [{ modelId: 'gemini-2.5-pro' }] })).to.equal(null);
    });

    it('returns oauthRequired error without network calls for API key credentials', async () => {
      let called = false;
      const api = new GeminiApiProvider((async () => {
        called = true;
        throw new Error('should not call fetch');
      }) as any, {});
      const res = await api.fetchQuota('AIza-test', { credentialType: 'api-key' });
      expect(called).to.equal(false);
      expect(res.ok).to.equal(false);
      expect(res.authFailed).to.not.equal(true);
    });

    it('loads Code Assist project, fetches quota, caches result, and invalidates cleanly', async () => {
      const calls: Array<{ url: string; body: any }> = [];
      const mockFetch = async (url: string, init: any) => {
        calls.push({ url, body: JSON.parse(init.body) });
        if (url.includes('loadCodeAssist')) {
          return {
            status: 200,
            text: async () => JSON.stringify({ cloudaicompanionProject: 'proj-123' }),
          };
        }
        return {
          status: 200,
          text: async () => JSON.stringify({
            buckets: [{ modelId: 'gemini-2.5-pro', remainingFraction: 0.8, resetTime: new Date(Date.now() + 4 * 3600_000).toISOString() }],
          }),
        };
      };

      const api = new GeminiApiProvider(mockFetch as any, {});
      const first = await api.fetchQuota('ya29.token', { credentialType: 'oauth' });
      expect(first.ok).to.equal(true);
      expect(first.data!.windowUsedPct).to.be.closeTo(20, 1e-6);
      expect(calls).to.have.length(2);
      expect(calls[1].body).to.deep.equal({ project: 'proj-123' });

      // Second call hits cache
      const second = await api.fetchQuota('ya29.token', { credentialType: 'oauth' });
      expect(second.ok).to.equal(true);
      expect(calls).to.have.length(2);

      // Invalidate forces re-fetch
      api.invalidateCache();
      const third = await api.fetchQuota('ya29.token', { credentialType: 'oauth' });
      expect(third.ok).to.equal(true);
      expect(calls).to.have.length(4);
    });

    it('classifies 401/403 as authFailed and network throws as networkError', async () => {
      const api401 = new GeminiApiProvider((async () => ({ status: 401, text: async () => '' })) as any, {
        GOOGLE_CLOUD_PROJECT: 'env-proj',
      });
      const r401 = await api401.fetchQuota('ya29.bad', { credentialType: 'oauth' });
      expect(r401.ok).to.equal(false);
      expect(r401.authFailed).to.equal(true);

      const apiNet = new GeminiApiProvider((async () => { throw new Error('ECONNRESET'); }) as any, {
        GOOGLE_CLOUD_PROJECT: 'env-proj',
      });
      const rNet = await apiNet.fetchQuota('ya29.net', { credentialType: 'oauth' });
      expect(rNet.ok).to.equal(false);
      expect(rNet.networkError).to.equal(true);
    });

    it('calls onboardUser when loadCodeAssist omits cloudaicompanionProject', async () => {
      const urls: string[] = [];
      const mockFetch = async (url: string, init: any) => {
        urls.push(url);
        if (url.includes('loadCodeAssist')) {
          return {
            status: 200,
            text: async () => JSON.stringify({
              allowedTiers: [{ id: 'free-tier', isDefault: true }],
            }),
          };
        }
        if (url.includes('onboardUser')) {
          expect(JSON.parse(init.body).tierId).to.equal('free-tier');
          return {
            status: 200,
            text: async () => JSON.stringify({
              response: { cloudaicompanionProject: { id: 'onboarded-proj' } },
            }),
          };
        }
        expect(JSON.parse(init.body)).to.deep.equal({ project: 'onboarded-proj' });
        return {
          status: 200,
          text: async () => JSON.stringify({
            buckets: [{ modelId: 'gemini-2.5-pro', remainingFraction: 0.5, resetTime: new Date(Date.now() + 4 * 3600_000).toISOString() }],
          }),
        };
      };

      const api = new GeminiApiProvider(mockFetch, {});
      const res = await api.fetchQuota('ya29.new-user', { credentialType: 'oauth' });
      expect(res.ok).to.equal(true);
      expect(res.data!.windowUsedPct).to.be.closeTo(50, 1e-6);
      expect(urls.some(u => u.includes('onboardUser'))).to.equal(true);
    });

    it('retries with loadCodeAssist project when GOOGLE_CLOUD_PROJECT env returns 403', async () => {
      const seenProjects: Array<string | undefined> = [];
      const mockFetch = async (url: string, init: any) => {
        const body = JSON.parse(init.body);
        if (url.includes('loadCodeAssist')) {
          return {
            status: 200,
            text: async () => JSON.stringify({ cloudaicompanionProject: 'managed-proj' }),
          };
        }
        seenProjects.push(body.project);
        if (body.project === 'bad-env-proj') {
          return {
            status: 403,
            text: async () => JSON.stringify({ error: { status: 'PERMISSION_DENIED' } }),
          };
        }
        return {
          status: 200,
          text: async () => JSON.stringify({
            buckets: [{ modelId: 'gemini-2.5-pro', remainingFraction: 0.9, resetTime: new Date(Date.now() + 4 * 3600_000).toISOString() }],
          }),
        };
      };

      const api = new GeminiApiProvider(mockFetch, { GOOGLE_CLOUD_PROJECT: 'bad-env-proj' });
      const res = await api.fetchQuota('ya29.env-fallback', { credentialType: 'oauth' });
      expect(res.ok).to.equal(true);
      expect(res.data!.windowUsedPct).to.be.closeTo(10, 1e-6);
      expect(seenProjects).to.deep.equal(['bad-env-proj', 'managed-proj']);
    });

    it('classifies HTTP 403 as non-auth permission error with safe reason token', async () => {
      expect(extractGoogleErrorReason(JSON.stringify({
        error: { status: 'PERMISSION_DENIED', details: [{ reason: 'VALIDATION_REQUIRED' }] },
      }))).to.equal('VALIDATION_REQUIRED');

      const mockFetch = async (url: string) => {
        if (url.includes('loadCodeAssist')) {
          return { status: 200, text: async () => JSON.stringify({ cloudaicompanionProject: 'proj-1' }) };
        }
        return {
          status: 403,
          text: async () => JSON.stringify({
            error: { status: 'PERMISSION_DENIED', details: [{ reason: 'SERVICE_DISABLED' }] },
          }),
        };
      };

      const api = new GeminiApiProvider(mockFetch, {});
      const res = await api.fetchQuota('ya29.forbidden', { credentialType: 'oauth' });
      expect(res.ok).to.equal(false);
      expect(res.authFailed).to.equal(false);
      expect(res.error).to.include('SERVICE_DISABLED');
    });
  });

  describe('Antigravity CLI (agy usage --json)', () => {
    it('parses Gemini and 3p (Claude/GPT) 5h and weekly buckets while filtering epoch reset placeholders', () => {
      const now = Date.parse('2026-12-28T12:00:00Z');
      const stdout = JSON.stringify({
        command: {
          name: 'usage',
          data: {
            groups: [
              {
                id: 'gemini',
                buckets: [
                  { id: 'gemini-5h', remaining_fraction: 0.72, reset_time: '2026-12-28T16:30:00Z' },
                  { id: 'gemini-weekly', remaining_fraction: 1.0, reset_time: '1970-01-01T00:00:00Z' },
                ],
              },
              {
                id: 'third_party',
                buckets: [
                  { id: '3p-5h', remaining_fraction: 0.1, reset_time: '2026-12-28T14:00:00Z' },
                  { id: '3p-weekly', remaining_fraction: 0.2, reset_time: '2027-01-02T00:00:00Z' },
                ],
              },
            ],
          },
        },
      });

      const quota = parseAgyUsageOutput(`notice: loading...\n${stdout}\n`, now);
      expect(quota).to.exist;
      expect(quota!.has5hLimit).to.equal(true);
      expect(quota!.has7dLimit).to.equal(true);
      expect(quota!.percentOnly).to.equal(true);
      expect(quota!.windowUsedPct).to.be.closeTo(28, 1e-6);
      expect(quota!.windowResetAt).to.equal(Date.parse('2026-12-28T16:30:00Z'));
      expect(quota!.weeklyUsedPct).to.be.closeTo(0, 1e-6);
      expect(quota!.weeklyResetAt).to.equal(0);
      expect(quota!.thirdParty5hUsedPct).to.be.closeTo(90, 1e-6);
      expect(quota!.thirdParty5hResetAt).to.equal(Date.parse('2026-12-28T14:00:00Z'));
      expect(quota!.thirdPartyWeeklyUsedPct).to.be.closeTo(80, 1e-6);
      expect(quota!.thirdPartyWeeklyResetAt).to.equal(Date.parse('2027-01-02T00:00:00Z'));

      // Recognizes slash/dot/colon separators in third-party model identifiers
      const dotted = parseAgyUsageOutput(JSON.stringify({
        buckets: [
          { id: 'models/gemini-4-neon', remaining_fraction: 0.9, reset_time: '2026-12-28T16:00:00Z' },
          { id: 'models/claude-sonnet-4', remaining_fraction: 0.5, reset_time: '2026-12-28T15:00:00Z' },
        ],
      }), now);
      expect(dotted!.windowUsedPct).to.be.closeTo(10, 1e-6);
      expect(dotted!.thirdParty5hUsedPct).to.be.closeTo(50, 1e-6);

      // Third-party-only payload must not masquerade as primary Gemini quota
      const tpOnly = parseAgyUsageOutput(JSON.stringify({
        buckets: [
          { id: '3p-5h', remaining_fraction: 0.4, reset_time: '2026-12-28T16:00:00Z' },
          { id: '3p-weekly', remaining_fraction: 0.7, reset_time: '2027-01-03T12:00:00Z' },
        ],
      }), now);
      expect(tpOnly!.has5hLimit).to.equal(false);
      expect(tpOnly!.has7dLimit).to.equal(false);
      expect(tpOnly!.thirdParty5hUsedPct).to.be.closeTo(60, 1e-6);
      expect(tpOnly!.thirdPartyWeeklyUsedPct).to.be.closeTo(30, 1e-6);
    });

    it('prefers agy CLI in GeminiAuthProvider and fetches/caches quota via GeminiApiProvider', async () => {
      let fetchCalls = 0;
      let requireAuth = false;
      let stdoutAuthError = false;
      const shortReset = new Date(Date.now() + 4 * 3600_000).toISOString();
      const weeklyReset = new Date(Date.now() + 5 * 24 * 3600_000).toISOString();
      const mockAgy: IAgyCliRunner = {
        resolveExecutable: async () => 'C:\\Users\\test\\AppData\\Local\\agy\\bin\\agy.exe',
        fetchUsage: async () => {
          fetchCalls++;
          if (requireAuth) return { ok: false, authRequired: true };
          if (stdoutAuthError) return { ok: true, stdout: 'Not logged in. Run agy login' };
          return {
            ok: true,
            stdout: JSON.stringify({
              command: {
                data: {
                  groups: [{
                    id: 'gemini',
                    buckets: [
                      { id: 'gemini-5h', remaining_fraction: 0.65, reset_time: shortReset },
                      { id: 'gemini-weekly', remaining_fraction: 0.85, reset_time: weeklyReset },
                    ],
                  }],
                },
              },
            }),
          };
        },
        invalidate: () => {},
      };

      const auth = new GeminiAuthProvider({ env: {}, agyCli: mockAgy });
      const token = await auth.resolveToken();
      expect(token).to.equal(AGY_CLI_TOKEN);

      const api = new GeminiApiProvider(undefined, {}, mockAgy, ok => auth.setAgyAuthenticated(ok));
      const first = await api.fetchQuota(token!);
      expect(first.ok).to.equal(true);
      expect(first.data!.windowUsedPct).to.be.closeTo(35, 1e-6);
      expect(first.data!.weeklyUsedPct).to.be.closeTo(15, 1e-6);
      expect(fetchCalls).to.equal(1);

      // Cached within TTL
      const second = await api.fetchQuota(token!);
      expect(second.ok).to.equal(true);
      expect(fetchCalls).to.equal(1);

      // Stdout unauthenticated text with exit code 0 triggers authFailed
      stdoutAuthError = true;
      api.invalidateCache();
      const stdoutErrRes = await api.fetchQuota(token!);
      expect(stdoutErrRes.ok).to.equal(false);
      expect(stdoutErrRes.authFailed).to.equal(true);
      stdoutAuthError = false;

      // Auth required after invalidation
      requireAuth = true;
      api.invalidateCache();
      const third = await api.fetchQuota(token!);
      expect(third.ok).to.equal(false);
      expect(third.authFailed).to.equal(true);
      expect(fetchCalls).to.equal(3);
    });
  });

  describe('GeminiLocalParser', () => {
    let tmpDir: string;

    beforeEach(async () => {
      tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-status-hub-gemini-sessions-'));
    });

    afterEach(async () => {
      await fs.rm(tmpDir, { recursive: true, force: true });
    });

    it('normalizes model names and parses token breakdowns without double-counting cache', () => {
      expect(normalizeGeminiModel('models/Gemini-2.5-Pro')).to.equal('gemini-2.5-pro');
      const now = Date.now();
      const entry = parseGeminiMessageRecord({
        id: 'm1',
        type: 'gemini',
        model: 'models/gemini-2.5-pro',
        timestamp: now,
        tokens: { input: 1000, cached: 400, output: 200, thoughts: 50, tool: 10 },
      }, 'fallback', now);
      expect(entry).to.exist;
      expect(entry!.inputOther).to.equal(600);
      expect(entry!.inputCacheRead).to.equal(400);
      expect(entry!.output).to.equal(260);
      expect(entry!.model).to.equal('gemini-2.5-pro');
      expect(entry!.messageId).to.equal('m1');
    });

    it('scans both jsonl and legacy json sessions, supports incremental append, and enforces retention', async () => {
      const chatsDir = path.join(tmpDir, 'proj-hash-1', 'chats');
      await fs.mkdir(chatsDir, { recursive: true });
      const now = Date.now();
      const oldTs = now - 400 * 24 * 3600 * 1000;

      const jsonlFile = path.join(chatsDir, 'session-2026-12-28.jsonl');
      await fs.writeFile(jsonlFile, [
        JSON.stringify({ type: 'session_metadata', sessionId: 's1', timestamp: now }),
        JSON.stringify({ type: 'user', id: 'u1', content: 'hi', timestamp: now }),
        JSON.stringify({
          type: 'gemini', id: 'g1', model: 'gemini-2.5-pro', timestamp: now,
          tokens: { input: 500, cached: 100, output: 80, thoughts: 20 },
        }),
        JSON.stringify({
          type: 'gemini', id: 'g-old', model: 'gemini-2.5-pro', timestamp: oldTs,
          tokens: { input: 500, cached: 0, output: 50 },
        }),
        '{corrupt-json',
      ].join('\n') + '\n', 'utf-8');

      const jsonFile = path.join(chatsDir, 'session-legacy.json');
      await fs.writeFile(jsonFile, JSON.stringify({
        sessionId: 'legacy-1',
        messages: [
          { type: 'user', content: 'hello' },
          {
            id: 'g2', type: 'gemini', model: 'gemini-2.5-flash', timestamp: new Date(now).toISOString(),
            usageMetadata: { promptTokenCount: 300, cachedContentTokenCount: 50, candidatesTokenCount: 40 },
          },
          // Duplicate message id should be deduplicated
          {
            id: 'g1', type: 'gemini', model: 'gemini-2.5-pro', timestamp: now,
            tokens: { input: 500, cached: 100, output: 80, thoughts: 20 },
          },
        ],
      }), 'utf-8');

      const parser = new GeminiLocalParser(tmpDir);
      try {
        const first = await parser.scanSessions({ dataRetentionDays: 365 });
        expect(first).to.have.length(2);
        const byId = new Map(first.map(e => [e.messageId, e]));
        expect(byId.get('g1')!.inputOther).to.equal(400);
        expect(byId.get('g1')!.output).to.equal(100);
        expect(byId.get('g2')!.inputOther).to.equal(250);
        expect(byId.get('g2')!.inputCacheRead).to.equal(50);
        expect(byId.get('g2')!.output).to.equal(40);

        // Append a new turn to the jsonl file and re-scan
        await fs.appendFile(jsonlFile, JSON.stringify({
          type: 'gemini', id: 'g3', model: 'gemini-3.1-pro-preview', timestamp: now + 1000,
          tokens: { input: 200, cached: 0, output: 60 },
        }) + '\n', 'utf-8');

        const second = await parser.scanSessions({ dataRetentionDays: 365 });
        expect(second).to.have.length(3);
        expect(second.some(e => e.messageId === 'g3' && e.model === 'gemini-3.1-pro-preview')).to.equal(true);
      } finally {
        parser.dispose();
      }
    });

    it('scans Antigravity app, CLI, and IDE transcript.jsonl logs without subtracting cache_read_tokens', async () => {
      const roots = defaultGeminiSessionRoots(tmpDir);
      expect(roots.some(r => r.endsWith(path.join('antigravity', 'brain')))).to.equal(true);
      expect(roots.some(r => r.endsWith(path.join('antigravity-cli', 'brain')))).to.equal(true);
      expect(roots.some(r => r.endsWith(path.join('antigravity-ide', 'brain')))).to.equal(true);

      const nowIso = new Date().toISOString();
      const appLog = path.join(tmpDir, 'antigravity', 'brain', 'conv-1', '.system_generated', 'logs', 'transcript.jsonl');
      const cliLog = path.join(tmpDir, 'antigravity-cli', 'brain', 'conv-2', '.system_generated', 'logs', 'transcript.jsonl');
      const ideLog = path.join(tmpDir, 'antigravity-ide', 'brain', 'conv-1', '.system_generated', 'logs', 'transcript.jsonl');

      for (const fp of [appLog, cliLog, ideLog]) {
        await fs.mkdir(path.dirname(fp), { recursive: true });
      }

      // Direct unit check for parseAntigravityTranscriptRecord
      const parsed = parseAntigravityTranscriptRecord({
        step_index: 7,
        type: 'PLANNER_RESPONSE',
        created_at: nowIso,
        model: 'gemini-4-neon-medium',
        input_tokens: 21401,
        cache_read_tokens: 20076,
        output_tokens: 358,
      }, 'conv-1', 'fallback', Date.now());
      expect(parsed).to.exist;
      expect(parsed!.inputOther).to.equal(21401);
      expect(parsed!.inputCacheRead).to.equal(20076);
      expect(parsed!.output).to.equal(358);
      expect(parsed!.messageId).to.equal('agy:conv-1#7');

      await fs.writeFile(appLog, [
        JSON.stringify({ step_index: 0, type: 'USER_INPUT', created_at: nowIso, content: 'hi' }),
        JSON.stringify({
          step_index: 1, type: 'PLANNER_RESPONSE', created_at: nowIso,
          model: 'gemini-4-neon-medium', input_tokens: 1000, cache_read_tokens: 500, output_tokens: 200,
        }),
      ].join('\n') + '\n', 'utf-8');

      await fs.writeFile(cliLog, [
        JSON.stringify({
          step_index: 1, type: 'PLANNER_RESPONSE', created_at: nowIso,
          model: 'claude-sonnet-4', input_tokens: 800, cache_read_tokens: 300, output_tokens: 150,
        }),
      ].join('\n') + '\n', 'utf-8');

      // Same conversation/step in IDE dir should be deduplicated
      await fs.writeFile(ideLog, [
        JSON.stringify({
          step_index: 1, type: 'PLANNER_RESPONSE', created_at: nowIso,
          model: 'gemini-4-neon-medium', input_tokens: 1000, cache_read_tokens: 500, output_tokens: 200,
        }),
      ].join('\n') + '\n', 'utf-8');

      const parser = new GeminiLocalParser(roots);
      try {
        const entries = await parser.scanSessions({ dataRetentionDays: 365 });
        expect(entries).to.have.length(2);
        const byId = new Map(entries.map(e => [e.messageId, e]));
        expect(byId.get('agy:conv-1#1')!.inputOther).to.equal(1000);
        expect(byId.get('agy:conv-1#1')!.inputCacheRead).to.equal(500);
        expect(byId.get('agy:conv-2#1')!.model).to.equal('claude-sonnet-4');
        expect(byId.get('agy:conv-2#1')!.output).to.equal(150);

        // Append new step and re-scan
        await fs.appendFile(appLog, JSON.stringify({
          step_index: 2, type: 'PLANNER_RESPONSE', created_at: nowIso,
          model: 'gemini-helium-medium', input_tokens: 400, cache_read_tokens: 1000, output_tokens: 80,
        }) + '\n', 'utf-8');

        const updated = await parser.scanSessions({ dataRetentionDays: 365 });
        expect(updated).to.have.length(3);
        expect(updated.some(e => e.messageId === 'agy:conv-1#2' && e.model === 'gemini-helium-medium')).to.equal(true);
      } finally {
        parser.dispose();
      }
    });

    it('advances Gemini weekly local-cost start on early reset and preserves it within the same week', () => {
      const { codexWeeklyStart } = require('../src/calc');
      const now = Date.now();
      const weekEnd = now + 3 * 86400_000;
      const quota = (pct: number) => ({
        has5hLimit: true, has7dLimit: true,
        windowLimit: 100, windowUsed: 5, windowRemaining: 95, windowUsedPct: 5, windowResetAt: now + 3600_000,
        weeklyLimit: 100, weeklyUsed: pct, weeklyUsedPct: pct, weeklyResetAt: weekEnd, parallelLimit: 0,
      });
      const prevState: any = {
        activeProvider: 'gemini',
        dataSource: 'api',
        lastSuccessfulFetchAt: now - 60_000,
        quota: quota(60),
        windowAnchors: { providerId: 'gemini', window5hStartMs: now - 3600_000, window5hResetAtMs: now + 3600_000, window7dStartMs: weekEnd - 7 * 86400_000, window7dResetAtMs: weekEnd, updatedAt: now - 60_000, source: 'api' },
      };
      // Early reset: 60% -> 0% within the same week
      const resetStart = codexWeeklyStart(prevState, quota(0), null, now, true);
      expect(resetStart).to.equal(now);

      // Subsequent poll in the same week keeps the advanced start
      const laterState: any = {
        ...prevState,
        lastSuccessfulFetchAt: now,
        quota: quota(0),
        windowAnchors: { ...prevState.windowAnchors, window7dStartMs: resetStart },
      };
      expect(codexWeeklyStart(laterState, quota(5), null, now + 120_000, true)).to.equal(resetStart);

      // Small downward adjustment (60% -> 59%) does NOT trigger reset
      expect(codexWeeklyStart(prevState, quota(59), null, now, true)).to.equal(Math.round(weekEnd - 7 * 86400_000));
    });

    it('estimates total window budget when usage >= 2% and rounds to nearest integer', () => {
      const { estimateWindowBudget, formatWindowCostWithBudget } = require('../src/calc');
      expect(estimateWindowBudget(13.9, 10.69, '$')).to.equal('$130');
      expect(estimateWindowBudget(1.0, 1.99, '$')).to.equal(null);
      expect(estimateWindowBudget(0, 20, '$')).to.equal(null);
      expect(estimateWindowBudget(12.3, 10, '¥')).to.equal('¥123');
      expect(formatWindowCostWithBudget(13.9, 10.69, '$', true)).to.equal('($13.90/$130)');
      expect(formatWindowCostWithBudget(1.5, 1.5, '$', true)).to.equal('$1.50');
      expect(formatWindowCostWithBudget(13.9, 10.69, '$', false)).to.equal('$13.90');
    });

    it('includes estimated total budget in non-compact cost curve titles when official pct >= 2%', () => {
      const { formatCostCurveTitle, estimateWindowBudget } = require('../src/calc');
      const pts = [{ cumulativeRmb: 13.9 }];
      expect(formatCostCurveTitle('5H', pts, '$', false, 10.69)).to.equal('5H ($13.90/$130)');
      expect(formatCostCurveTitle('7D', pts, '¥', false, 10)).to.equal('7D (¥13.90/¥139)');
      expect(formatCostCurveTitle('5H', pts, '$', false, 1.5)).to.equal('5H ($13.90)');
      expect(formatCostCurveTitle('5H', pts, '$', false)).to.equal('5H ($13.90)');
      expect(formatCostCurveTitle('', pts, '¥', true, 10)).to.equal('¥13.90');
      expect(formatCostCurveTitle('5H', pts, '$', true, 10)).to.equal('5H $13.90');
      expect(formatCostCurveTitle('5H', [{ cumulativeRmb: 13.9 }, { cumulativeRmb: null }], '$', false, 10.69)).to.equal('5H ($13.90/$130)');
      expect(formatCostCurveTitle('5H', [], '$', false, 10)).to.equal('5H');
      expect(formatCostCurveTitle('5H', [{ cumulativeRmb: 0 }], '$', false, 10)).to.equal('5H ($0.00)');
      expect(formatCostCurveTitle('5H', [{ cumulativeRmb: 2 }], '$', false, 2)).to.equal('5H ($2.00/$100)');
      expect(formatCostCurveTitle('5H', [{ cumulativeRmb: 2 }], '$', false, Number.NaN)).to.equal('5H ($2.00)');
      expect(formatCostCurveTitle('5H', [{ cumulativeRmb: 0.004 }], '$', false, 2)).to.equal('5H ($0.00)');
      expect(estimateWindowBudget(2, 2, '$')).to.equal('$100');
      expect(estimateWindowBudget(-5, 10, '$')).to.equal(null);
      expect(estimateWindowBudget(5, Number.POSITIVE_INFINITY, '$')).to.equal(null);
      expect(estimateWindowBudget(0.004, 2, '$')).to.equal(null);
    });

    it('detects expired quota reset timestamps to invalidate stale provider caches', () => {
      const { hasExpiredQuotaReset } = require('../src/calc');
      const now = 1_700_000_000_000;
      expect(hasExpiredQuotaReset(null, now)).to.equal(false);
      expect(hasExpiredQuotaReset({ windowResetAt: now + 1000, weeklyResetAt: now + 2000 }, now)).to.equal(false);
      expect(hasExpiredQuotaReset({ windowResetAt: 0, weeklyResetAt: now + 2000 }, now)).to.equal(false);
      expect(hasExpiredQuotaReset({ windowResetAt: now, weeklyResetAt: now + 2000 }, now)).to.equal(true);
      expect(hasExpiredQuotaReset({ windowResetAt: now + 1000, thirdParty5hResetAt: now - 1 }, now)).to.equal(true);
      expect(hasExpiredQuotaReset({ windowResetAt: now + 1000, thirdPartyWeeklyResetAt: now - 1 }, now)).to.equal(true);
    });
  });
});
