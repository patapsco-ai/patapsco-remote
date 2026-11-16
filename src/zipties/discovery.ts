import type { Credential } from '../credentials.js';
import { httpFetch, describeError } from '../http.js';
import { debug } from '../log.js';
import { discoveryPaths, parseDiscovery, type ZtEndpoint } from '../core/zipties/discovery.js';

export interface DiscoveryResult {
  endpoint?: ZtEndpoint;
  reason?: string;
}

/** First contact with a server: public, unauthenticated, and the only place that decides direct vs hosted. */
export async function discoverZipTies(
  serverUrl: string,
  credential?: Pick<Credential, 'insecure' | 'caCertPath' | 'ztPath'>,
): Promise<DiscoveryResult> {
  if (credential?.ztPath === 'off') return { reason: 'zip-ties is turned off for this server' };
  const server = serverUrl.replace(/\/+$/, '');
  const paths = discoveryPaths(credential?.ztPath || undefined);
  const tried: string[] = [];
  for (const path of paths) {
    const url = `${server}${path}`;
    debug(`GET ${url}`);
    try {
      const resp = await httpFetch(url, {
        headers: { Accept: 'application/json' },
        insecure: credential?.insecure,
        caCertPath: credential?.caCertPath,
      });
      const type = resp.headers.get('content-type') ?? '';
      const body = /json/i.test(type) ? await resp.json().catch(() => undefined) : undefined;
      const endpoint = resp.ok ? parseDiscovery(server, body, url) : undefined;
      if (endpoint) return { endpoint };
      tried.push(resp.ok ? `${url} answered without a zip-ties discovery document` : `GET ${url} → ${resp.status}`);
    } catch (err) {
      tried.push(`GET ${url}: ${describeError(err)}`);
    }
  }
  return { reason: tried.join('; ') || 'no zip-ties discovery document' };
}
