import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as net from 'node:net';

export interface HostState {
  pid: number;
  version: string;
  /** The first 12 hex of the binary's sha256 (`host.json`, `hello`). */
  build?: string;
  port: number;
  token: string;
}

const START_TIMEOUT_MS = 10_000;
const RETIRE_TIMEOUT_MS = 5_000;

function run(bin: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: 10_000, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${bin} ${args.join(' ')}: ${stderr.trim() || err.message}`));
      else resolve(stdout.trim());
    });
  });
}

/** `zip-ties-client 0.1.0` → `0.1.0`. */
export async function binaryVersion(bin: string): Promise<string> {
  const out = await run(bin, ['version']);
  return out.split(/\s+/).pop() ?? out;
}

export async function binaryBuild(bin: string): Promise<string> {
  return createHash('sha256').update(await fs.readFile(bin)).digest('hex').slice(0, 12);
}

export function statePath(bin: string): Promise<string> {
  return run(bin, ['host', '--where']);
}

export async function readState(file: string): Promise<HostState | undefined> {
  try {
    const s = JSON.parse(await fs.readFile(file, 'utf8')) as Partial<HostState>;
    if (typeof s.pid !== 'number' || typeof s.port !== 'number' || typeof s.token !== 'string') return undefined;
    return { pid: s.pid, port: s.port, token: s.token, version: String(s.version ?? ''), build: typeof s.build === 'string' ? s.build : undefined };
  } catch {
    return undefined;
  }
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function listening(port: number, timeoutMs = 2000): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port });
    const done = (ok: boolean): void => { sock.destroy(); resolve(ok); };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

/** Another build's host would keep this window's chats open and fight the new one for them: it goes first. */
async function retire(old: HostState, log?: (line: string) => void): Promise<void> {
  log?.(`stopping zip-ties-client host ${old.version} ${old.build ?? ''} (pid ${old.pid}) for this build`);
  try {
    process.kill(old.pid, 'SIGTERM');
  } catch {
    return;
  }
  const deadline = Date.now() + RETIRE_TIMEOUT_MS;
  while (alive(old.pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
  if (alive(old.pid)) log?.(`zip-ties-client host pid ${old.pid} is still running after ${RETIRE_TIMEOUT_MS / 1000}s`);
}

/** A running host of this binary's version, or a new one started detached so it outlives the window. */
export async function ensureHost(bin: string, log?: (line: string) => void): Promise<HostState> {
  const [where, version, build] = await Promise.all([statePath(bin), binaryVersion(bin), binaryBuild(bin)]);
  const have = await readState(where);
  if (have && have.version === version && have.build === build && alive(have.pid) && await listening(have.port)) return have;
  if (have && alive(have.pid)) await retire(have, log);
  const child = spawn(bin, ['host'], { detached: true, stdio: 'ignore', windowsHide: true });
  let exited: string | undefined;
  child.once('exit', (code, signal) => { exited = `exited with ${signal ?? code}`; });
  child.once('error', (err) => { exited = err.message; });
  child.unref();
  log?.(`started zip-ties-client host ${version} (pid ${child.pid ?? '?'})`);
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
    const st = await readState(where);
    if (st && st.pid === child.pid) return st;
    if (exited) throw new Error(`zip-ties-client host ${exited} before it was listening`);
  }
  throw new Error(`zip-ties-client host did not write ${where} within ${START_TIMEOUT_MS / 1000}s`);
}
