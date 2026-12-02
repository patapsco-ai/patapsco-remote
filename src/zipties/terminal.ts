import * as vscode from 'vscode';
import { debug } from '../log.js';
import type { ZipTiesClient } from './api.js';
import { hostSocket, hostTransport, type HostDuplex } from './hostTransport.js';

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
  private relay?: HostDuplex;
  private closed = false;
  private readonly decoder = new TextDecoder();

  readonly onDidWrite = this.writeEmitter.event;
  readonly onDidClose = this.closeEmitter.event;

  constructor(private readonly api: ZipTiesClient, private readonly sessionId: string) {}

  async open(dim: vscode.TerminalDimensions): Promise<void> {
    const host = hostTransport();
    if (!host) { this.fail('zip-ties-client is not running'); return; }
    try {
      this.relay = await hostSocket(host, this.api.serverUrl, `/sessions/${encodeURIComponent(this.sessionId)}/terminal`);
    } catch (err) {
      this.fail(`could not reach the terminal: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    if (this.closed) { this.relay.close(); return; }
    this.relay.onMessage((data, binary) => {
      if (binary) { this.writeEmitter.fire(this.decoder.decode(data as Buffer, { stream: true })); return; }
      let msg: { type?: string; message?: string } | undefined;
      try { msg = JSON.parse(String(data)) as { type?: string; message?: string }; } catch { return; }
      if (msg?.type === 'exit') this.done(0);
      else if (msg?.type === 'error') this.fail(msg.message || 'the terminal could not start');
    });
    this.relay.onClose((code, reason) => {
      if (this.closed) return;
      if (code !== 1000 && code !== 1005 && code !== 1006 && reason) void vscode.window.showWarningMessage(`Agent terminal closed (${code}): ${reason}`);
      this.done(code === 1000 ? 0 : 1);
    });
    this.resize(dim.columns, dim.rows);
  }

  setDimensions(dim: vscode.TerminalDimensions): void {
    this.resize(dim.columns, dim.rows);
  }

  handleInput(data: string): void {
    this.relay?.send(Buffer.from(data, 'utf8'));
  }

  close(): void {
    this.done(0);
  }

  private resize(cols: number, rows: number): void {
    this.relay?.send(JSON.stringify({ type: 'resize', cols, rows }));
  }

  private fail(message: string): void {
    void vscode.window.showErrorMessage(`Agent terminal: ${message}`);
    this.writeEmitter.fire(`\r\n\x1b[31m${message}\x1b[0m\r\n`);
    this.done(1);
  }

  private done(code: number): void {
    if (this.closed) return;
    this.closed = true;
    this.relay?.close();
    debug(`agent terminal ${this.sessionId} closed (${code})`);
    this.closeEmitter.fire(code);
  }
}
