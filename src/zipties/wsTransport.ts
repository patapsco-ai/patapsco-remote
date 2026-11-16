import WebSocket from 'ws';
import type { JsonRpcTransport } from '../core/acp/jsonRpc.js';
import type { TlsOptions } from '../http.js';

const CONNECT_TIMEOUT_MS = 20_000;

export interface CloseInfo {
  code: number;
  reason: string;
}

export class WsClosedError extends Error {
  constructor(readonly code: number, readonly reason: string) {
    super(reason ? `${code} ${reason}` : `closed ${code}`);
    this.name = 'WsClosedError';
  }
}

/** A 1000 whose reason says the session itself ended. */
const FINAL_SESSION_CLOSE = /south_closed|closed|detached_ttl|purged|trashed|superseded/;

/** 4503 is a retry, unless its reason says the deployment is gone. */
export function isFinalSessionClose(code: number, reason: string): boolean {
  if (code === 1000) return FINAL_SESSION_CLOSE.test(reason);
  if (code >= 4000 && code !== 4503) return true;
  return code === 4503 && /is gone/i.test(reason);
}

export interface ZtTransport extends JsonRpcTransport {
  closeInfo(): CloseInfo | undefined;
}

/**
 * The SDK's WebSocket stream hides the close code, and the gateway says
 * everything that matters with one (4401/4403/4404/4409 final, 4503 retry).
 */
export function connectZtWs(
  url: string,
  opts: { headers?: Record<string, string>; tls?: TlsOptions; timeoutMs?: number } = {},
): Promise<ZtTransport> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers: opts.headers, ...(opts.tls ?? {}) });
    const messageCbs: Array<(p: string) => void> = [];
    const closeCbs: Array<(err?: Error) => void> = [];
    // The gateway greets before anything is asked; frames wait for a listener.
    const backlog: string[] = [];
    let opened = false;
    let closed: CloseInfo | undefined;

    const timer = setTimeout(() => {
      if (opened) return;
      reject(new Error(`ACP connect timed out after ${opts.timeoutMs ?? CONNECT_TIMEOUT_MS}ms`));
      try { ws.terminate(); } catch { /* */ }
    }, opts.timeoutMs ?? CONNECT_TIMEOUT_MS);

    ws.on('open', () => {
      opened = true;
      clearTimeout(timer);
      resolve(transport);
    });
    ws.on('message', (data) => {
      const text = String(data);
      if (!messageCbs.length) { backlog.push(text); return; }
      for (const cb of messageCbs) cb(text);
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      if (!opened) { reject(err); return; }
      if (closed) return;
      closed = { code: 1006, reason: err.message };
      for (const cb of closeCbs) cb(new WsClosedError(1006, err.message));
    });
    ws.on('close', (code, reason) => {
      clearTimeout(timer);
      const why = reason.toString();
      if (closed) return;
      closed = { code, reason: why };
      if (!opened) { reject(new WsClosedError(code, why)); return; }
      for (const cb of closeCbs) cb(new WsClosedError(code, why));
    });

    const transport: ZtTransport = {
      send: (payload) => { if (ws.readyState === WebSocket.OPEN) ws.send(payload); },
      onMessage: (cb) => {
        messageCbs.push(cb);
        // Deferred: the peer registers this from its constructor, before its handlers exist.
        queueMicrotask(() => { for (const p of backlog.splice(0)) cb(p); });
      },
      onClose: (cb) => { closeCbs.push(cb); },
      close: () => {
        if (closed) return;
        closed = { code: 1000, reason: 'client closed' };
        try { ws.close(1000, 'client closed'); } catch { /* already gone */ }
      },
      closeInfo: () => closed,
    };
  });
}
