import type { Logger } from '../ports.js';

/** One open connection to `zip-ties-client host` (docs/zip-ties-client-backend.md). */
export interface HostSocket {
  send(text: string): void;
  onMessage(cb: (text: string) => void): void;
  onClose(cb: (code: number, reason: string) => void): void;
  close(): void;
}

export interface HostDial {
  socket: HostSocket;
  token: string;
}

export class HostRpcError extends Error {
  constructor(readonly code: number, message: string) {
    super(message);
    this.name = 'HostRpcError';
  }
}

type Handler = (params: unknown) => unknown;

export interface HostClientOptions {
  /** Finds or starts the host and opens a socket to it; called again on every reconnect. */
  dial: () => Promise<HostDial>;
  /** `hello`'s params without the token. */
  hello: () => Record<string, unknown>;
  /** After every successful hello: re-send what the host keeps per connection. */
  onReady?: () => Promise<void> | void;
  log?: Logger;
  sleep?: (ms: number) => Promise<void>;
  maxBackoffMs?: number;
}

const REQUEST_TIMEOUT_MS = 120_000;

export class HostClient {
  private socket?: HostSocket;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private readonly handlers = new Map<string, Handler>();
  private readonly listeners = new Map<string, Set<(params: unknown) => void>>();
  private readonly stateCbs = new Set<(ready: boolean) => void>();
  private waiters: Array<() => void> = [];
  private next = 1;
  private isReady = false;
  private closed = false;
  private attempt = 0;
  private hostInfo?: { version: string; pid: number };

  constructor(private readonly opts: HostClientOptions) {}

  get ready(): boolean { return this.isReady; }
  get info(): { version: string; pid: number } | undefined { return this.hostInfo; }

  /** Connects once; rejects when the first connection fails. Later drops reconnect by themselves. */
  async start(): Promise<void> {
    await this.connect();
  }

  /** A request the host sends us (`ui/*`): the handler's value, or its throw, is the answer. Sent as a notification, it
   *  runs the same handler unanswered. */
  handle(method: string, handler: Handler): void {
    this.handlers.set(method, handler);
  }

  /** A notification from the host (`chat/out`, `feed/snapshot`, `socket/data`…). */
  on(method: string, cb: (params: unknown) => void): () => void {
    let set = this.listeners.get(method);
    if (!set) this.listeners.set(method, set = new Set());
    set.add(cb);
    return () => { set!.delete(cb); };
  }

  onState(cb: (ready: boolean) => void): () => void {
    this.stateCbs.add(cb);
    return () => { this.stateCbs.delete(cb); };
  }

  /** Waits for a connection (up to the timeout) rather than failing while one is being made. */
  async request<T = unknown>(method: string, params: unknown = {}, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    if (!this.isReady) await this.untilReady(timeoutMs);
    const socket = this.socket;
    if (!socket || !this.isReady) throw new Error('zip-ties-client host is not connected');
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`zip-ties-client host did not answer ${method} within ${Math.round(timeoutMs / 1000)}s`));
      }, Math.max(1, deadline - Date.now()));
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v as T); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  notify(method: string, params: unknown = {}): void {
    if (this.isReady) this.socket?.send(JSON.stringify({ jsonrpc: '2.0', method, params }));
  }

  close(): void {
    this.closed = true;
    this.setReady(false);
    this.socket?.close();
    this.socket = undefined;
    this.failPending('zip-ties-client host connection closed');
    for (const w of this.waiters.splice(0)) w();
  }

  private untilReady(timeoutMs: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (this.closed) { reject(new Error('zip-ties-client host connection closed')); return; }
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== done);
        reject(new Error('zip-ties-client host is not connected'));
      }, timeoutMs);
      const done = (): void => { clearTimeout(timer); if (this.closed) reject(new Error('zip-ties-client host connection closed')); else resolve(); };
      this.waiters.push(done);
    });
  }

  private setReady(ready: boolean): void {
    if (this.isReady === ready) return;
    this.isReady = ready;
    for (const cb of this.stateCbs) cb(ready);
    if (ready) for (const w of this.waiters.splice(0)) w();
  }

  private failPending(why: string): void {
    for (const p of this.pending.values()) p.reject(new Error(why));
    this.pending.clear();
  }

  private async connect(): Promise<void> {
    const { socket, token } = await this.opts.dial();
    if (this.closed) { socket.close(); return; }
    this.socket = socket;
    let helloId = 0;
    const greeted = new Promise<void>((resolve, reject) => {
      socket.onMessage((text) => this.receive(text, helloId, resolve, reject));
      socket.onClose((code, reason) => {
        reject(new Error(`zip-ties-client host closed the connection (${code}${reason ? ` ${reason}` : ''})`));
        this.dropped(socket, code, reason);
      });
    });
    helloId = this.next++;
    socket.send(JSON.stringify({ jsonrpc: '2.0', id: helloId, method: 'hello', params: { ...this.opts.hello(), token } }));
    await greeted;
    this.attempt = 0;
    this.setReady(true);
    try {
      await this.opts.onReady?.();
    } catch (err) {
      this.opts.log?.warn(`zip-ties-client host: restoring state failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private receive(text: string, helloId: number, greet: () => void, refuse: (e: Error) => void): void {
    let msg: { id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { code?: number; message?: string } };
    try { msg = JSON.parse(text) as typeof msg; } catch { return; }
    if (msg.method) {
      if (msg.id === undefined) {
        const handler = this.handlers.get(msg.method);
        if (handler) void Promise.resolve().then(() => handler(msg.params)).catch((err: unknown) => this.opts.log?.warn(`host ${msg.method}: ${String(err)}`));
        for (const cb of this.listeners.get(msg.method) ?? []) {
          try { cb(msg.params); } catch (err) { this.opts.log?.warn(`host ${msg.method} listener threw: ${String(err)}`); }
        }
        return;
      }
      void this.answer(msg.id, msg.method, msg.params);
      return;
    }
    if (msg.id === helloId) {
      if (msg.error) refuse(new HostRpcError(msg.error.code ?? -32000, msg.error.message ?? 'hello refused'));
      else { this.hostInfo = msg.result as { version: string; pid: number }; greet(); }
      return;
    }
    const p = typeof msg.id === 'number' ? this.pending.get(msg.id) : undefined;
    if (!p) return;
    this.pending.delete(msg.id as number);
    if (msg.error) p.reject(new HostRpcError(msg.error.code ?? -32000, msg.error.message ?? 'error'));
    else p.resolve(msg.result);
  }

  private async answer(id: number | string, method: string, params: unknown): Promise<void> {
    const handler = this.handlers.get(method);
    let frame: Record<string, unknown>;
    if (!handler) {
      frame = { jsonrpc: '2.0', id, error: { code: -32601, message: `no method ${method}` } };
    } else {
      try {
        const result = await handler(params);
        frame = { jsonrpc: '2.0', id, result: result ?? {} };
      } catch (err) {
        frame = { jsonrpc: '2.0', id, error: { code: -32000, message: err instanceof Error ? err.message : String(err) } };
      }
    }
    this.socket?.send(JSON.stringify(frame));
  }

  private dropped(socket: HostSocket, code: number, reason: string): void {
    if (this.socket !== socket) return;
    this.socket = undefined;
    const wasReady = this.isReady;
    this.setReady(false);
    this.failPending(`zip-ties-client host connection lost (${code})`);
    if (this.closed || !wasReady) return;
    this.opts.log?.info(`zip-ties-client host connection lost (${code} ${reason}); reconnecting`);
    void this.reconnect();
  }

  private async reconnect(): Promise<void> {
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const max = this.opts.maxBackoffMs ?? 30_000;
    while (!this.closed && !this.isReady) {
      const wait = Math.min(500 * 2 ** Math.min(this.attempt++, 6), max);
      await sleep(wait);
      if (this.closed) return;
      try {
        await this.connect();
        return;
      } catch (err) {
        this.opts.log?.debug(`zip-ties-client host reconnect failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
}
