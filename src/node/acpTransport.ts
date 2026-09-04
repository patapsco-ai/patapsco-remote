import WebSocket from 'ws';
import type { JsonRpcTransport } from '../core/acp/jsonRpc.js';
import { httpFetch, type TlsOptions } from '../http.js';

const CONNECT_TIMEOUT_MS = 4_000;

// The SDK is ESM-only and this project emits CommonJS, so its entrypoints are
// reachable only through dynamic import.
type HttpClient = typeof import('@agentclientprotocol/sdk/experimental/http-client', { with: { 'resolution-mode': 'import' } });
type WsClient = typeof import('@agentclientprotocol/sdk/experimental/ws-client', { with: { 'resolution-mode': 'import' } });

const httpClient = (): Promise<HttpClient> => import('@agentclientprotocol/sdk/experimental/http-client');
const wsClient = (): Promise<WsClient> => import('@agentclientprotocol/sdk/experimental/ws-client');

export interface AcpConnectOptions {
  headers?: Record<string, string>;
  tls?: TlsOptions;
  insecure?: boolean;
  caCertPath?: string;
  timeoutMs?: number;
}

interface Stream {
  readable: ReadableStream<unknown>;
  writable: WritableStream<unknown>;
}

/**
 * `ws` accepts TLS options the SDK's constructor type does not name, and the
 * browser constructor it is typed against ignores headers entirely.
 */
function wsConstructor(opts: AcpConnectOptions): unknown {
  return class extends WebSocket {
    constructor(url: string, protocols?: string | string[]) {
      super(url, protocols, { headers: opts.headers, ...(opts.tls ?? {}) });
    }
  };
}

/** Per-server TLS lives in `httpFetch`; the SDK only needs something fetch-shaped. */
function tlsFetch(opts: AcpConnectOptions): typeof globalThis.fetch {
  return ((input: unknown, init?: RequestInit) => httpFetch(String(input), {
    method: init?.method,
    headers: init?.headers as Record<string, string> | undefined,
    body: init?.body as string | undefined,
    signal: init?.signal ?? undefined,
    insecure: opts.insecure,
    caCertPath: opts.caCertPath,
  })) as unknown as typeof globalThis.fetch;
}

export async function connectWsJsonRpc(url: string, opts: AcpConnectOptions = {}): Promise<JsonRpcTransport> {
  const { createWebSocketStream, MemoryAcpCookieStore } = await wsClient();
  return adopt(createWebSocketStream(url, {
    headers: opts.headers,
    WebSocket: wsConstructor(opts) as never,
    cookieStore: new MemoryAcpCookieStore(),
  }) as Stream, opts);
}

export async function connectHttpJsonRpc(url: string, opts: AcpConnectOptions = {}): Promise<JsonRpcTransport> {
  const { createHttpStream, MemoryAcpCookieStore } = await httpClient();
  return adopt(createHttpStream(url, {
    headers: opts.headers,
    fetch: tlsFetch(opts),
    cookieStore: new MemoryAcpCookieStore(),
  }) as Stream, opts);
}

/**
 * The SDK streams JSON-RPC objects; `JsonRpcPeer` owns serialization, so the
 * adapter only moves them across and reports end-of-stream as a close.
 */
async function adopt(stream: Stream, opts: AcpConnectOptions): Promise<JsonRpcTransport> {
  const messageCbs: Array<(p: string) => void> = [];
  const closeCbs: Array<(err?: Error) => void> = [];
  let closed = false;

  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();

  const finish = (err?: Error): void => {
    if (closed) return;
    closed = true;
    for (const cb of closeCbs) cb(err);
  };

  const opened = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`ACP connect timed out after ${opts.timeoutMs ?? CONNECT_TIMEOUT_MS}ms`)),
      opts.timeoutMs ?? CONNECT_TIMEOUT_MS,
    );
    void (async () => {
      try {
        // `ready` settles once the transport is live, which is where a refused
        // upgrade or a rejected POST surfaces with the server's own message.
        await writer.ready;
        resolve();
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      } finally {
        clearTimeout(timer);
      }
    })();
  });

  await opened;

  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const cb of messageCbs) cb(JSON.stringify(value));
      }
      finish();
    } catch (err) {
      finish(err instanceof Error ? err : new Error(String(err)));
    }
  })();

  return {
    send: (payload) => {
      if (closed) return;
      void writer.write(JSON.parse(payload)).catch((err: unknown) => {
        finish(err instanceof Error ? err : new Error(String(err)));
      });
    },
    onMessage: (cb) => { messageCbs.push(cb); },
    onClose: (cb) => { closeCbs.push(cb); },
    close: () => {
      if (closed) return;
      closed = true;
      void writer.close().catch(() => { /* already gone */ });
      void reader.cancel().catch(() => { /* already gone */ });
    },
  };
}
