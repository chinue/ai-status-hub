// DESIGN: v2-provider-abstraction.md#gemini-api
// AGENTS: err->try-catch | network-fallback | no-disk-IO
// Zero-dependency HTTPS helper for Gemini OAuth/API with HTTP proxy (CONNECT) support.

import * as http from 'http';
import * as https from 'https';
import * as vscode from 'vscode';

export interface SimpleHttpResponse {
  status: number;
  text(): Promise<string>;
}

export type SimpleFetcher = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<SimpleHttpResponse>;

const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const PROXY_CONNECT_TIMEOUT_MS = 15_000;

function isBypassedByNoProxy(hostname: string, env: NodeJS.ProcessEnv): boolean {
  const raw = env.NO_PROXY || env.no_proxy || '';
  if (!raw.trim()) return false;
  const host = hostname.toLowerCase();
  for (const part of raw.split(',')) {
    let rule = part.trim().toLowerCase();
    if (!rule) continue;
    if (rule === '*') return true;
    // Strip optional :port suffix (e.g. 127.0.0.1:8080 or [::1]:8080) without corrupting bare IPv6.
    if (rule.startsWith('[')) {
      const endBracket = rule.indexOf(']');
      if (endBracket > 0) rule = rule.slice(1, endBracket);
    } else {
      const firstColon = rule.indexOf(':');
      const lastColon = rule.lastIndexOf(':');
      if (firstColon > 0 && firstColon === lastColon && /^\d+$/.test(rule.slice(lastColon + 1))) {
        rule = rule.slice(0, lastColon);
      }
    }
    const suffix = rule.startsWith('.') ? rule : `.${rule}`;
    if (host === rule || host.endsWith(suffix)) return true;
  }
  return false;
}

/** Resolve HTTP/HTTPS proxy URL from VS Code `http.proxy` setting or environment variables. */
export function resolveProxyUrl(targetUrl: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  let hostname = '';
  try {
    hostname = new URL(targetUrl).hostname;
  } catch {
    return undefined;
  }
  if (isBypassedByNoProxy(hostname, env)) return undefined;

  let vscodeProxy = '';
  try {
    vscodeProxy = vscode.workspace.getConfiguration('http').get<string>('proxy', '')?.trim() ?? '';
  } catch {
    vscodeProxy = '';
  }

  const candidate = vscodeProxy
    || env.HTTPS_PROXY?.trim()
    || env.https_proxy?.trim()
    || env.HTTP_PROXY?.trim()
    || env.http_proxy?.trim()
    || '';

  if (!candidate) return undefined;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function requestViaHttps(
  url: URL,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
  socket?: import('net').Socket,
): Promise<SimpleHttpResponse> {
  return new Promise((resolve, reject) => {
    if (init.signal?.aborted) {
      socket?.destroy();
      reject(new Error('Request aborted'));
      return;
    }
    const bodyBuf = Buffer.from(init.body, 'utf-8');
    const headers: Record<string, string> = {
      ...init.headers,
      'Content-Length': String(bodyBuf.byteLength),
    };

    const req = https.request({
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port ? Number(url.port) : 443,
      path: `${url.pathname}${url.search}`,
      method: init.method,
      headers,
      rejectUnauthorized: true,
      ...(socket ? { socket, servername: url.hostname, agent: false } : {}),
    }, (res) => {
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      res.on('data', (chunk) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.byteLength;
        if (totalBytes > MAX_RESPONSE_BYTES) {
          req.destroy(new Error('Response exceeded size limit'));
          return;
        }
        chunks.push(buf);
      });
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf-8');
        resolve({
          status: res.statusCode ?? 0,
          text: async () => text,
        });
      });
      res.on('error', reject);
    });

    const onAbort = () => {
      req.destroy(new Error('Request aborted'));
    };
    init.signal?.addEventListener('abort', onAbort, { once: true });

    req.on('error', reject);
    req.on('close', () => {
      init.signal?.removeEventListener('abort', onAbort);
    });
    req.write(bodyBuf);
    req.end();
  });
}

function connectThroughProxy(
  proxyUrl: URL,
  targetHost: string,
  targetPort: number,
  signal?: AbortSignal,
): Promise<import('net').Socket> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Proxy CONNECT aborted'));
      return;
    }
    const headers: Record<string, string> = {
      Host: `${targetHost}:${targetPort}`,
    };
    if (proxyUrl.username || proxyUrl.password) {
      const creds = `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`;
      headers['Proxy-Authorization'] = `Basic ${Buffer.from(creds, 'utf-8').toString('base64')}`;
    }

    const transport = proxyUrl.protocol === 'https:' ? https : http;
    const req = transport.request({
      hostname: proxyUrl.hostname,
      port: proxyUrl.port ? Number(proxyUrl.port) : (proxyUrl.protocol === 'https:' ? 443 : 80),
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers,
      ...(proxyUrl.protocol === 'https:' ? { rejectUnauthorized: true } : {}),
    });

    req.setTimeout(PROXY_CONNECT_TIMEOUT_MS, () => {
      req.destroy(new Error('Proxy CONNECT timeout'));
    });

    const onAbort = () => {
      req.destroy(new Error('Proxy CONNECT aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    req.on('connect', (res, socket) => {
      signal?.removeEventListener('abort', onAbort);
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`Proxy CONNECT failed with HTTP ${res.statusCode ?? 0}`));
        return;
      }
      resolve(socket);
    });
    req.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    req.end();
  });
}

/** Proxy-aware HTTPS POST helper for Google OAuth and Code Assist endpoints. */
export function createGeminiFetcher(env: NodeJS.ProcessEnv = process.env): SimpleFetcher {
  return async (urlStr, init) => {
    const targetUrl = new URL(urlStr);
    const proxyStr = resolveProxyUrl(urlStr, env);
    if (proxyStr && targetUrl.protocol === 'https:') {
      const proxyUrl = new URL(proxyStr);
      const targetPort = targetUrl.port ? Number(targetUrl.port) : 443;
      const socket = await connectThroughProxy(proxyUrl, targetUrl.hostname, targetPort, init.signal);
      return requestViaHttps(targetUrl, init, socket);
    }
    return requestViaHttps(targetUrl, init);
  };
}
