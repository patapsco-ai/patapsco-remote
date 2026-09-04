import * as path from 'node:path';
import { RpcError, type JsonRpcPeer } from './jsonRpc.js';
import { M, type ClientCapabilities } from './protocol.js';

export type LocalCapability = 'read' | 'write' | 'execute';

export interface ConsentRequest {
  capability: LocalCapability;
  path?: string;
  content?: string;
  command?: string;
  cwd?: string;
}

export interface ConsentGate {
  ask(req: ConsentRequest): Promise<boolean>;
}

export interface LocalFiles {
  read(absolutePath: string): Promise<string>;
  write(absolutePath: string, content: string): Promise<void>;
}

export interface SpawnSpec {
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
}

export interface SpawnedProcess {
  onData(cb: (chunk: string) => void): void;
  onExit(cb: (exit: ExitStatus) => void): void;
  kill(): void;
  /** The agent is done with it. Always called, whether or not the command ran to completion. */
  release(): void;
}

export interface ProcessSpawner {
  spawn(spec: SpawnSpec): SpawnedProcess;
}

export interface ExitStatus {
  exitCode: number | null;
  signal: string | null;
}

export interface LocalAccess {
  roots: string[];
  gate: ConsentGate;
  files?: LocalFiles;
  write?: boolean;
  spawner?: ProcessSpawner;
}

const DENIED = -32000;
const DEFAULT_OUTPUT_LIMIT = 1024 * 1024;

export function clientCapabilitiesFor(access?: LocalAccess): ClientCapabilities {
  if (!access?.roots.length) return { fs: {}, terminal: false };
  return {
    fs: { readTextFile: !!access.files, writeTextFile: !!access.files && access.write !== false },
    terminal: !!access.spawner,
  };
}

export function servesAnything(access?: LocalAccess): boolean {
  const caps = clientCapabilitiesFor(access);
  return !!(caps.fs?.readTextFile || caps.fs?.writeTextFile || caps.terminal);
}

/**
 * Relative paths resolve against the first root, not `process.cwd()`: the cwd
 * sent in `session/new` is the pod's, and the agent may not have one here.
 */
export function resolveWithin(roots: string[], candidate: string): string {
  if (!candidate || typeof candidate !== 'string') {
    throw new RpcError(DENIED, 'no path given');
  }
  if (!roots.length) throw new RpcError(DENIED, 'this window has no workspace folder');
  const abs = path.resolve(roots[0], candidate);
  for (const root of roots) {
    const base = path.resolve(root);
    if (abs === base || abs.startsWith(base + path.sep)) return abs;
  }
  throw new RpcError(DENIED, `${candidate} is outside this window's workspace (${roots.join(', ')})`);
}

export function sliceLines(content: string, line?: number | null, limit?: number | null): string {
  if ((line == null || line <= 1) && limit == null) return content;
  const lines = content.split('\n');
  const from = Math.max(0, (line ?? 1) - 1);
  const to = limit == null ? lines.length : from + Math.max(0, limit);
  return lines.slice(from, to).join('\n');
}

/** The model reads this output, so the shell's redraw escapes are noise. */
export function stripAnsi(text: string): string {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '')
    .replace(/\r\n/g, '\n');
}

function envRecord(env: unknown): Record<string, string> | undefined {
  if (Array.isArray(env)) {
    const out: Record<string, string> = {};
    for (const e of env as Array<{ name?: string; value?: string }>) {
      if (e?.name) out[e.name] = String(e.value ?? '');
    }
    return out;
  }
  if (env && typeof env === 'object') return { ...(env as Record<string, string>) };
  return undefined;
}

// Env pairs are part of what runs (the spawner prefixes `env NAME=value …`),
// so the consented string must carry them: PATH= or LD_PRELOAD= can change
// which binary an otherwise-approved command executes.
function commandLine(command: string, args: string[], env?: Record<string, string>): string {
  const pairs = Object.entries(env ?? {}).map(([name, value]) => `${name}=${value}`);
  return [...pairs, command, ...args].join(' ');
}

class LiveTerminal {
  private buffer = '';
  private dropped = false;
  private exit?: ExitStatus;
  private readonly waiters: Array<(e: ExitStatus) => void> = [];

  constructor(private readonly proc: SpawnedProcess, private readonly limit: number) {
    proc.onData((chunk) => {
      this.buffer += chunk;
      if (this.buffer.length > this.limit) {
        this.buffer = this.buffer.slice(this.buffer.length - this.limit);
        this.dropped = true;
      }
    });
    proc.onExit((status) => {
      if (this.exit) return;
      this.exit = status;
      for (const w of this.waiters.splice(0)) w(status);
    });
  }

  output(): { output: string; truncated: boolean; exitStatus?: ExitStatus } {
    return { output: this.buffer, truncated: this.dropped, ...(this.exit ? { exitStatus: this.exit } : {}) };
  }

  waitForExit(): Promise<ExitStatus> {
    if (this.exit) return Promise.resolve(this.exit);
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  kill(): void {
    if (!this.exit) this.proc.kill();
  }

  release(): void {
    this.kill();
    this.proc.release();
  }
}

export class TerminalRegistry {
  private next = 1;
  private readonly live = new Map<string, LiveTerminal>();

  constructor(private readonly spawner: ProcessSpawner) {}

  create(spec: SpawnSpec, outputByteLimit?: number | null): string {
    const id = `term-${this.next++}`;
    const limit = outputByteLimit && outputByteLimit > 0 ? outputByteLimit : DEFAULT_OUTPUT_LIMIT;
    this.live.set(id, new LiveTerminal(this.spawner.spawn(spec), limit));
    return id;
  }

  get(id: unknown): LiveTerminal {
    const term = typeof id === 'string' ? this.live.get(id) : undefined;
    if (!term) throw new RpcError(DENIED, `no such terminal: ${String(id)}`);
    return term;
  }

  release(id: unknown): void {
    const term = this.get(id);
    term.release();
    this.live.delete(id as string);
  }

  releaseAll(): void {
    for (const term of this.live.values()) term.release();
    this.live.clear();
  }
}

export interface LocalHandlers {
  terminals?: TerminalRegistry;
  dispose(): void;
}

export function registerLocalHandlers(peer: JsonRpcPeer, access: LocalAccess): LocalHandlers {
  const caps = clientCapabilitiesFor(access);
  const terminals = caps.terminal && access.spawner ? new TerminalRegistry(access.spawner) : undefined;

  const allow = async (req: ConsentRequest, what: string): Promise<void> => {
    if (await access.gate.ask(req)) return;
    throw new RpcError(DENIED, `developer denied ${what}`);
  };

  if (caps.fs?.readTextFile) {
    peer.handle(M.readTextFile, async (params) => {
      const p = params as { path?: string; line?: number | null; limit?: number | null };
      const abs = resolveWithin(access.roots, p?.path as string);
      await allow({ capability: 'read', path: abs }, `read of ${abs}`);
      return { content: sliceLines(await access.files!.read(abs), p?.line, p?.limit) };
    });
  }

  if (caps.fs?.writeTextFile) {
    peer.handle(M.writeTextFile, async (params) => {
      const p = params as { path?: string; content?: string };
      const abs = resolveWithin(access.roots, p?.path as string);
      const content = typeof p?.content === 'string' ? p.content : '';
      await allow({ capability: 'write', path: abs, content }, `write to ${abs}`);
      await access.files!.write(abs, content);
      return {};
    });
  }

  if (terminals) {
    peer.handle(M.terminalCreate, async (params) => {
      const p = params as {
        command?: string; args?: string[]; cwd?: string; env?: unknown; outputByteLimit?: number | null;
      };
      if (!p?.command) throw new RpcError(DENIED, 'terminal/create needs a command');
      const cwd = resolveWithin(access.roots, p.cwd || '.');
      const args = Array.isArray(p.args) ? p.args.map(String) : [];
      const env = envRecord(p.env);
      const line = commandLine(p.command, args, env);
      await allow({ capability: 'execute', command: line, cwd }, `running ${line}`);
      return { terminalId: terminals.create({ command: p.command, args, cwd, env }, p.outputByteLimit) };
    });

    peer.handle(M.terminalOutput, (params) => terminals.get((params as { terminalId?: string })?.terminalId).output());
    peer.handle(M.terminalWaitForExit, (params) => terminals.get((params as { terminalId?: string })?.terminalId).waitForExit());
    peer.handle(M.terminalKill, (params) => { terminals.get((params as { terminalId?: string })?.terminalId).kill(); return {}; });
    peer.handle(M.terminalRelease, (params) => { terminals.release((params as { terminalId?: string })?.terminalId); return {}; });
  }

  return { terminals, dispose: () => terminals?.releaseAll() };
}
