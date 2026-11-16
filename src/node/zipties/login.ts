import { createServer } from 'node:http';
import { authUrl, type ZtEndpoint } from '../../core/zipties/discovery.js';
import { authorizeUrl, newPkce, parseCallback, randomState } from '../../core/zipties/login.js';
import { httpFetch } from '../../http.js';
import { rewriteOrigin, startBrowserProxy } from './browserProxy.js';

export interface LoginOptions {
  endpoint: ZtEndpoint;
  name: string;
  agent?: string;
  /** What the person is offered on the consent page: every agent (the default) or a choice of some. */
  scope?: 'all' | 'agents';
  insecure?: boolean;
  caCertPath?: string;
  timeoutMs?: number;
  /** Opens the consent page; the host decides (VS Code's browser, or the relay's tab). */
  open: (url: string) => void | Promise<void>;
  /** Where the person's browser reaches a loopback URL of this host: VS Code forwards a port when it runs remotely. */
  externalize?: (url: string) => Promise<string>;
  /** The person gave up (Settings → Cancel): stop waiting for the browser. */
  signal?: AbortSignal;
  /** Serve the consent page through a loopback proxy, for a browser that cannot open the server at all. */
  browserProxy?: boolean;
  /** The code the consent page shows when the browser would not hand it to the listener. */
  pasted?: Promise<string>;
}

// The consent pages accept 127.0.0.1 or [::1] only; a forwarded port answers on 127.0.0.1 too.
function asLoopback(url: string): string {
  const u = new URL(url);
  if (u.hostname === 'localhost') u.hostname = '127.0.0.1';
  return u.toString();
}

export interface LoginResult {
  token: string;
  tokenId?: string;
  agent?: string;
}

interface Redeemed {
  token?: string;
  token_id?: string;
  agent?: string;
  error?: string;
}

export async function loginWithBrowser(opts: LoginOptions): Promise<LoginResult> {
  const timeoutMs = opts.timeoutMs ?? 5 * 60_000;
  const state = randomState();
  const pkce = newPkce();
  const listener = createServer();
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const address = listener.address();
  if (!address || typeof address === 'string') throw new Error('could not bind a loopback port');
  const here = `http://127.0.0.1:${address.port}/cb`;
  const redirectUri = opts.externalize ? asLoopback(await opts.externalize(here)) : here;
  // The person's browser opens the server as it always does (their session, their certificate exception); the
  // proxy serves the whole app over loopback and cannot carry its sockets, so it is only for a browser that cannot.
  const proxy = !opts.browserProxy ? undefined : await startBrowserProxy(opts.endpoint.server, {
    insecure: opts.insecure,
    caCertPath: opts.caCertPath,
  }).catch((err: unknown) => {
    listener.close();
    throw err;
  });
  const consent = authorizeUrl(opts.endpoint, { redirectUri, state, name: opts.name, agent: opts.agent, scope: opts.scope, pkce });
  if (proxy && opts.externalize) proxy.useOrigin(new URL(await opts.externalize(proxy.bindOrigin)).origin);
  // opened by its address here: the host's opener forwards it to the same address `useOrigin` was given
  const url = proxy ? rewriteOrigin(consent, proxy.remoteOrigin, proxy.bindOrigin) : consent;
  try {
    const code = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('the browser did not answer in time')), timeoutMs);
      const cancelled = (): void => done(new Error('sign-in cancelled'));
      const done = (err: Error | null, value?: string) => {
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', cancelled);
        if (err) reject(err);
        else resolve(value as string);
      };
      if (opts.signal?.aborted) { cancelled(); return; }
      opts.signal?.addEventListener('abort', cancelled);
      listener.on('request', (req, res) => {
        const target = req.url || '/';
        if (!target.startsWith('/cb')) {
          res.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found');
          return;
        }
        const result = parseCallback(target, state);
        const ok = !result.error && !!result.code;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(
          `<!doctype html><title>patapsco-remote</title><p>${ok ? 'Connected. You can close this tab.' : (result.error || 'sign-in failed')}</p>`,
        );
        if (result.error) done(new Error(result.error));
        else done(null, result.code);
      });
      opts.pasted?.then((pasted) => { if (pasted.trim()) done(null, pasted.trim()); });
      Promise.resolve(opts.open(url)).catch((err: unknown) =>
        done(err instanceof Error ? err : new Error(String(err))),
      );
    });
    const resp = await httpFetch(authUrl(opts.endpoint, opts.endpoint.auth.redeem), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ code, code_verifier: pkce.verifier }),
      insecure: opts.insecure,
      caCertPath: opts.caCertPath,
    });
    const body = (await resp.json().catch(() => ({}))) as Redeemed;
    if (!resp.ok || !body.token) {
      throw new Error(body.error || `the server refused the sign-in code (${resp.status})`);
    }
    return { token: body.token, tokenId: body.token_id, agent: body.agent };
  } finally {
    listener.close();
    await proxy?.close();
  }
}
