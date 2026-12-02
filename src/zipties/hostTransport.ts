import type { HostClient } from '../core/backend/hostClient.js';
import type { ZtEndpoint } from '../core/zipties/discovery.js';
import type { HttpInit, HttpResponse } from '../http.js';
import { debug, warn } from '../log.js';

let host: HostClient | undefined;
let starting: Promise<HostClient | undefined> = Promise.resolve(undefined);
let problem: string | undefined;

export function setHostStarting(p: Promise<HostClient | undefined>): void {
  starting = p;
  problem = undefined;
}

export function setHostProblem(why: string | undefined): void {
  problem = why;
}

export function hostProblem(): string | undefined {
  return problem;
}

export function whenHost(): Promise<HostClient | undefined> {
  return starting;
}

export function setHostTransport(client: HostClient | undefined): void {
  host = client;
  if (!client) return;
  client.on('feed/snapshot', (p) => {
    const { sub, items } = (p ?? {}) as { sub?: string; items?: unknown[] };
    if (sub) feedSubs.get(sub)?.(items ?? []);
  });
  client.on('socket/data', (p) => {
    const d = (p ?? {}) as { sub?: string; text?: string; b64?: string };
    if (d.sub) sockets.get(d.sub)?.data(d);
  });
  client.on('socket/closed', (p) => {
    const d = (p ?? {}) as { sub?: string; code?: number; reason?: string };
    if (d.sub) sockets.get(d.sub)?.closed(d.code ?? 1006, d.reason ?? '');
  });
  client.onState((ready) => {
    if (ready) for (const f of hostFeeds) f.resubscribe();
    else for (const s of [...sockets.values()]) s.closed(1006, 'zip-ties-client host connection lost');
  });
}

export function hostTransport(): HostClient | undefined {
  return host;
}

interface ApiReply {
  status: number;
  contentType?: string;
  contentDisposition?: string;
  b64?: string;
}

function bodyParams(init: HttpInit): Record<string, unknown> {
  const headers = { ...(init.headers ?? {}) };
  for (const k of Object.keys(headers)) if (k.toLowerCase() === 'authorization' || k.toLowerCase() === 'x-patapscoai-token') delete headers[k];
  if (init.body === undefined) return { headers };
  if (typeof init.body === 'string') {
    try { return { headers, body: JSON.parse(init.body) as unknown }; } catch { return { headers, bodyB64: Buffer.from(init.body, 'utf8').toString('base64') }; }
  }
  return { headers, bodyB64: Buffer.from(init.body).toString('base64') };
}

/** `fetch` for a zip-ties API path, answered by the host with this server's credential. */
export async function hostFetch(client: HostClient, serverUrl: string, apiPath: string, init: HttpInit = {}): Promise<HttpResponse> {
  const reply = await client.request<ApiReply>('api/request', {
    server: serverUrl, method: init.method ?? 'GET', path: apiPath, binary: true, ...bodyParams(init),
  });
  const bytes = reply.b64 ? Buffer.from(reply.b64, 'base64') : Buffer.alloc(0);
  const empty = reply.status === 204 || reply.status === 304 || reply.status < 200;
  return new Response(empty ? null : bytes, {
    status: reply.status < 200 || reply.status > 599 ? 502 : reply.status,
    headers: {
      ...(reply.contentType ? { 'content-type': reply.contentType } : {}),
      ...(reply.contentDisposition ? { 'content-disposition': reply.contentDisposition } : {}),
    },
  }) as unknown as HttpResponse;
}

interface Status {
  url: string;
  state: 'direct' | 'embedded' | 'broken' | 'absent' | 'off' | 'no-credential';
  reason?: string;
  via?: 'direct' | 'platform';
  api?: string;
  server?: string;
}

/** `reachZipTies`' answer from the host: where zip-ties is on `serverUrl`, or why not. */
export async function hostReach(client: HostClient, serverUrl: string): Promise<{ endpoint?: ZtEndpoint; state: Status['state']; reason?: string }> {
  const all = await client.request<Status[]>('servers/status', { url: serverUrl });
  const st = all[0];
  if (!st) return { state: 'no-credential' };
  if ((st.state === 'direct' || st.state === 'embedded') && st.api && st.server) {
    return {
      state: st.state,
      endpoint: { server: st.server, api: st.api, via: st.via ?? 'direct', auth: { authorize: '', redeem: '', consent: '' } },
    };
  }
  return { state: st.state, reason: st.reason };
}

const feedSubs = new Map<string, (items: unknown[]) => void>();
const hostFeeds = new Set<HostFeed>();

type Listener = (items: unknown[], frame: { type: string; topic?: string; payload?: { items?: unknown[] } }) => void;

/** `ZipTiesFeed`'s surface over the host's feed: one subscription per topic, re-made after a reconnect. */
export class HostFeed {
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly subs = new Map<string, string>();
  private readonly latest = new Map<string, unknown[]>();
  private readonly stateCbs = new Set<(open: boolean) => void>();
  private stopState?: () => void;

  constructor(private readonly client: HostClient, private readonly serverUrl: string) {
    hostFeeds.add(this);
    this.stopState = client.onState((ready) => { for (const cb of this.stateCbs) cb(ready); });
  }

  get open(): boolean { return this.client.ready; }

  onState(cb: (open: boolean) => void): () => void {
    this.stateCbs.add(cb);
    return () => { this.stateCbs.delete(cb); };
  }

  snapshot(topic: string): unknown[] | undefined {
    return this.open ? this.latest.get(topic) : undefined;
  }

  subscribe(topic: string, listener: Listener): () => void {
    let set = this.listeners.get(topic);
    if (!set) { this.listeners.set(topic, set = new Set()); void this.start(topic); }
    set.add(listener);
    return () => {
      set!.delete(listener);
      if (set!.size) return;
      this.listeners.delete(topic);
      this.latest.delete(topic);
      const sub = this.subs.get(topic);
      this.subs.delete(topic);
      if (sub) { feedSubs.delete(sub); void this.client.request('feed/unsubscribe', { sub }).catch(() => undefined); }
    };
  }

  resubscribe(): void {
    for (const [topic, sub] of this.subs) { feedSubs.delete(sub); this.subs.delete(topic); }
    for (const topic of this.listeners.keys()) void this.start(topic);
  }

  close(): void {
    for (const sub of this.subs.values()) { feedSubs.delete(sub); void this.client.request('feed/unsubscribe', { sub }).catch(() => undefined); }
    this.subs.clear();
    this.listeners.clear();
    this.stopState?.();
    hostFeeds.delete(this);
  }

  private async start(topic: string): Promise<void> {
    try {
      const { sub } = await this.client.request<{ sub: string }>('feed/subscribe', { server: this.serverUrl, topic });
      if (!this.listeners.has(topic)) { void this.client.request('feed/unsubscribe', { sub }).catch(() => undefined); return; }
      this.subs.set(topic, sub);
      feedSubs.set(sub, (items) => {
        this.latest.set(topic, items);
        for (const fn of this.listeners.get(topic) ?? []) {
          try { fn(items, { type: 'snapshot', topic, payload: { items } }); } catch (err) { warn(`feed listener for ${topic} threw: ${String(err)}`); }
        }
      });
    } catch (err) {
      debug(`host feed ${this.serverUrl} ${topic}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

interface Relay {
  data(d: { text?: string; b64?: string }): void;
  closed(code: number, reason: string): void;
}

const sockets = new Map<string, Relay>();

/** A socket the host opened for us (`socket/open`), as `ws`' events: text frames as strings, binary as Buffers. */
export interface HostDuplex {
  send(data: string | Uint8Array): void;
  onMessage(cb: (data: string | Buffer, binary: boolean) => void): void;
  onClose(cb: (code: number, reason: string) => void): void;
  close(): void;
}

export async function hostSocket(client: HostClient, serverUrl: string, apiPath: string): Promise<HostDuplex> {
  const { sub } = await client.request<{ sub: string }>('socket/open', { server: serverUrl, path: apiPath });
  const messageCbs: Array<(data: string | Buffer, binary: boolean) => void> = [];
  const closeCbs: Array<(code: number, reason: string) => void> = [];
  const backlog: Array<[string | Buffer, boolean]> = [];
  let ended = false;
  sockets.set(sub, {
    data: (d) => {
      const frame: [string | Buffer, boolean] = d.b64 !== undefined ? [Buffer.from(d.b64, 'base64'), true] : [d.text ?? '', false];
      if (!messageCbs.length) { backlog.push(frame); return; }
      for (const cb of messageCbs) cb(...frame);
    },
    closed: (code, reason) => {
      if (ended) return;
      ended = true;
      sockets.delete(sub);
      for (const cb of closeCbs) cb(code, reason);
    },
  });
  return {
    send: (data) => {
      if (ended) return;
      void client.request('socket/send', typeof data === 'string' ? { sub, text: data } : { sub, b64: Buffer.from(data).toString('base64') })
        .catch((err: unknown) => debug(`socket ${sub} send: ${String(err)}`));
    },
    onMessage: (cb) => {
      messageCbs.push(cb);
      queueMicrotask(() => { for (const f of backlog.splice(0)) cb(...f); });
    },
    onClose: (cb) => { closeCbs.push(cb); },
    close: () => {
      if (ended) return;
      ended = true;
      sockets.delete(sub);
      void client.request('socket/send', { sub, close: true }).catch(() => undefined);
    },
  };
}
