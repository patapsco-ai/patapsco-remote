import { createHash, randomBytes } from 'node:crypto';
import { authUrl, type ZtEndpoint } from './discovery.js';

export interface Pkce {
  verifier: string;
  challenge: string;
}

export function newPkce(): Pkce {
  const verifier = randomBytes(32).toString('hex');
  return { verifier, challenge: challengeFor(verifier) };
}

export function challengeFor(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

export function randomState(): string {
  return randomBytes(16).toString('hex');
}

function query(url: string, params: Record<string, string | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  return `${url}${url.includes('?') ? '&' : '?'}${q}`;
}

/** The consent page an editor opens; the pick in `agent` narrows what the page offers. */
export function authorizeUrl(
  endpoint: ZtEndpoint,
  req: { redirectUri: string; state: string; name: string; agent?: string; scope?: 'all' | 'agents'; pkce: Pkce },
): string {
  return query(authUrl(endpoint, endpoint.auth.consent), {
    redirect_uri: req.redirectUri,
    state: req.state,
    name: req.name,
    agent: req.agent,
    scope: req.scope,
    code_challenge: req.pkce.challenge,
    code_challenge_method: 'S256',
  });
}

/** The consent page that shows the token once, for a host whose browser cannot reach its loopback listener. */
export function manualUrl(endpoint: ZtEndpoint, req: { name: string; agent?: string }): string {
  return query(authUrl(endpoint, endpoint.auth.consent), { name: req.name, agent: req.agent, manual: '1' });
}

export interface Callback {
  code?: string;
  agent?: string;
  error?: string;
}

export function parseCallback(url: string, expectedState: string): Callback {
  const params = new URL(url, 'http://127.0.0.1').searchParams;
  if (params.get('state') !== expectedState) return { error: 'state mismatch; start the sign-in again' };
  const error = params.get('error');
  if (error) return { error };
  const code = params.get('code') || '';
  if (!code) return { error: 'the callback carried no code' };
  return { code, agent: params.get('agent') || undefined };
}
