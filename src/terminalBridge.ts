import WebSocket from 'ws';
import { AgentDeploymentClient } from './api.js';
import { debug, error as logError } from './log.js';

/**
 * Extension-side pty-bridge connection that relays raw bytes to/from an xterm
 * running in the chat webview. The webview can't open the tunnel itself (a
 * browser WebSocket can't set the PAT auth headers the connect endpoint
 * requires), so we hold the `ws` here and pass bytes over postMessage.
 *
 * Same wire protocol as agentTerminal.ts: binary frames = PTY bytes both ways,
 * text frames = `{type:'resize',cols,rows}`.
 */
// Coalesce resize frames to the trailing edge (matches agentTerminal.ts and the
// platform terminal): a drag fires resize every few ms and each distinct size
// SIGWINCHes the agent into a full repaint, so send only the settled size.
const RESIZE_DEBOUNCE_MS = 500;

export class TerminalBridge {
  private ws: WebSocket | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private resizeTimer: ReturnType<typeof setTimeout> | undefined;
  private pendingResize: { cols: number; rows: number } | undefined;
  private onDataCb: ((d: Uint8Array) => void) | undefined;
  private onExitCb: ((code: number) => void) | undefined;
  private closed = false;

  /** `replayBytes` asks the pty-bridge to replay that much recent scrollback on connect. */
  constructor(
    private readonly client: AgentDeploymentClient,
    private readonly label: string,
    private readonly replayBytes?: number,
  ) {}

  onData(cb: (d: Uint8Array) => void): void { this.onDataCb = cb; }
  onExit(cb: (code: number) => void): void { this.onExitCb = cb; }

  async open(): Promise<void> {
    const otp = await this.client.mintTerminalOTP();
    const url = this.client.terminalConnectUrl(otp, this.replayBytes);
    debug(`Opening embedded terminal WS for ${this.label}`);
    const ws = new WebSocket(url, await this.client.wsOptions());
    ws.binaryType = 'nodebuffer';
    this.ws = ws;
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      ws.on('open', () => {
        settled = true;
        // Keepalive — the pty-bridge idles out (~60s) without traffic.
        this.pingTimer = setInterval(() => {
          if (this.ws?.readyState === WebSocket.OPEN) { try { this.ws.send(JSON.stringify({ type: 'ping' })); } catch { /* */ } }
        }, 30_000);
        resolve();
      });
      ws.on('message', (data) => {
        if (Buffer.isBuffer(data)) this.onDataCb?.(data);
        else if (Array.isArray(data)) for (const p of data) this.onDataCb?.(p);
        else this.onDataCb?.(Buffer.from(data as ArrayBuffer));
      });
      ws.on('close', (code) => {
        if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = undefined; }
        if (!this.closed) this.onExitCb?.(code);
        if (!settled) { settled = true; reject(new Error(`terminal closed before open: ${code}`)); }
      });
      ws.on('error', (err: Error) => {
        logError(`embedded terminal WS error for ${this.label}`, err);
        if (!settled) { settled = true; reject(err); }
      });
    });
  }

  write(data: string): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(Buffer.from(data, 'utf8'));
  }
  resize(cols: number, rows: number): void {
    // Keep only the latest size and (re)arm a trailing timer so a drag sends a
    // single resize once it settles, not one frame per intermediate size.
    this.pendingResize = { cols, rows };
    if (this.resizeTimer) clearTimeout(this.resizeTimer);
    this.resizeTimer = setTimeout(() => this.flushResize(), RESIZE_DEBOUNCE_MS);
  }
  private flushResize(): void {
    this.resizeTimer = undefined;
    const r = this.pendingResize;
    this.pendingResize = undefined;
    if (r && this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'resize', cols: r.cols, rows: r.rows }));
  }
  close(): void {
    this.closed = true;
    if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = undefined; }
    if (this.resizeTimer) { clearTimeout(this.resizeTimer); this.resizeTimer = undefined; }
    try { this.ws?.close(); } catch { /* */ }
  }
}
