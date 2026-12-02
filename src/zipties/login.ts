import type { Credential } from '../credentials.js';
import { apiUrl, type ZtEndpoint } from '../core/zipties/discovery.js';
import { httpFetch } from '../http.js';
import { loginWithBrowser } from '../node/zipties/login.js';
import { discoverZipTies } from './discovery.js';

export function normalizeServerUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

export interface SignInOptions {
  /** Name the grant shows on the server's token list. */
  name?: string;
  agent?: string;
  scope?: 'all' | 'agents';
  insecure?: boolean;
  caCertPath?: string;
  open: (url: string) => void | Promise<void>;
  externalize?: (url: string) => Promise<string>;
  signal?: AbortSignal;
  browserProxy?: boolean;
  pasted?: Promise<string>;
}

/** One sign-in for any host: discover what it is, take the browser grant, and keep the token it redeems. */
export async function signIn(serverUrl: string, opts: SignInOptions): Promise<Credential> {
  const server = normalizeServerUrl(serverUrl);
  if (!server) throw new Error('enter a server URL');
  const found = await discoverZipTies(server, { insecure: opts.insecure, caCertPath: opts.caCertPath });
  if (!found.endpoint) throw new Error(`no zip-ties at ${server}: ${found.reason || 'discovery failed'}`);
  const result = await loginWithBrowser({
    endpoint: found.endpoint,
    name: opts.name || 'patapsco-remote',
    agent: opts.agent,
    scope: opts.scope,
    insecure: opts.insecure,
    caCertPath: opts.caCertPath,
    open: opts.open,
    externalize: opts.externalize,
    signal: opts.signal,
    browserProxy: opts.browserProxy,
    pasted: opts.pasted,
  });
  const parsed = new URL(server);
  const draft: Credential = {
    id: '',
    token: result.token,
    server: parsed.host,
    scheme: parsed.protocol === 'http:' ? 'http' : 'https',
    insecure: opts.insecure || undefined,
    caCertPath: opts.caCertPath || undefined,
    agent: result.agent || opts.agent,
  };
  const me = await whoami(found.endpoint, draft);
  return { ...draft, id: me.id };
}

/** Asked here, not through the host: the token is not one the host holds until it is saved. */
async function whoami(endpoint: ZtEndpoint, cred: Credential): Promise<{ id: string }> {
  const headers: Record<string, string> = { Authorization: `Bearer ${cred.token}`, Accept: 'application/json' };
  if (endpoint.via === 'platform') headers['X-PatapscoAI-Token'] = cred.token;
  const resp = await httpFetch(apiUrl(endpoint, '/whoami'), { headers, insecure: cred.insecure, caCertPath: cred.caCertPath });
  if (!resp.ok) throw new Error(`GET /whoami → ${resp.status}`);
  return await resp.json() as { id: string };
}
