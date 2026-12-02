import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { alive, ensureHost, readState } from './launcher.js';

/** A stand-in binary: `version`, `host --where`, and `host`, which listens and writes the state file like the real one. */
async function fakeBinary(dir: string, version: string, mark = ''): Promise<string> {
  const state = path.join(dir, 'host.json');
  const bin = path.join(dir, 'zip-ties-client');
  await fs.writeFile(bin, `#!/usr/bin/env node
// ${mark}
const [cmd, sub] = process.argv.slice(2);
if (cmd === 'version') { console.log('zip-ties-client ${version}'); process.exit(0); }
if (cmd === 'host' && sub === '--where') { console.log(${JSON.stringify(state)}); process.exit(0); }
const srv = require('net').createServer(() => {}).listen(0, '127.0.0.1', () => {
  require('fs').writeFileSync(${JSON.stringify(state)}, JSON.stringify({ pid: process.pid, version: '${version}', build: require('crypto').createHash('sha256').update(require('fs').readFileSync(__filename)).digest('hex').slice(0, 12), port: srv.address().port, token: 't-' + process.pid }));
});
setTimeout(() => process.exit(0), 20000);
`, { mode: 0o755 });
  return bin;
}

const started: number[] = [];
afterEach(() => { for (const pid of started.splice(0)) { try { process.kill(pid); } catch { /* gone */ } } });

describe('ensureHost', () => {
  it('starts a host detached, then reuses it; another version or build stops the old one and starts another', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ztc-host-'));
    const bin = await fakeBinary(dir, '0.1.0');
    const first = await ensureHost(bin);
    started.push(first.pid);
    expect(alive(first.pid)).toBe(true);
    expect(first.token).toBe(`t-${first.pid}`);
    expect(await ensureHost(bin)).toEqual(first);

    const newer = await fakeBinary(dir, '0.2.0');
    const second = await ensureHost(newer);
    started.push(second.pid);
    expect(second.pid).not.toBe(first.pid);
    expect(second.version).toBe('0.2.0');

    const rebuilt = await fakeBinary(dir, '0.2.0', 'another build');
    const third = await ensureHost(rebuilt);
    started.push(third.pid);
    expect(third.pid).not.toBe(second.pid);
    expect(alive(first.pid)).toBe(false);
    expect(alive(second.pid)).toBe(false);
  }, 30_000);

  it('reads only a whole state file', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ztc-host-'));
    await fs.writeFile(path.join(dir, 'a.json'), '{"pid": 1}');
    expect(await readState(path.join(dir, 'a.json'))).toBeUndefined();
    expect(await readState(path.join(dir, 'missing.json'))).toBeUndefined();
  });
});
