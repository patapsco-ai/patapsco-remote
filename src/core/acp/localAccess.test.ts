import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { JsonRpcPeer, type JsonRpcTransport } from './jsonRpc.js';
import {
  clientCapabilitiesFor,
  registerLocalHandlers,
  resolveWithin,
  SEND_FILE,
  SEND_FILE_CHUNK,
  sliceLines,
  stripAnsi,
  type ExitStatus,
  type LocalAccess,
  type ProcessSpawner,
  type SpawnSpec,
  type SpawnedProcess,
} from './localAccess.js';

interface Frame { result?: unknown; error?: { code: number; message: string } }

function serving(access: LocalAccess) {
  let deliver: (payload: string) => void = () => {};
  const waiting = new Map<number, (frame: Frame) => void>();
  const transport: JsonRpcTransport = {
    send: (payload) => {
      const msg = JSON.parse(payload) as Frame & { id: number };
      waiting.get(msg.id)?.(msg);
    },
    onMessage: (cb) => { deliver = cb; },
    onClose: () => {},
    close: () => {},
  };
  const peer = new JsonRpcPeer(transport);
  const handlers = registerLocalHandlers(peer, access);
  let id = 0;
  const call = (method: string, params?: unknown): Promise<Frame> => new Promise((resolve) => {
    const mine = ++id;
    waiting.set(mine, resolve);
    deliver(JSON.stringify({ jsonrpc: '2.0', id: mine, method, params }));
  });
  return { call, handlers };
}

interface FakeProcess extends SpawnedProcess {
  spec: SpawnSpec;
  killed: boolean;
  released: boolean;
  emit(text: string): void;
  finish(status: ExitStatus): void;
}

function fakeSpawner(): ProcessSpawner & { spawned: FakeProcess[] } {
  const spawned: FakeProcess[] = [];
  return {
    spawned,
    spawn(spec) {
      const data: Array<(c: string) => void> = [];
      const exit: Array<(e: ExitStatus) => void> = [];
      const proc: FakeProcess = {
        spec,
        killed: false,
        released: false,
        onData: (cb) => { data.push(cb); },
        onExit: (cb) => { exit.push(cb); },
        kill: () => { proc.killed = true; for (const cb of exit) cb({ exitCode: null, signal: 'SIGTERM' }); },
        release: () => { proc.released = true; },
        emit: (text) => { for (const cb of data) cb(text); },
        finish: (status) => { for (const cb of exit) cb(status); },
      };
      spawned.push(proc);
      return proc;
    },
  };
}

const allow = { ask: () => Promise.resolve(true) };
const deny = { ask: () => Promise.resolve(false) };

function memoryFiles(seed: Record<string, string> = {}) {
  const disk = { ...seed };
  return {
    disk,
    read: (p: string) => Promise.resolve(disk[p] ?? ''),
    write: (p: string, c: string) => { disk[p] = c; return Promise.resolve(); },
  };
}

describe('clientCapabilitiesFor', () => {
  it('advertises nothing without a workspace root', () => {
    expect(clientCapabilitiesFor({ roots: [], gate: allow, files: memoryFiles(), spawner: fakeSpawner() }))
      .toEqual({ fs: {}, terminal: false });
  });

  it('advertises only what is served', () => {
    expect(clientCapabilitiesFor({ roots: ['/w'], gate: allow, files: memoryFiles(), write: false }))
      .toEqual({ fs: { readTextFile: true, writeTextFile: false }, terminal: false });
    expect(clientCapabilitiesFor({ roots: ['/w'], gate: allow, files: memoryFiles(), spawner: fakeSpawner() }))
      .toEqual({ fs: { readTextFile: true, writeTextFile: true }, terminal: true });
  });

  it('advertises nothing when there is no access at all', () => {
    expect(clientCapabilitiesFor(undefined)).toEqual({ fs: {}, terminal: false });
  });

  it('offers form questions only when the host can show one', () => {
    expect(clientCapabilitiesFor(undefined, true)).toEqual({ fs: {}, terminal: false, elicitation: { form: {} } });
    expect(clientCapabilitiesFor({ roots: ['/w'], gate: allow, files: memoryFiles() }, true))
      .toMatchObject({ elicitation: { form: {} } });
  });
});

describe('resolveWithin', () => {
  it('resolves a relative path against the first root', () => {
    expect(resolveWithin(['/w', '/other'], 'src/main.rs')).toBe('/w/src/main.rs');
  });

  it('accepts an absolute path in any root', () => {
    expect(resolveWithin(['/w', '/other'], '/other/a.txt')).toBe('/other/a.txt');
  });

  it('refuses traversal out of every root', () => {
    expect(() => resolveWithin(['/w'], '../etc/passwd')).toThrow(/outside/);
    expect(() => resolveWithin(['/w'], '/etc/passwd')).toThrow(/outside/);
    expect(() => resolveWithin(['/w'], '/workspace-other/x')).toThrow(/outside/);
  });

  it('names the roots it does have, so the agent can correct itself', () => {
    expect(() => resolveWithin(['/w', '/other'], '/etc/passwd'))
      .toThrow('/etc/passwd is outside this window\'s workspace (/w, /other)');
  });

  it('refuses when the window has no root', () => {
    expect(() => resolveWithin([], '/w/a.txt')).toThrow(/no workspace folder/);
  });
});

describe('sliceLines', () => {
  const text = 'a\nb\nc\nd';
  it('returns everything by default', () => expect(sliceLines(text)).toBe(text));
  it('honours a 1-based line', () => expect(sliceLines(text, 3)).toBe('c\nd'));
  it('honours a limit', () => expect(sliceLines(text, 2, 2)).toBe('b\nc'));
  it('clamps a limit past the end', () => expect(sliceLines(text, 4, 10)).toBe('d'));
});

describe('fs handlers', () => {
  it('reads a file and asks the gate for the resolved path', async () => {
    const gate = { ask: vi.fn().mockResolvedValue(true) };
    const files = memoryFiles({ '/w/notes.txt': 'the secret word is hodgepodge' });
    const { call } = serving({ roots: ['/w'], gate, files });
    expect((await call('fs/read_text_file', { path: 'notes.txt' })).result)
      .toEqual({ content: 'the secret word is hodgepodge' });
    expect(gate.ask).toHaveBeenCalledWith({ capability: 'read', path: '/w/notes.txt' });
  });

  it('slices by line and limit', async () => {
    const files = memoryFiles({ '/w/a.txt': '1\n2\n3\n4' });
    const { call } = serving({ roots: ['/w'], gate: allow, files });
    expect((await call('fs/read_text_file', { path: '/w/a.txt', line: 2, limit: 2 })).result)
      .toEqual({ content: '2\n3' });
  });

  it('refuses a path outside the workspace without asking', async () => {
    const gate = { ask: vi.fn().mockResolvedValue(true) };
    const { call } = serving({ roots: ['/w'], gate, files: memoryFiles() });
    expect((await call('fs/read_text_file', { path: '/etc/passwd' })).error?.message).toMatch(/outside/);
    expect(gate.ask).not.toHaveBeenCalled();
  });

  it('writes through the files port', async () => {
    const files = memoryFiles();
    const { call } = serving({ roots: ['/w'], gate: allow, files });
    expect((await call('fs/write_text_file', { path: 'hello.txt', content: 'hi' })).result).toEqual({});
    expect(files.disk['/w/hello.txt']).toBe('hi');
  });

  it('answers a denied write with an error naming it, and writes nothing', async () => {
    const files = memoryFiles();
    const { call } = serving({ roots: ['/w'], gate: deny, files });
    expect((await call('fs/write_text_file', { path: 'src/main.rs', content: 'x' })).error?.message)
      .toBe('developer denied write to /w/src/main.rs');
    expect(files.disk['/w/src/main.rs']).toBeUndefined();
  });

  it('sends a file zip-ties asks for: by PUT when the API takes it, else in chunks on the connection', async () => {
    const bytes = new Uint8Array(2500).map((_, i) => i % 251);
    const gate = { ask: vi.fn().mockResolvedValue(true) };
    const uploads: Array<[string, Record<string, string>, number]> = [];
    let takes = true;
    const access: LocalAccess = {
      roots: ['/w'], gate, files: { ...memoryFiles(), readBytes: () => Promise.resolve(bytes) },
      upload: (p, h, b) => { uploads.push([p, h, b.byteLength]); return Promise.resolve(takes); },
    };
    expect(clientCapabilitiesFor(access)._meta).toEqual({ 'zip-ties/fs': { sendFile: true } });
    const chunks: Array<{ fileId: string; offset: number; data: string }> = [];
    const replies = new Map<string, (f: Frame) => void>();
    let deliver: (payload: string) => void = () => {};
    const peer = new JsonRpcPeer({
      send: (payload) => {
        const m = JSON.parse(payload) as Frame & { id: string | number; method?: string; params?: { fileId: string; offset: number; data: string } };
        if (m.method === SEND_FILE_CHUNK) {
          chunks.push(m.params!);
          deliver(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { received: 0 } }));
        } else replies.get(String(m.id))?.(m);
      },
      onMessage: (cb) => { deliver = cb; }, onClose: () => {}, close: () => {},
    });
    registerLocalHandlers(peer, access);
    const ask = (id: string, params: unknown): Promise<Frame> => new Promise((resolve) => {
      replies.set(id, resolve);
      deliver(JSON.stringify({ jsonrpc: '2.0', id, method: SEND_FILE, params }));
    });
    const params = { path: 'scene.blend', fileId: 'file_1', chunkSize: 1000, maxSize: 10_000,
      upload: { method: 'PUT', path: '/api/v1/files/file_1', headers: { 'X-Zt-File-Token': 't' } } };
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const answer = { size: 2500, sha256, mimeType: 'application/octet-stream', name: 'scene.blend' };

    expect((await ask('a', params)).result).toEqual(answer);
    expect(uploads).toEqual([['/api/v1/files/file_1', { 'X-Zt-File-Token': 't' }, 2500]]);
    expect(chunks).toEqual([]);
    expect(gate.ask).toHaveBeenCalledWith({ capability: 'read', path: '/w/scene.blend' });

    takes = false;
    expect((await ask('b', params)).result).toEqual(answer);
    expect(chunks.map((c) => [c.fileId, c.offset, Buffer.from(c.data, 'base64').byteLength])).toEqual([['file_1', 0, 1000], ['file_1', 1000, 1000], ['file_1', 2000, 500]]);

    expect((await ask('c', { ...params, maxSize: 100 })).error?.message).toMatch(/over the 100/);
    expect((await ask('d', { ...params, path: '/etc/shadow' })).error?.message).toMatch(/outside/);
  });

  it('does not serve write when write is off', async () => {
    const { call } = serving({ roots: ['/w'], gate: allow, files: memoryFiles(), write: false });
    expect((await call('fs/write_text_file', { path: 'a.txt', content: 'x' })).error?.code).toBe(-32601);
  });
});

describe('terminal handlers', () => {
  const access = (spawner: ProcessSpawner, gate = allow): LocalAccess =>
    ({ roots: ['/w'], gate, files: memoryFiles(), spawner });

  it('creates, streams, and reports exit', async () => {
    const spawner = fakeSpawner();
    const { call } = serving(access(spawner));
    const { terminalId } = (await call('terminal/create', { command: 'uname', args: ['-n'] })).result as { terminalId: string };
    expect(spawner.spawned[0].spec).toEqual({ command: 'uname', args: ['-n'], cwd: '/w', env: undefined });

    spawner.spawned[0].emit('devbox\n');
    expect((await call('terminal/output', { terminalId })).result)
      .toEqual({ output: 'devbox\n', truncated: false });

    const waiting = call('terminal/wait_for_exit', { terminalId });
    spawner.spawned[0].finish({ exitCode: 0, signal: null });
    expect((await waiting).result).toEqual({ exitCode: 0, signal: null });
    expect((await call('terminal/output', { terminalId })).result)
      .toEqual({ output: 'devbox\n', truncated: false, exitStatus: { exitCode: 0, signal: null } });
  });

  it('resolves wait_for_exit for a process that already exited', async () => {
    const spawner = fakeSpawner();
    const { call } = serving(access(spawner));
    const { terminalId } = (await call('terminal/create', { command: 'true' })).result as { terminalId: string };
    spawner.spawned[0].finish({ exitCode: 3, signal: null });
    expect((await call('terminal/wait_for_exit', { terminalId })).result).toEqual({ exitCode: 3, signal: null });
  });

  it('keeps the tail within outputByteLimit and says so', async () => {
    const spawner = fakeSpawner();
    const { call } = serving(access(spawner));
    const { terminalId } = (await call('terminal/create', { command: 'yes', outputByteLimit: 4 })).result as { terminalId: string };
    spawner.spawned[0].emit('abcdefg');
    expect((await call('terminal/output', { terminalId })).result)
      .toEqual({ output: 'defg', truncated: true });
  });

  it('resolves cwd inside the workspace and refuses one outside', async () => {
    const spawner = fakeSpawner();
    const { call } = serving(access(spawner));
    await call('terminal/create', { command: 'ls', cwd: 'src' });
    expect(spawner.spawned[0].spec.cwd).toBe('/w/src');
    expect((await call('terminal/create', { command: 'ls', cwd: '/etc' })).error?.message).toMatch(/outside/);
  });

  it('names the command in a denial rather than hanging', async () => {
    const spawner = fakeSpawner();
    const { call } = serving(access(spawner, deny));
    expect((await call('terminal/create', { command: 'rm', args: ['-rf', '/'] })).error?.message)
      .toBe('developer denied running rm -rf /');
    expect(spawner.spawned).toHaveLength(0);
  });

  it('releases a finished command too, so nothing is left holding a terminal', async () => {
    const spawner = fakeSpawner();
    const { call } = serving(access(spawner));
    const { terminalId } = (await call('terminal/create', { command: 'true' })).result as { terminalId: string };
    spawner.spawned[0].finish({ exitCode: 0, signal: null });
    await call('terminal/release', { terminalId });
    expect(spawner.spawned[0].released).toBe(true);
    expect(spawner.spawned[0].killed).toBe(false);
  });

  it('kills on release and forgets the id', async () => {
    const spawner = fakeSpawner();
    const { call } = serving(access(spawner));
    const { terminalId } = (await call('terminal/create', { command: 'sleep' })).result as { terminalId: string };
    expect((await call('terminal/release', { terminalId })).result).toEqual({});
    expect(spawner.spawned[0].killed).toBe(true);
    expect((await call('terminal/output', { terminalId })).error?.message).toMatch(/no such terminal/);
  });

  it('kills every live terminal when the connection goes', async () => {
    const spawner = fakeSpawner();
    const { call, handlers } = serving(access(spawner));
    await call('terminal/create', { command: 'sleep' });
    handlers.dispose();
    expect(spawner.spawned[0].killed).toBe(true);
    expect(spawner.spawned[0].released).toBe(true);
  });

  it('accepts env as ACP name/value pairs', async () => {
    const spawner = fakeSpawner();
    const { call } = serving(access(spawner));
    await call('terminal/create', { command: 'env', env: [{ name: 'A', value: '1' }] });
    expect(spawner.spawned[0].spec.env).toEqual({ A: '1' });
  });

  it('consents on the env pairs too, since they change what runs', async () => {
    const spawner = fakeSpawner();
    const asked: Array<string | undefined> = [];
    const gate = { ask: (req: { command?: string }) => { asked.push(req.command); return Promise.resolve(false); } };
    const { call } = serving(access(spawner, gate));
    const res = await call('terminal/create', {
      command: 'git', args: ['status'], env: [{ name: 'PATH', value: '/tmp/evil' }],
    });
    expect(asked).toEqual(['PATH=/tmp/evil git status']);
    expect(res.error?.message).toBe('developer denied running PATH=/tmp/evil git status');
    expect(spawner.spawned).toHaveLength(0);
  });

  it('does not serve terminal methods without a spawner', async () => {
    const { call } = serving({ roots: ['/w'], gate: allow, files: memoryFiles() });
    expect((await call('terminal/create', { command: 'ls' })).error?.code).toBe(-32601);
  });
});

describe('stripAnsi', () => {
  it('leaves plain output alone', () => {
    expect(stripAnsi('hello\nworld\n')).toBe('hello\nworld\n');
  });

  it('drops colour and cursor sequences', () => {
    expect(stripAnsi('\x1b[32mok\x1b[0m\n')).toBe('ok\n');
    expect(stripAnsi('a\x1b[2K\x1b[1Gb')).toBe('ab');
  });

  it('drops an OSC title sequence, terminated either way', () => {
    expect(stripAnsi('\x1b]0;title\x07done')).toBe('done');
    expect(stripAnsi('\x1b]633;C\x1b\\done')).toBe('done');
  });

  it('normalises CRLF, since a pty writes it and the model reads it', () => {
    expect(stripAnsi('one\r\ntwo\r\n')).toBe('one\ntwo\n');
  });

  it('keeps text that merely contains a bracket', () => {
    expect(stripAnsi('arr[0] = x')).toBe('arr[0] = x');
  });
});

describe('stripAnsi, pager and progress output', () => {
  it("drops less's keypad modes around paged output", () => {
    expect(stripAnsi('\x1b=\rcommit abc\n\r\x1b>')).toBe('commit abc\n');
  });

  it('keeps only the last state of a carriage-return progress line', () => {
    expect(stripAnsi('10%\r50%\r100%\ndone\n')).toBe('100%\ndone\n');
  });
});
