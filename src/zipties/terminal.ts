import * as vscode from 'vscode';
import WebSocket from 'ws';
import { debug } from '../log.js';
import type { ZipTiesClient } from './api.js';

/**
 * The agent's own terminal, exactly where the web UI's Computer tab gets it (19 §8): the ticketed
 * `/sessions/{id}/terminal` socket, binary frames byte-for-byte, text frames pty-bridge's control messages.
 */
export async function openAgentTerminal(
  api: ZipTiesClient,
  sessionId: string,
  label: string,
): Promise<vscode.Terminal> {
  const terminal = vscode.window.createTerminal({ name: `Agent: ${label}`, pty: new ZtPty(api, sessionId) });
  terminal.show();
  return terminal;
}

class ZtPty implements vscode.Pseudoterminal {
  private readonly writeEmitter = new vscode.EventEmitter<string>();
  private readonly closeEmitter = new vscode.EventEmitter<number>();
  private ws?: WebSocket;
  private closed = false;
  private readonly decoder = new TextDecoder();

  readonly onDidWrite = this.writeEmitter.event;
  readonly onDidClose = this.closeEmitter.event;

  constructor(private readonly api: ZipTiesClient, private readonly sessionId: string) {}

  async open(dim: vscode.TerminalDimensions): Promise<void> {
    let sock: Awaited<ReturnType<ZipTiesClient['socket']>>;
    try {
      sock = await this.api.socket(`/sessions/${encodeURIComponent(this.sessionId)}/terminal`);
    } catch (err) {
      this.fail(`could not reach the terminal: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    if (this.closed) return;
    const ws = new WebSocket(sock.url, { headers: sock.headers, ...sock.tls });
    this.ws = ws;
    ws.on('open', () => this.resize(dim.columns, dim.rows));
    ws.on('message', (data: WebSocket.RawData, isBinary: boolean) => {
      if (isBinary) { this.writeEmitter.fire(this.decoder.decode(Buffer.from(data as Buffer), { stream: true })); return; }
      const text = String(data);
      let msg: { type?: string; message?: string } | undefined;
      try { msg = JSON.parse(text) as { type?: string; message?: string }; } catch { return; }
      if (msg?.type === 'exit') this.done(0);
      else if (msg?.type === 'error') this.fail(msg.message || 'the terminal could not start');
    });
    ws.on('close', (code, reason) => {
      if (this.closed) return;
      if (code !== 1000 && code !== 1005 && code !== 1006 && reason?.length) {
        void vscode.window.showWarningMessage(`Agent terminal closed (${code}): ${String(reason)}`);
      }
      this.done(code === 1000 ? 0 : 1);
    });
    ws.on('error', (err) => this.fail(err.message));
  }

  setDimensions(dim: vscode.TerminalDimensions): void {
    this.resize(dim.columns, dim.rows);
  }

  handleInput(data: string): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(Buffer.from(data, 'utf8'));
  }

  close(): void {
    this.done(0);
  }

  private resize(cols: number, rows: number): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'resize', cols, rows }));
    }
  }

  private fail(message: string): void {
    void vscode.window.showErrorMessage(`Agent terminal: ${message}`);
    this.writeEmitter.fire(`\r\n\x1b[31m${message}\x1b[0m\r\n`);
    this.done(1);
  }

  private done(code: number): void {
    if (this.closed) return;
    this.closed = true;
    try { this.ws?.close(1000, 'closed'); } catch { /* already gone */ }
    debug(`agent terminal ${this.sessionId} closed (${code})`);
    this.closeEmitter.fire(code);
  }
}
