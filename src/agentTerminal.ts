import * as vscode from 'vscode';
import { StringDecoder } from 'string_decoder';
import WebSocket from 'ws';
import { AgentDeploymentClient } from './api.js';
import { findCredential } from './credentials.js';
import { debug, info, warn, error as logError } from './log.js';

/**
 * Open an integrated VS Code terminal backed by the platform's pty-bridge
 * WebSocket. Works from any window (local or remote-attached) because the
 * terminal is local and only the bytes travel.
 *
 * Wire protocol — see modules/agents-manager/terminal.go (and
 * `generated/zip-ties-runner` for the pty-bridge daemon):
 *
 *   - Binary frames carry raw PTY bytes (both directions).
 *   - Text frames carry JSON control messages — we send
 *     `{type:"resize", cols, rows}` on `onDidChangeDimensions`.
 *
 * Auth is single-use OTP minted via the BFF; the OTP rides in `?t=`
 * because the WebSocket constructor doesn't let us set custom headers
 * portably across vscode-on-the-web (where the `ws` package falls back
 * to the browser WebSocket which can't set Authorization on upgrade).
 * The OTP is short-lived (30s, single use) so the URL is safe to leak
 * into a log line.
 */
// Coalesce resize frames to the trailing edge: a window drag fires resize
// every few ms and each distinct size would SIGWINCH the agent into a full
// repaint. We send only the final size once the drag settles. Mirrors the
// platform terminal's 500ms trailing debounce.
export const RESIZE_DEBOUNCE_MS = 500;

/**
 * Resolve the configured pty-bridge replay window in bytes from
 * `patapscoRemote.terminalReplayKiB`. Sent on every agent-terminal connect so the user
 * lands on recent output instead of a blank screen; the BFF clamps the value
 * server-side. A single setting drives all terminals (no per-terminal control).
 */
export function terminalReplayBytes(): number {
  const kib = vscode.workspace.getConfiguration('patapscoRemote').get<number>('terminalReplayKiB', 32);
  return Math.max(1, kib) * 1024;
}

export async function openAgentDeploymentTerminal(
  serverUrl: string,
  namespace: string,
  name: string,
): Promise<void> {
  const credential = await findCredential(serverUrl);
  if (!credential) {
    void vscode.window.showErrorMessage(`No credential found for ${serverUrl}. Add one in the Patapsco Remote settings panel.`);
    return;
  }

  const client = new AgentDeploymentClient(serverUrl, credential, namespace, name);
  const driver = new AgentTerminalDriver(client, `${namespace}/${name}`);
  const terminal = vscode.window.createTerminal({
    name: `Agent: ${name}`,
    pty: driver,
  });
  terminal.show();
  info(`Opened agent terminal for ${namespace}/${name} on ${serverUrl}`);
}

/**
 * Bridges a WebSocket pty-bridge connection to a VS Code Pseudoterminal.
 * Reconnects on transient failure once per session to ride out OTP
 * expiry between Open and the first byte (the cached OTP from `mintOTP`
 * has a 5-second pre-expiry grace, but if the user opens the terminal
 * and walks away before the first byte we re-mint).
 */
class AgentTerminalDriver implements vscode.Pseudoterminal {
  private writeEmitter = new vscode.EventEmitter<string>();
  private closeEmitter = new vscode.EventEmitter<number | void>();
  readonly onDidWrite = this.writeEmitter.event;
  readonly onDidClose = this.closeEmitter.event;

  private ws: WebSocket | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private resizeTimer: ReturnType<typeof setTimeout> | undefined;
  private cols = 80;
  private rows = 24;
  private closed = false;
  // Decodes PTY bytes as UTF-8, buffering any partial multibyte sequence
  // split across WebSocket frames so it isn't rendered as mojibake.
  private readonly decoder = new StringDecoder('utf8');

  constructor(private readonly client: AgentDeploymentClient, private readonly label: string) {}

  async open(initialDimensions: vscode.TerminalDimensions | undefined): Promise<void> {
    if (initialDimensions) {
      this.cols = initialDimensions.columns;
      this.rows = initialDimensions.rows;
    }
    this.writeEmitter.fire(`\x1b[2mConnecting to agent ${this.label}…\x1b[0m\r\n`);
    try {
      await this.connect();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logError(`Failed to open agent terminal for ${this.label}`, err);
      this.writeEmitter.fire(`\r\n\x1b[31mFailed to connect: ${msg}\x1b[0m\r\n`);
      this.closeEmitter.fire(1);
    }
  }

  close(): void {
    this.closed = true;
    this.stopPing();
    if (this.resizeTimer) { clearTimeout(this.resizeTimer); this.resizeTimer = undefined; }
    if (this.ws) {
      try { this.ws.close(); } catch { /* ignore */ }
    }
  }

  // Keepalive: the pty-bridge idles the connection out (~60s) without traffic,
  // so send a control ping every 30s like the platform terminal does.
  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        try { this.ws.send(JSON.stringify({ type: 'ping' })); } catch { /* */ }
      }
    }, 30_000);
  }
  private stopPing(): void {
    if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = undefined; }
  }

  handleInput(data: string): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    // Binary frame for raw PTY bytes — matches pty-bridge's contract.
    this.ws.send(Buffer.from(data, 'utf8'));
  }

  setDimensions(dimensions: vscode.TerminalDimensions): void {
    this.cols = dimensions.columns;
    this.rows = dimensions.rows;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    // Debounce: while the user is actively dragging, keep re-arming the timer;
    // it fires once the size settles, sending a single resize. (The initial
    // size is still sent immediately from the WS 'open' handler.)
    if (this.resizeTimer) clearTimeout(this.resizeTimer);
    this.resizeTimer = setTimeout(() => { this.resizeTimer = undefined; this.sendResize(); }, RESIZE_DEBOUNCE_MS);
  }

  private sendResize(): void {
    if (!this.ws) return;
    try {
      this.ws.send(JSON.stringify({ type: 'resize', cols: this.cols, rows: this.rows }));
    } catch (err) {
      warn(`Resize send failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async connect(): Promise<void> {
    const otp = await this.client.mintTerminalOTP();
    const url = this.client.terminalConnectUrl(otp, terminalReplayBytes());
    debug(`Opening agent terminal WS: ${url}`);

    // Unified tunnel auth: PAT in the headers authenticates the principal, OTP
    // rides in `?t=` (already on the url). Both are required on the upgrade.
    const ws = new WebSocket(url, await this.client.wsOptions());
    ws.binaryType = 'nodebuffer';
    this.ws = ws;

    return new Promise((resolve, reject) => {
      let settled = false;

      ws.on('open', () => {
        info(`Agent terminal connected: ${this.label}`);
        this.writeEmitter.fire('\r\n');
        // Push the current dimensions so the in-pod shell paints at the
        // right size on first prompt.
        this.sendResize();
        this.startPing();
        settled = true;
        resolve();
      });

      ws.on('message', (data) => {
        // PTY bytes are UTF-8. Decode through `decoder` (not `.toString`) so a
        // multibyte char split across frames is held until complete — ASCII
        // control/escape sequences pass through unchanged.
        if (Buffer.isBuffer(data)) {
          this.writeEmitter.fire(this.decoder.write(data));
        } else if (Array.isArray(data)) {
          for (const part of data) {
            this.writeEmitter.fire(this.decoder.write(part));
          }
        } else {
          this.writeEmitter.fire(this.decoder.write(Buffer.from(data as ArrayBuffer)));
        }
      });

      ws.on('close', (code, reason) => {
        this.stopPing();
        const reasonText = Buffer.isBuffer(reason) ? reason.toString('utf8') : String(reason || '');
        info(`Agent terminal closed: ${this.label} code=${code} reason=${reasonText}`);
        if (!this.closed) {
          this.writeEmitter.fire(`\r\n\x1b[2mSession ended (${code}${reasonText ? ` ${reasonText}` : ''})\x1b[0m\r\n`);
        }
        this.closeEmitter.fire(code === 1000 ? 0 : 1);
        if (!settled) {
          settled = true;
          reject(new Error(`WebSocket closed before open: ${code} ${reasonText}`));
        }
      });

      ws.on('error', (err: Error) => {
        logError(`Agent terminal WS error: ${this.label}`, err);
        if (!settled) {
          settled = true;
          reject(err);
        } else {
          this.writeEmitter.fire(`\r\n\x1b[31mWebSocket error: ${err.message}\x1b[0m\r\n`);
        }
      });
    });
  }
}
