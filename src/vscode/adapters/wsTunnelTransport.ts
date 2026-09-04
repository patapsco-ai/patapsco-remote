import WebSocket from 'ws';
import { TunnelAuthError, type TunnelChannel, type TunnelTransport } from '../../core/ports.js';
import type { TlsOptions } from '../../http.js';

/**
 * `ws`-backed {@link TunnelTransport}. Maps the WebSocket handshake outcome
 * onto the core's channel/error model:
 *   - `open`               → resolve a {@link TunnelChannel}
 *   - `unexpected-response` (HTTP 4xx) or close-before-open → {@link TunnelAuthError}
 *     so the orchestrator retries (stale/raced OTP).
 *   - any other pre-open error → reject as-is (no retry).
 */
export class WsTunnelTransport implements TunnelTransport {
  /**
   * @param tlsOptions Resolved per connection rather than captured at
   * construction: the resolver builds its transport before it knows which
   * credential (and so which TLS trust decision) the authority resolves to.
   */
  constructor(private readonly tlsOptions: () => Promise<TlsOptions> = async () => ({})) {}

  async open(url: string, headers: Record<string, string>): Promise<TunnelChannel> {
    const tls = await this.tlsOptions();
    return new Promise<TunnelChannel>((resolve, reject) => {
      const ws = new WebSocket(url, { headers, ...tls });
      ws.binaryType = 'nodebuffer';

      let opened = false;
      let settled = false;
      const messageCbs: Array<(d: Uint8Array) => void> = [];
      const closeCbs: Array<(e?: Error) => void> = [];
      const endCbs: Array<() => void> = [];

      ws.on('open', () => {
        opened = true;
        settled = true;
        resolve({
          onMessage: (cb) => { messageCbs.push(cb); },
          onClose: (cb) => { closeCbs.push(cb); },
          onEnd: (cb) => { endCbs.push(cb); },
          send: (data) => { if (ws.readyState === WebSocket.OPEN) ws.send(data); },
          close: () => ws.close(),
        });
      });

      ws.on('message', (data: Buffer | ArrayBuffer | Buffer[]) => {
        const buf = Buffer.isBuffer(data) ? data
          : data instanceof ArrayBuffer ? Buffer.from(data)
            : Buffer.concat(data);
        for (const cb of messageCbs) cb(buf);
      });

      ws.on('unexpected-response', (_req, res) => {
        if (settled) return;
        settled = true;
        const status = res.statusCode ?? 0;
        // Read the response body — the BFF returns a rich JSON error envelope
        // here (e.g. `{"error":"code-server not installed at …","stderr":…}`).
        // Surfacing it is the difference between an opaque "HTTP 502" and the
        // actual cause. Only 401/403 are stale/raced-OTP symptoms worth a retry;
        // anything else fails fast (no point burning more single-use OTPs).
        let body = '';
        res.on('data', (c: Buffer) => { if (body.length < 2048) body += c.toString('utf8'); });
        const finish = (): void => {
          const detail = body.trim() ? `: ${body.trim().slice(0, 500)}` : '';
          reject(
            status === 401 || status === 403
              ? new TunnelAuthError(`tunnel auth rejected: HTTP ${status}${detail}`)
              : new Error(`tunnel connect failed: HTTP ${status}${detail}`),
          );
        };
        res.on('end', finish);
        res.on('error', finish);
      });

      ws.on('close', (code, reason) => {
        const reasonText = Buffer.isBuffer(reason) ? reason.toString('utf8') : String(reason || '');
        if (!opened && !settled) {
          settled = true;
          reject(new TunnelAuthError(`closed before open: ${code} ${reasonText}`));
          return;
        }
        if (code !== 1000) {
          for (const cb of closeCbs) cb(new Error(`WebSocket closed: ${code} ${reasonText}`));
        } else {
          for (const cb of endCbs) cb();
        }
      });

      ws.on('error', (err: Error) => {
        if (!settled) {
          settled = true;
          reject(err);
        } else {
          for (const cb of closeCbs) cb(err);
        }
      });
    });
  }
}
