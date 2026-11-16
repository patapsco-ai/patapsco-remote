import WebSocket from 'ws';
import type { ZipTiesClient, ZtDeployment } from './api.js';
import { debug, warn } from '../log.js';

export interface FeedFrame {
  type: string;
  topic?: string;
  rev?: number;
  payload?: { items?: unknown[] };
  error?: string;
}

type Listener = (items: unknown[], frame: FeedFrame) => void;

// The gateway drops a socket that sends nothing for 90s.
const PING_MS = 30_000;
const BACKOFF_MAX_MS = 30_000;

/**
 * One live-state socket per server. Topics are reference-counted so a panel
 * that closes stops the subscription without disturbing another's.
 */
export class ZipTiesFeed {
  private ws?: WebSocket;
  private readonly listeners = new Map<string, Set<Listener>>();
  private subscribed = new Set<string>();
  private readonly latest = new Map<string, unknown[]>();
  private attempt = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private ping?: ReturnType<typeof setInterval>;
  private closed = false;
  private onStateCbs: Array<(open: boolean) => void> = [];

  constructor(private readonly client: ZipTiesClient) {}

  get open(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  onState(cb: (open: boolean) => void): () => void {
    this.onStateCbs.push(cb);
    return () => { this.onStateCbs = this.onStateCbs.filter((x) => x !== cb); };
  }

  /** The topic's last snapshot while the socket is open and subscribed to it. */
  snapshot(topic: string): unknown[] | undefined {
    return this.open && this.subscribed.has(topic) ? this.latest.get(topic) : undefined;
  }

  subscribe(topic: string, listener: Listener): () => void {
    let set = this.listeners.get(topic);
    if (!set) {
      set = new Set();
      this.listeners.set(topic, set);
    }
    set.add(listener);
    if (this.open && !this.subscribed.has(topic)) this.send({ type: 'subscribe', topics: [topic] });
    this.subscribed.add(topic);
    void this.ensure();
    return () => {
      set!.delete(listener);
      if (set!.size) return;
      this.listeners.delete(topic);
      this.subscribed.delete(topic);
      this.latest.delete(topic);
      if (this.open) this.send({ type: 'unsubscribe', topics: [topic] });
    };
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    clearInterval(this.ping);
    try { this.ws?.close(1000, 'client closed'); } catch { /* already gone */ }
    this.ws = undefined;
  }

  private send(frame: Record<string, unknown>): void {
    try { this.ws?.send(JSON.stringify(frame)); } catch (err) { debug(`feed send failed: ${String(err)}`); }
  }

  private async ensure(): Promise<void> {
    if (this.closed || this.ws) return;
    let sock: Awaited<ReturnType<ZipTiesClient['socket']>>;
    try {
      sock = await this.client.socket('/ws');
    } catch (err) {
      this.retry(`ticket: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    if (this.closed || this.ws) return;
    const ws = new WebSocket(sock.url, { headers: sock.headers, ...sock.tls });
    this.ws = ws;
    ws.on('open', () => {
      this.attempt = 0;
      debug(`feed connected to ${this.client.host}`);
      if (this.subscribed.size) this.send({ type: 'subscribe', topics: [...this.subscribed] });
      clearInterval(this.ping);
      this.ping = setInterval(() => this.send({ type: 'ping', ts: Date.now() }), PING_MS);
      this.ping.unref?.();
      for (const cb of this.onStateCbs) cb(true);
    });
    ws.on('message', (data) => {
      let frame: FeedFrame;
      try { frame = JSON.parse(String(data)) as FeedFrame; } catch { return; }
      if (frame.type === 'error') { warn(`feed ${this.client.host}: ${frame.topic ?? ''} ${frame.error ?? ''}`); return; }
      if (frame.type === 'credential') { void this.renew(ws); return; }
      if (frame.type !== 'snapshot' || !frame.topic) return;
      const items = frame.payload?.items ?? [];
      this.latest.set(frame.topic, items);
      for (const fn of this.listeners.get(frame.topic) ?? []) {
        try { fn(items, frame); } catch (err) { warn(`feed listener for ${frame.topic} threw: ${String(err)}`); }
      }
    });
    const gone = (why: string): void => {
      if (this.ws !== ws) return;
      this.ws = undefined;
      this.latest.clear();
      clearInterval(this.ping);
      for (const cb of this.onStateCbs) cb(false);
      if (this.closed) return;
      if (!this.listeners.size) return;
      this.retry(why);
    };
    ws.on('close', (code, reason) => gone(`closed ${code} ${reason.toString()}`));
    ws.on('error', (err) => gone(err.message));
  }

  private async renew(ws: WebSocket): Promise<void> {
    try {
      const { ticket } = await this.client.wsTicket();
      if (this.ws === ws) this.send({ type: 'refresh', ticket });
    } catch (err) {
      debug(`feed ${this.client.host}: no ticket to renew with; it reconnects at the expiry: ${String(err)}`);
    }
  }

  private retry(why: string): void {
    const wait = Math.min(1000 * 2 ** Math.min(this.attempt++, 5), BACKOFF_MAX_MS);
    debug(`feed ${this.client.host}: ${why}; reconnecting in ${wait}ms`);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.ensure(); }, wait);
    this.timer.unref?.();
  }
}

const feeds = new Map<string, ZipTiesFeed>();

/** The feed for a server, shared by the tree, the chat and any group panel. */
export function feedFor(client: ZipTiesClient): ZipTiesFeed {
  const key = client.key;
  let feed = feeds.get(key);
  if (!feed) {
    feed = new ZipTiesFeed(client);
    feeds.set(key, feed);
  }
  return feed;
}

export function closeAllFeeds(): void {
  for (const f of feeds.values()) f.close();
  feeds.clear();
  for (const f of following.values()) f.stop();
  following.clear();
}

const following = new Map<string, { stop: () => void; changed: Set<() => void> }>();

/** A server's agents from its feed once the feed streams them, REST until then; `onChange` runs on every snapshot. */
export async function deploymentsOf(client: ZipTiesClient, onChange?: () => void): Promise<ZtDeployment[]> {
  const feed = feedFor(client);
  let f = following.get(client.key);
  if (!f) {
    const changed = new Set<() => void>();
    f = { changed, stop: feed.subscribe('deployments', () => { for (const cb of changed) cb(); }) };
    following.set(client.key, f);
  }
  if (onChange) f.changed.add(onChange);
  return (feed.snapshot('deployments') as ZtDeployment[] | undefined) ?? client.deployments();
}
