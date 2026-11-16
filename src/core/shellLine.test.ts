import { describe, expect, it } from 'vitest';
import { shellLine, shellQuote, trackedLine } from './shellLine.js';

describe('shellLine', () => {
  it('keeps a script one argument', () => {
    expect(shellLine('sh', ['-c', 'sed -n 1p zip-ties.yaml; pwd'])).toBe("sh -c 'sed -n 1p zip-ties.yaml; pwd'");
  });
  it('quotes single quotes and empty arguments', () => {
    expect(shellQuote("a'b; rm -rf /")).toBe("'a'\\''b; rm -rf /'");
    expect(shellQuote('')).toBe("''");
    expect(shellQuote('/workspaces/zip-ties')).toBe('/workspaces/zip-ties');
  });
  it('prefixes env pairs', () => {
    expect(shellLine('make', ['test'], { FOO: 'a b' })).toBe("env 'FOO=a b' make test");
  });
});

describe('trackedLine', () => {
  const run = async (spec: { command: string; args: string[]; cwd: string; env?: Record<string, string> }) => {
    const { execFile } = await import('node:child_process');
    const { mkdtempSync, existsSync, readFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const stem = join(mkdtempSync(join(tmpdir(), 'zt-line-')), 'cmd');
    const started = Date.now();
    execFile('sh', ['-c', trackedLine(spec, stem)]);
    while (!existsSync(stem + '.exit')) await new Promise((r) => setTimeout(r, 20));
    return { stem, ms: Date.now() - started, code: readFileSync(stem + '.exit', 'utf8').trim(), log: () => readFileSync(stem + '.log', 'utf8'), existsSync };
  };

  it('writes the exit code and the output, from the given directory', async () => {
    const r = await run({ command: 'sh', args: ['-c', 'pwd; echo "$PAGER/$GIT_PAGER/$X"; exit 3'], cwd: '/tmp', env: { X: 'y' } });
    expect(r.code).toBe('3');
    await new Promise((res) => setTimeout(res, 100));
    expect(r.log()).toBe('/tmp\ncat/cat/y\n');
  });

  it('says it cannot enter a missing directory', async () => {
    const r = await run({ command: 'true', args: [], cwd: '/nonexistent-zt' });
    expect(r.code).not.toBe('0');
    await new Promise((res) => setTimeout(res, 100));
    expect(r.log()).toMatch(/nonexistent-zt/);
  });

  it('ends when the command does, not when a detached child lets go of the output', async () => {
    const r = await run({ command: 'sh', args: ['-c', '(sleep 2 &); echo done'], cwd: '/tmp' });
    expect(r.code).toBe('0');
    expect(r.ms).toBeLessThan(1500);
    expect(r.existsSync(r.stem + '.idle')).toBe(false);
    await new Promise((res) => setTimeout(res, 2300));
    expect(r.log()).toBe('done\n');
    expect(r.existsSync(r.stem + '.idle')).toBe(true);
  });
});
