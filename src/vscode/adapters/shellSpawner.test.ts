import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { ExitStatus, SpawnedProcess } from '../../core/acp/localAccess.js';

const terminals: Array<{ sent: string[]; disposed: boolean }> = [];
let integrated = true;
const closeListeners: Array<(t: unknown) => void> = [];

vi.mock('vscode', () => {
  const uri = (path: string) => ({ path, with: (c: { path: string }) => uri(c.path) });
  return {
    window: {
      onDidCloseTerminal: (cb: (t: unknown) => void) => { closeListeners.push(cb); return { dispose() {} }; },
      onDidChangeTerminalShellIntegration: () => ({ dispose() {} }),
      createTerminal: () => {
        const procs: ReturnType<typeof spawn>[] = [];
        const t = {
          sent: [] as string[], disposed: false,
          shellIntegration: integrated ? { executeCommand: (line: string) => t.sendText(line) } : undefined,
          sendText(line: string) { t.sent.push(line); procs.push(spawn('sh', ['-c', line], { stdio: 'ignore', detached: true })); },
          dispose() {
            t.disposed = true;
            for (const p of procs) try { process.kill(-p.pid!, 'SIGHUP'); } catch { /* gone */ }
            for (const cb of closeListeners) cb(t);
          },
        };
        terminals.push(t);
        return t;
      },
    },
    workspace: {
      fs: {
        readFile: async (u: { path: string }) => new Uint8Array(await fs.readFile(u.path)),
        stat: async (u: { path: string }) => ({ size: (await fs.stat(u.path)).size }),
        delete: async (u: { path: string }) => fs.rm(u.path),
      },
    },
    Uri: { file: uri },
  };
});


const { shellSpawner } = await import('./shellSpawner.js');

function run(label: string, script: string): { proc: SpawnedProcess; out: () => string; exit: Promise<ExitStatus> } {
  const roots = [{ path: '/tmp', uri: { path: '/tmp', with: (c: { path: string }) => ({ path: c.path }) } }];
  const proc = shellSpawner(label, roots as never).spawn({ command: 'sh', args: ['-c', script], cwd: '/tmp' });
  let text = '';
  proc.onData((c) => { text += c; });
  const exit = new Promise<ExitStatus>((resolve) => proc.onExit(resolve));
  return { proc, out: () => text, exit };
}

describe('shellSpawner', () => {
  it('reads the output and the exit code from the files beside the command', async () => {
    const r = run('a', 'echo one; printf "10%%\\r100%%\\n"; exit 4');
    expect(await r.exit).toEqual({ exitCode: 4, signal: null });
    expect(r.out()).toBe('one\n100%\n');
    r.proc.release();
  });

  it('ends with the command, though a detached child still holds its output', async () => {
    const started = Date.now();
    const r = run('b', '(sleep 3 &); echo done');
    await r.exit;
    expect(Date.now() - started).toBeLessThan(2500);
    expect(r.out()).toBe('done\n');
  });

  it('hands a finished command\'s terminal to the next one', async () => {
    const before = terminals.length;
    for (let i = 0; i < 4; i++) {
      const r = run('c', `echo ${i}`);
      await r.exit;
      await new Promise((res) => setTimeout(res, 1200));
    }
    expect(terminals.length - before).toBe(1);
  });

  it('types the line itself into a terminal with no shell integration', async () => {
    integrated = false;
    const r = run('e', 'echo plain');
    expect(await r.exit).toEqual({ exitCode: 0, signal: null });
    expect(r.out()).toBe('plain\n');
    await new Promise((res) => setTimeout(res, 1200));
    const started = Date.now();
    await run('e', 'true').exit;
    expect(Date.now() - started).toBeLessThan(2000);
    integrated = true;
  });

  it('refuses an eleventh command while ten run, and says why', async () => {
    const busy = Array.from({ length: 10 }, () => run('f', 'sleep 20'));
    await new Promise((res) => setTimeout(res, 800));
    const r = run('f', 'echo late');
    expect((await r.exit).exitCode).toBe(127);
    expect(r.out()).toMatch(/10 commands are already running/);
    for (const b of busy) b.proc.kill();
  });

  it('closes the terminal of a command that is killed', async () => {
    const r = run('d', 'sleep 30');
    await new Promise((res) => setTimeout(res, 500));
    r.proc.kill();
    expect(await r.exit).toEqual({ exitCode: null, signal: 'SIGKILL' });
    expect(terminals[terminals.length - 1].disposed).toBe(true);
  });
}, 20_000);
