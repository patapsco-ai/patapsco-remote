import { createHash } from 'node:crypto';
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
  readBytes?(absolutePath: string): Promise<Uint8Array>;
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

/** PUT `body` to a path on the zip-ties API (`/api/v1/…`) with `headers`; false when it did not take it. */
export type FileUploader = (apiPath: string, headers: Record<string, string>, body: Uint8Array) => Promise<boolean>;

export interface LocalAccess {
  roots: string[];
  gate: ConsentGate;
  files?: LocalFiles;
  write?: boolean;
  spawner?: ProcessSpawner;
  upload?: FileUploader;
  host?: { remote: string; hostname?: string };
}

const DENIED = -32000;
const DEFAULT_OUTPUT_LIMIT = 1024 * 1024;
const KEEP_FINISHED = 32;
/** zip-ties 16 §10, docs/rfd/acp-send-file.md: ACP's fs is text only; zip-ties asks for a whole file this way. */
export const SEND_FILE = '_zipties/fs/send_file';
export const SEND_FILE_CHUNK = '_zipties/fs/send_file_chunk';
const DEFAULT_CHUNK = 1024 * 1024;
const MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.pdf': 'application/pdf',
};

interface SendFileParams {
  path?: string;
  fileId?: string;
  chunkSize?: number;
  maxSize?: number | null;
  upload?: { method?: string; path?: string; headers?: Record<string, string> };
}

export function clientCapabilitiesFor(access?: LocalAccess, forms = false): ClientCapabilities {
  // A form question (`elicitation/create`) reaches only clients that declared it; the gateway refuses multi-field
  // ones nobody can show, and converts a choice for everyone else.
  const elicitation = forms ? { elicitation: { form: {} } } : {};
  if (!access?.roots.length) return { fs: {}, terminal: false, ...elicitation };
  const all = {
    ...(access.files?.readBytes ? { 'zip-ties/fs': { sendFile: true } } : {}),
    ...(access.host ? { 'zip-ties/host': access.host } : {}),
  };
  const meta = Object.keys(all).length ? all : undefined;
  return {
    fs: { readTextFile: !!access.files, writeTextFile: !!access.files && access.write !== false },
    terminal: !!access.spawner,
    ...elicitation,
    ...(meta ? { _meta: meta } : {}),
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
    .replace(/\x1b[@-Z\\-_=>78]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/[^\n]*\r(?!\n|$)/g, '')
    .replace(/(^|\n)\r+/g, '$1');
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

  get finished(): boolean { return !!this.exit; }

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
    const finished = [...this.live].filter(([, t]) => t.finished);
    for (const [old, term] of finished.slice(0, Math.max(0, finished.length - KEEP_FINISHED))) {
      term.release();
      this.live.delete(old);
    }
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

  if (caps.fs?.readTextFile && access.files?.readBytes) {
    peer.handle(SEND_FILE, async (params) => {
      const p = (params ?? {}) as SendFileParams;
      const abs = resolveWithin(access.roots, p.path as string);
      await allow({ capability: 'read', path: abs }, `read of ${abs}`);
      const bytes = await access.files!.readBytes!(abs);
      if (p.maxSize && bytes.byteLength > p.maxSize) throw new RpcError(DENIED, `${abs} is ${bytes.byteLength} bytes, over the ${p.maxSize} zip-ties takes`);
      const put = p.upload?.path && access.upload ? await access.upload(p.upload.path, p.upload.headers ?? {}, bytes).catch(() => false) : false;
      if (!put) {
        const n = Math.max(1, p.chunkSize || DEFAULT_CHUNK);
        for (let off = 0; off < bytes.byteLength; off += n) {
          await peer.request(SEND_FILE_CHUNK, { fileId: p.fileId, offset: off, data: Buffer.from(bytes.subarray(off, off + n)).toString('base64') });
        }
      }
      return {
        size: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex'),
        mimeType: MIME[path.extname(abs).toLowerCase()] ?? 'application/octet-stream', name: path.basename(abs),
      };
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
