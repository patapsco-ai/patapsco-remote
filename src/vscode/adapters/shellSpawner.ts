import * as vscode from 'vscode';
import { stripAnsi, type ExitStatus, type ProcessSpawner, type SpawnSpec, type SpawnedProcess } from '../../core/acp/localAccess.js';
import type { WorkspaceRoot } from './localAccess.js';
import { toUri } from './workspaceFiles.js';

const INTEGRATION_TIMEOUT_MS = 10_000;

interface Slot {
  terminal: vscode.Terminal;
  cwd: string;
}

/**
 * One terminal per agent, handed back after each command. An agent runs many
 * commands per turn and VS Code never reaps terminals, so anything keyed finer
 * than this - per command, or per working directory - buries the developer's
 * own terminals under a pile of ours.
 */
const idle = new Map<string, Slot>();

vscode.window.onDidCloseTerminal((closed) => {
  for (const [key, slot] of idle) if (slot.terminal === closed) idle.delete(key);
});

function acquire(key: string, name: string, cwd: vscode.Uri, cwdPath: string): Slot {
  const free = idle.get(key);
  if (free) { idle.delete(key); return free; }
  return { terminal: vscode.window.createTerminal({ name, cwd, isTransient: true }), cwd: cwdPath };
}

function recycle(key: string, slot: Slot, reusable: boolean): void {
  if (!reusable || idle.has(key)) { slot.terminal.dispose(); return; }
  idle.set(key, slot);
}

function waitForShellIntegration(terminal: vscode.Terminal): Promise<vscode.TerminalShellIntegration | undefined> {
  if (terminal.shellIntegration) return Promise.resolve(terminal.shellIntegration);
  return new Promise((resolve) => {
    const timer = setTimeout(() => { sub.dispose(); resolve(undefined); }, INTEGRATION_TIMEOUT_MS);
    const sub = vscode.window.onDidChangeTerminalShellIntegration((e) => {
      if (e.terminal !== terminal) return;
      clearTimeout(timer);
      sub.dispose();
      resolve(e.shellIntegration);
    });
  });
}

function endOf(execution: vscode.TerminalShellExecution): Promise<number | undefined> {
  return new Promise((resolve) => {
    const sub = vscode.window.onDidEndTerminalShellExecution((e) => {
      if (e.execution !== execution) return;
      sub.dispose();
      resolve(e.exitCode);
    });
  });
}

function envPairs(env: Record<string, string> | undefined): string[] {
  return Object.entries(env ?? {}).map(([name, value]) => name + '=' + value);
}

/**
 * Runs the command in the window's own terminal, so it lands wherever the
 * developer's files are - a dev container, an SSH host, or this machine.
 * `child_process` would instead run wherever the extension host happens to be.
 */
class ShellProcess implements SpawnedProcess {
  private readonly dataCbs: Array<(chunk: string) => void> = [];
  private readonly exitCbs: Array<(e: ExitStatus) => void> = [];
  private readonly subs: vscode.Disposable[] = [];
  private slot?: Slot;
  private done = false;
  private released = false;

  constructor(private readonly label: string, private readonly spec: SpawnSpec, roots: WorkspaceRoot[]) {
    void this.run(roots);
  }

  onData(cb: (chunk: string) => void): void { this.dataCbs.push(cb); }
  onExit(cb: (e: ExitStatus) => void): void { this.exitCbs.push(cb); }

  kill(): void {
    if (this.done) return;
    this.slot?.terminal.dispose();
    this.slot = undefined;
    this.finish({ exitCode: null, signal: 'SIGKILL' });
  }

  release(): void {
    if (this.released) return;
    this.released = true;
    const slot = this.slot;
    this.slot = undefined;
    // A shell still running the command cannot be handed to the next one.
    if (slot) recycle(this.label, slot, this.done);
    for (const sub of this.subs) sub.dispose();
  }

  private async run(roots: WorkspaceRoot[]): Promise<void> {
    const slot = acquire(this.label, 'Agent: ' + this.label, toUri(roots, this.spec.cwd), this.spec.cwd);
    this.slot = slot;

    const integration = await waitForShellIntegration(slot.terminal);
    if (this.done || this.released) return;
    if (!integration) {
      this.push('no shell integration after ' + (INTEGRATION_TIMEOUT_MS / 1000) + 's, so the command was not run - enable terminal.integrated.shellIntegration.enabled' + String.fromCharCode(10));
      this.finish({ exitCode: 127, signal: null });
      return;
    }

    // Reusing one terminal means moving it, rather than opening one per directory.
    if (slot.cwd !== this.spec.cwd) {
      const moved = await endOf(integration.executeCommand('cd', [this.spec.cwd]));
      if (this.done || this.released) return;
      if (moved !== 0) {
        this.push('cannot enter ' + this.spec.cwd + String.fromCharCode(10));
        this.finish({ exitCode: moved ?? 1, signal: null });
        return;
      }
      slot.cwd = this.spec.cwd;
    }

    const pairs = envPairs(this.spec.env);
    const execution = pairs.length
      ? integration.executeCommand('env', [...pairs, this.spec.command, ...this.spec.args])
      : integration.executeCommand(this.spec.command, this.spec.args);
    this.subs.push(vscode.window.onDidEndTerminalShellExecution((e) => {
      if (e.execution !== execution) return;
      this.finish({ exitCode: e.exitCode ?? null, signal: null });
    }));
    for await (const chunk of execution.read()) this.push(stripAnsi(chunk));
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
