import WebSocket from 'ws';
import type { HostSocket } from '../../core/backend/hostClient.js';

const OPEN_TIMEOUT_MS = 10_000;

/** `ws` sends no Origin unless asked to, and the host refuses any socket that has one. */
export function openHostSocket(url: string): Promise<HostSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: 1024 * 1024 * 1024 });
    const messageCbs: Array<(t: string) => void> = [];
    const closeCbs: Array<(code: number, reason: string) => void> = [];
    let opened = false;
    let ended = false;
    const timer = setTimeout(() => { if (!opened) { ws.terminate(); reject(new Error(`no answer from ${url}`)); } }, OPEN_TIMEOUT_MS);
    const end = (code: number, reason: string): void => {
      if (ended) return;
      ended = true;
      for (const cb of closeCbs) cb(code, reason);
    };
    ws.on('open', () => {
      opened = true;
      clearTimeout(timer);
      resolve({
        send: (text) => { if (ws.readyState === WebSocket.OPEN) ws.send(text); },
        onMessage: (cb) => { messageCbs.push(cb); },
        onClose: (cb) => { closeCbs.push(cb); },
        close: () => { try { ws.close(1000, 'client closed'); } catch { /* already gone */ } end(1000, 'client closed'); },
      });
    });
    ws.on('message', (data) => { const t = String(data); for (const cb of messageCbs) cb(t); });
    ws.on('close', (code, reason) => end(code, reason.toString()));
    ws.on('error', (err) => {
      clearTimeout(timer);
      if (!opened) { reject(err); return; }
      end(1006, err.message);
    });
  });
}
