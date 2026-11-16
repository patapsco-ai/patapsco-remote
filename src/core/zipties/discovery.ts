export type ZtVia = 'direct' | 'platform';

export interface ZtAuthPaths {
  authorize: string;
  redeem: string;
  consent: string;
}

export interface ZtEndpoint {
  /** http(s) origin as given, without a trailing slash. */
  server: string;
  /** zip-ties' API base, e.g. `/api/v1` or `/zip-ties/api/v1`. */
  api: string;
  via: ZtVia;
  auth: ZtAuthPaths;
}

export interface DiscoveryDocument {
  service?: string;
  hosted_by?: string;
  api?: string;
  auth?: Partial<ZtAuthPaths>;
}

/** Paths probed on first contact, in order: the gateway itself, then where the platform hosts it. */
export function discoveryPaths(pathPrefix?: string): string[] {
  if (pathPrefix) return [`${pathPrefix}/api/v1/discovery`];
  return ['/api/v1/discovery', '/zip-ties/api/v1/discovery'];
}

/** The document is served at `<api>/discovery`, so the URL that answered says where its paths start. */
export function discoveryRoot(servedAt: string, api: string): string | undefined {
  const suffix = `${api.replace(/\/+$/, '')}/discovery`;
  if (!servedAt.endsWith(suffix)) return undefined;
  const root = servedAt.slice(0, -suffix.length);
  return root.includes('://') ? root : undefined;
}

export function parseDiscovery(serverUrl: string, doc: unknown, servedAt?: string): ZtEndpoint | undefined {
  if (!doc || typeof doc !== 'object') return undefined;
  const d = doc as DiscoveryDocument;
  if (d.service !== 'zip-ties') return undefined;
  if (!d.api || !d.api.startsWith('/') || d.api.includes('://')) return undefined;
  const auth = d.auth ?? {};
  const path = (p: unknown) => typeof p === 'string' && p.startsWith('/') && !p.includes('://');
  if (!path(auth.authorize) || !path(auth.redeem)) return undefined;
  if (auth.consent !== undefined && !path(auth.consent)) return undefined;
  const api = d.api.replace(/\/+$/, '');
  return {
    server: (servedAt && discoveryRoot(servedAt, api)) || serverUrl.replace(/\/+$/, ''),
    api,
    via: d.hosted_by ? 'platform' : 'direct',
    auth: {
      authorize: auth.authorize as string,
      redeem: auth.redeem as string,
      consent: auth.consent || '/#authorize',
    },
  };
}

export function apiUrl(endpoint: ZtEndpoint, path: string): string {
  return `${endpoint.server}${endpoint.api}${path}`;
}

export function authUrl(endpoint: ZtEndpoint, path: string): string {
  return `${endpoint.server}${path}`;
}
