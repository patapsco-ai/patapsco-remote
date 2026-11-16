import { findCredential, type Credential } from '../credentials.js';
import { debug, info } from '../log.js';
import { ZipTiesClient } from './api.js';
import { discoverZipTies } from './discovery.js';
import { feedFor } from './feed.js';

export interface ZtReach {
  /** Set when agent chat on this server goes through zip-ties. */
  client?: ZipTiesClient;
  state: 'direct' | 'embedded' | 'broken' | 'absent' | 'off' | 'no-credential';
  reason?: string;
}

const PROBE_TTL_MS = 60_000;
const MISS_TTL_MS = 3_000;
const probes = new Map<string, { at: number; reach: ZtReach }>();

/** Where agent chat on a server lives: the gateway itself, or zip-ties behind the platform that hosts it. */
export async function reachZipTies(serverUrl: string, cred?: Credential, opts: { fresh?: boolean } = {}): Promise<ZtReach> {
  const credential = cred ?? await findCredential(serverUrl);
  if (!credential) return { state: 'no-credential' };
  if (credential.ztPath === 'off') return { state: 'off' };
  const key = `${serverUrl.replace(/\/+$/, '')}\t${credential.token}`;
  const hit = probes.get(key);
  // a miss is kept briefly: a gateway restarting must not read as "no zip-ties here" for a whole minute
  const ttl = hit?.reach.client ? PROBE_TTL_MS : MISS_TTL_MS;
  if (hit && !opts.fresh && (Date.now() - hit.at < ttl || (hit.reach.client && feedFor(hit.reach.client).open))) return hit.reach;
  const found = await discoverZipTies(serverUrl, credential);
  const reach: ZtReach = found.endpoint
    ? { client: new ZipTiesClient(serverUrl, credential, found.endpoint), state: found.endpoint.via === 'platform' ? 'embedded' : 'direct' }
    : { state: 'absent', reason: found.reason };
  if (hit?.reach.state !== reach.state) info(`zip-ties at ${serverUrl}: ${reach.state}${reach.reason ? ` (${reach.reason})` : ''}`);
  else debug(`zip-ties at ${serverUrl}: ${reach.state}`);
  probes.set(key, { at: Date.now(), reach });
  return reach;
}
