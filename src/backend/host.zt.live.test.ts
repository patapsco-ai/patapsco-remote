import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as net from 'node:net';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';

// The chat panel's wire through `zip-ties-client host` against a real gateway (test/zipties/gateway.py).
// Runs with ZT_PYTHON (a zip-ties checkout's interpreter) and ZTC_BIN (a zip-ties-client build).
const PYTHON = process.env.ZT_PYTHON;
const BIN = process.env.ZTC_BIN;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    }).on('error', reject);
  });
}

type Msg = { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { message: string } };

class Editor {
  private next = 1;
  private readonly waiting = new Map<number, (m: Msg) => void>();
  readonly outs: Array<Record<string, unknown>> = [];
  readonly asked: Msg[] = [];
  private listeners: Array<() => void> = [];

  constructor(private readonly ws: WebSocket, private readonly answer: (m: Msg) => unknown) {
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString()) as Msg;
      if (m.method === undefined && m.id !== undefined) { this.waiting.get(m.id)?.(m); this.waiting.delete(m.id); return; }
      if (m.method === 'chat/out') this.outs.push(m.params!.out as Record<string, unknown>);
      else this.asked.push(m);
      if (m.id !== undefined && m.method) ws.send(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: this.answer(m) }));
      for (const l of this.listeners.splice(0)) l();
    });
  }

  static async open(port: number, answer: (m: Msg) => unknown = () => ({})): Promise<Editor> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/host`);
    await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
    return new Editor(ws, answer);
  }

  async call(method: string, params: unknown): Promise<unknown> {
    const id = this.next++;
    const reply = new Promise<Msg>((r) => this.waiting.set(id, r));
    this.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    const m = await reply;
    if (m.error) throw new Error(`${method}: ${m.error.message}`);
    return m.result;
  }

  /** The panel as `assets/chat/wire.js` would rebuild it: the last state with every patch since applied whole. */
  async until(pred: (state: Record<string, unknown>) => boolean, ms = 60_000): Promise<Record<string, unknown>> {
    const deadline = Date.now() + ms;
    for (;;) {
      const s = this.panel();
      if (s && pred(s)) return s;
      if (Date.now() > deadline) throw new Error(`panel never got there; last: ${JSON.stringify(s).slice(0, 2000)}`);
      await new Promise<void>((r) => { this.listeners.push(r); setTimeout(r, 500); });
    }
  }

  /** Content only: `_contentFrom` continues the held text, in a state's messages as in a patch (docs/chat-wire.md). */
  panel(): Record<string, unknown> | undefined {
    let state: Record<string, unknown> | undefined;
    const held = new Map<string, Record<string, unknown>>();
    const merge = (m: Record<string, unknown>): Record<string, unknown> => {
      const had = held.get(m.id as string) ?? { content: '' };
      const content = typeof m._contentFrom === 'number' ? String(had.content ?? '').slice(0, m._contentFrom) + String(m.content ?? '') : m.content;
      const out = { ...had, ...m, content };
      held.set(m.id as string, out);
      return out;
    };
    for (const o of this.outs) {
      if (o.type === 'state') {
        state = { ...(o.state as Record<string, unknown>) };
        state.messages = (state.messages as Array<Record<string, unknown>>).map(merge);
      } else if (state && o.type === 'patch') {
        const m = merge(o.message as Record<string, unknown>);
        const msgs = state.messages as Array<Record<string, unknown>>;
        const i = msgs.findIndex((x) => x.id === m.id);
        if (i >= 0) msgs[i] = m; else msgs.push(m);
      }
    }
    return state;
  }

  close(): void { this.ws.close(); }
}

const said = (s: Record<string, unknown>): Array<[string, string]> =>
  (s.messages as Array<{ role: string; content: string; _streaming?: boolean }>).filter((m) => !m._streaming).map((m) => [m.role, m.content.trim()]);

describe.skipIf(!PYTHON || !BIN)('the chat panel through zip-ties-client host', () => {
  let gw: ChildProcess;
  let host: ChildProcess;
  let data: string;
  let url: string;
  let dep: string;
  let port: number;
  let token: string;
  let folder: string;

  beforeAll(async () => {
    data = mkdtempSync(path.join(tmpdir(), 'zt-host-live-'));
    folder = mkdtempSync(path.join(tmpdir(), 'zt-host-folder-'));
    writeFileSync(path.join(folder, 'README.md'), 'hello from the folder\n');
    gw = spawn(PYTHON!, [path.resolve('test/zipties/gateway.py'), '--port', String(await freePort()), '--data', data], { stdio: ['ignore', 'pipe', 'inherit'] });
    ({ url, deployment: dep } = await new Promise<{ url: string; deployment: string }>((resolve, reject) => {
      let out = '';
      gw.stdout!.on('data', (b: Buffer) => { out += b.toString(); const m = /READY (\{.*\})/.exec(out); if (m) resolve(JSON.parse(m[1]) as { url: string; deployment: string }); });
      gw.on('exit', (code) => reject(new Error(`gateway exited ${code}`)));
    }));
    const state = path.join(data, 'host.json');
    host = spawn(BIN!, ['host', '--state', state, '--idle', '120'], { stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, ZIP_TIES_CLIENT_LOG: 'info' } });
    for (let i = 0; i < 100; i++) {
      try { ({ port, token } = JSON.parse(readFileSync(state, 'utf8')) as { port: number; token: string }); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
    }
  }, 240_000);

  afterAll(async () => {
    host?.kill('SIGTERM');
    if (gw && gw.exitCode === null) {
      gw.kill('SIGTERM');
      await new Promise((r) => { const t = setTimeout(() => { gw.kill('SIGKILL'); r(null); }, 8000); gw.on('exit', () => { clearTimeout(t); r(null); }); });
    }
    for (const d of [data, folder]) if (d) rmSync(d, { recursive: true, force: true });
  }, 30_000);

  it('lists the agent, chats with it, and a reopened panel finds the chat still open', async () => {
    const host = new URL(url).host;
    const key = `${host}/zt/${dep}`;
    const ed = await Editor.open(port);
    await ed.call('hello', { token, window: 'live-window', client: { name: 'vscode', version: 'test' }, folders: [{ path: folder, name: 'folder' }] });
    await ed.call('servers/set', { servers: [{ url, host, id: 'me', token: 'admin-key' }] });
    await ed.call('policy/set', { permissionPolicy: 'allow_once', editorAccess: 'full', shared: {}, detached: [], consent: { bypass: { [`agent:${key}`]: true }, grants: {}, window: [] } });
    const status = await ed.call('servers/status', {}) as Array<{ state: string }>;
    expect(status[0].state).toBe('direct');

    await ed.call('chat/attach', { panel: 'p1' });
    await ed.call('chat/message', { panel: 'p1', msg: { type: 'ready' } });
    await ed.until((s) => (s.agents as Array<{ key: string }>).some((a) => a.key === key));
    await ed.call('chat/message', { panel: 'p1', msg: { type: 'chooseAgent', id: key } });
    await ed.until((s) => s.selectedKey === key);
    await ed.call('chat/message', { panel: 'p1', msg: { type: 'send', text: 'hello through the host', attachments: [] } });
    const done = await ed.until((s) => !s.streaming && said(s).some(([r, c]) => r === 'assistant' && c.length > 0) && !!s.sessionId);
    expect(said(done)[0]).toEqual(['user', 'hello through the host']);
    expect(done.localAttached).toBe(true);
    const sid = done.sessionId as string;

    ed.close();
    const again = await Editor.open(port);
    await again.call('hello', { token, window: 'live-window', client: { name: 'vscode', version: 'test' }, folders: [{ path: folder, name: 'folder' }] });
    await again.call('chat/attach', { panel: 'p2' });
    await again.call('chat/message', { panel: 'p2', msg: { type: 'ready' } });
    const back = await again.until((s) => s.sessionId === sid && said(s).length >= 2);
    expect((back.tabs as Array<{ sid: string }>).map((t) => t.sid)).toContain(sid);
    again.close();
  }, 180_000);

  it('refuses an editor without the token', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/host`);
    await new Promise((r) => ws.once('open', r));
    ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'hello', params: { token: 'nope', window: 'w' } }));
    const code = await new Promise<number>((r) => ws.once('close', (c) => r(c)));
    expect(code).toBe(4401);
  });
});
