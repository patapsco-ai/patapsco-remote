import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { stripAnsi, type ExitStatus, type ProcessSpawner, type SpawnSpec, type SpawnedProcess } from '../../core/acp/localAccess.js';
import { trackedLine } from '../../core/shellLine.js';
import type { WorkspaceRoot } from './localAccess.js';

const INTEGRATION_WAIT_MS = 5_000;
const START_TIMEOUT_MS = 20_000;
const MAX_IDLE = 2;
const MAX_TERMINALS = 10;
const LIVE_READ_LIMIT = 8 * 1024 * 1024;

interface Slot {
  terminal: vscode.Terminal;
  state: 'idle' | 'running' | 'draining';
  since: number;
  used?: boolean;
}

/** docs/terminals.md */
const pools = new Map<string, Slot[]>();

vscode.window.onDidCloseTerminal((closed) => {
  for (const [key, slots] of pools) pools.set(key, slots.filter((s) => s.terminal !== closed));
});

function pool(key: string): Slot[] {
  let slots = pools.get(key);
  if (!slots) pools.set(key, slots = []);
  return slots;
}

function acquire(key: string, name: string, fresh: boolean): Slot | undefined {
  const slots = pool(key);
  const free = fresh ? undefined : slots.find((s) => s.state === 'idle');
  if (free) { free.state = 'running'; free.since = Date.now(); return free; }
  if (slots.length >= MAX_TERMINALS) {
    const spare = slots.find((s) => s.state === 'idle') ?? slots.filter((s) => s.state === 'draining').sort((a, b) => a.since - b.since)[0];
    if (!spare) return undefined;
    drop(key, spare);
  }
  const slot: Slot = { terminal: vscode.window.createTerminal({ name, isTransient: true }), state: 'running', since: Date.now() };
  pool(key).push(slot);
  return slot;
}

function giveBack(key: string, slot: Slot): void {
  slot.state = 'idle';
  const idle = pool(key).filter((s) => s.state === 'idle');
  for (const extra of idle.slice(0, Math.max(0, idle.length - MAX_IDLE))) {
    extra.terminal.dispose();
    pools.set(key, pool(key).filter((s) => s !== extra));
  }
}

function drop(key: string, slot: Slot): void {
  slot.terminal.dispose();
  pools.set(key, pool(key).filter((s) => s !== slot));
}

function integrationOf(terminal: vscode.Terminal): Promise<vscode.TerminalShellIntegration | undefined> {
  if (terminal.shellIntegration) return Promise.resolve(terminal.shellIntegration);
  return new Promise((resolve) => {
    const timer = setTimeout(() => { sub.dispose(); resolve(undefined); }, INTEGRATION_WAIT_MS);
    const sub = vscode.window.onDidChangeTerminalShellIntegration((e) => {
      if (e.terminal !== terminal) return;
      clearTimeout(timer);
      sub.dispose();
      resolve(e.shellIntegration);
    });
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function bytesOf(uri: vscode.Uri): Promise<Uint8Array | undefined> {
  try { return await vscode.workspace.fs.readFile(uri); } catch { return undefined; }
}

async function sizeOf(uri: vscode.Uri): Promise<number | undefined> {
  try { return (await vscode.workspace.fs.stat(uri)).size; } catch { return undefined; }
}

// `child_process` would run on the UI side, not in the dev container or SSH host the files are on. The end and the
// output come from files beside the command, never from shell-integration markers (docs/terminals.md).
class ShellProcess implements SpawnedProcess {
  private readonly dataCbs: Array<(chunk: string) => void> = [];
  private readonly exitCbs: Array<(e: ExitStatus) => void> = [];
  private readonly decoder = new TextDecoder();
  private readonly stem = '/tmp/zt-term-' + randomBytes(6).toString('hex');
  private slot?: Slot;
  private read = 0;
  private done = false;
  private killed = false;

  constructor(private readonly key: string, private readonly spec: SpawnSpec, private readonly roots: WorkspaceRoot[]) {
    void Promise.resolve().then(() => this.run()).catch((e) => this.fail(`the editor could not run the command: ${e instanceof Error ? e.message : String(e)}`));
  }

  onData(cb: (chunk: string) => void): void { this.dataCbs.push(cb); }
  onExit(cb: (e: ExitStatus) => void): void { this.exitCbs.push(cb); }

  kill(): void {
    if (this.done) return;
    this.killed = true;
    if (this.slot) drop(this.key, this.slot);
    this.slot = undefined;
    this.finish({ exitCode: null, signal: 'SIGKILL' });
    void this.cleanup();
  }

  release(): void { /* a finished command already handed its terminal back */ }

  private file(ext: string): vscode.Uri {
    return this.roots[0].uri.with({ path: this.stem + ext });
  }

  private async run(): Promise<void> {
    const name = 'Agent: ' + this.key;
    for (const fresh of [false, true]) {
      const slot = acquire(this.key, name, fresh);
      if (!slot) {
        this.fail(`${MAX_TERMINALS} commands are already running in this window's agent terminals; `
          + 'stop a background job (job stop) or wait for one before starting another');
        return;
      }
      this.slot = slot;
      const integration = slot.used ? slot.terminal.shellIntegration : await integrationOf(slot.terminal);
      slot.used = true;
      if (this.killed) return;
      const line = trackedLine(this.spec, this.stem);
      if (integration) integration.executeCommand(line);
      else slot.terminal.sendText(line, true);
      if (await this.started()) return this.follow(slot);
      if (this.killed) return;
      drop(this.key, slot);
      this.slot = undefined;
    }
    const open = pool(this.key).length;
    this.fail(`the editor's terminal never started the command within ${START_TIMEOUT_MS / 1000}s, twice `
      + `(${open} agent terminal(s) open in that window); the shell may be stuck in its startup files`);
  }

  private async started(): Promise<boolean> {
    const deadline = Date.now() + START_TIMEOUT_MS;
    while (Date.now() < deadline && !this.killed) {
      if (await sizeOf(this.file('.log')) !== undefined) return true;
      await sleep(150);
    }
    return false;
  }

  private async follow(slot: Slot): Promise<void> {
    let wait = 100;
    while (!this.killed) {
      const grew = await this.pull();
      const code = await bytesOf(this.file('.exit'));
      if (code) {
        await sleep(150);
        await this.pull(true);
        const n = Number.parseInt(new TextDecoder().decode(code).trim(), 10);
        slot.state = 'draining';
        slot.since = Date.now();
        this.finish({ exitCode: Number.isFinite(n) ? n : null, signal: null });
        break;
      }
      if (!pool(this.key).includes(slot)) {
        this.push('\n[the terminal was closed before the command ended]\n');
        this.finish({ exitCode: null, signal: 'SIGHUP' });
        return;
      }
      wait = grew ? 100 : Math.min(1000, wait * 2);
      await sleep(wait);
    }
    while (!this.killed && pool(this.key).includes(slot)) {
      if (await sizeOf(this.file('.idle')) !== undefined) {
        giveBack(this.key, slot);
        break;
      }
      await sleep(1000);
    }
    this.slot = undefined;
    await this.cleanup();
  }

  private async pull(final = false): Promise<boolean> {
    const size = await sizeOf(this.file('.log'));
    if (size === undefined || size <= this.read || (!final && size > LIVE_READ_LIMIT)) return false;
    const bytes = await bytesOf(this.file('.log'));
    if (!bytes || bytes.byteLength <= this.read) return false;
    const fresh = bytes.subarray(this.read);
    this.read = bytes.byteLength;
    this.push(stripAnsi(this.decoder.decode(fresh, { stream: !final })));
    return true;
  }

  private async cleanup(): Promise<void> {
    for (const ext of ['.log', '.exit', '.idle', '.code']) {
      try { await vscode.workspace.fs.delete(this.file(ext)); } catch { /* already gone */ }
    }
  }

  private fail(message: string): void {
    this.push(message + '\n');
    this.finish({ exitCode: 127, signal: null });
  }

  private push(text: string): void {
    if (!text) return;
    for (const cb of this.dataCbs) cb(text);
  }

  private finish(status: ExitStatus): void {
    if (this.done) return;
    this.done = true;
    for (const cb of this.exitCbs) cb(status);
  }
}

export function shellSpawner(agentLabel: string, roots: WorkspaceRoot[]): ProcessSpawner {
  return { spawn: (spec) => new ShellProcess(agentLabel, spec, roots) };
}
