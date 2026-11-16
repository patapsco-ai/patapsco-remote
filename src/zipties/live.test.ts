import { spawn, type ChildProcess } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as http from 'node:http';
import * as net from 'node:net';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import type { LocalAccess } from '../core/acp/localAccess.js';
import type { RequestPermissionRequest } from '../core/acp/protocol.js';
import type { Credential } from '../core/credentials/store.js';
import type { ZtEndpoint } from '../core/zipties/discovery.js';
import { ZipTiesClient } from './api.js';
import { ZtChat, type ZtChatEvents } from './chat.js';
import { deploymentsOf, feedFor } from './feed.js';

// A real zip-ties gateway (test/zipties/gateway.py) and a stand-in for the platform's zip-ties module in front of it.
// Runs when ZT_PYTHON names a zip-ties checkout's interpreter: `just zt-live`.
const PYTHON = process.env.ZT_PYTHON;
const SECRET = 'platform-identity-secret-0123456789abcdef';
const PLATFORM_TOKEN = 'plat-tok';
const PREFIX = '/zip-ties';

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    }).on('error', reject);
  });
}

function mint(sub: string, groups: string[], ttl = 60): string {
  const enc = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const signing = `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc({ iss: 'patapsco-ai-platform', aud: 'zip-ties', sub, name: 'Rich', groups, iat: now, exp: now + ttl })}`;
  return `${signing}.${createHmac('sha256', SECRET).update(signing).digest('base64url')}`;
}

/** The platform module's contract: its own credential in, a minted identity upstream; sockets keep only the ticket. */
interface Proxy {
  url: string;
  upgrades: string[];
  dropClients(): void;
  close(): void;
}

async function platformProxy(upstream: string, opts: { dropCloseCodes: boolean; ttl?: number }): Promise<Proxy> {
  const authorized = (req: http.IncomingMessage): boolean =>
    req.headers.authorization === `Bearer ${PLATFORM_TOKEN}` && req.headers['x-patapscoai-token'] === PLATFORM_TOKEN;
  const server = http.createServer((req, res) => {
    if (!authorized(req)) { res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"unauthorized"}'); return; }
    if (!req.url?.startsWith(`${PREFIX}/`)) { res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"not found"}'); return; }
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      void fetch(upstream + req.url!.slice(PREFIX.length), {
        method: req.method,
        headers: {
          authorization: `Bearer ${mint('rich', ['admin'], opts.ttl)}`,
          forwarded: 'by=patapsco-ai-platform',
          ...(req.headers['content-type'] ? { 'content-type': req.headers['content-type'] } : {}),
        },
        body: body.length ? body : undefined,
      }).then(async (up) => {
        res.writeHead(up.status, { 'content-type': up.headers.get('content-type') ?? 'application/octet-stream' });
        res.end(Buffer.from(await up.arrayBuffer()));
      }, (err) => res.writeHead(502).end(String(err)));
    });
  });
  const wss = new WebSocketServer({ noServer: true });
  const clients = new Set<WebSocket>();
  const upgrades: string[] = [];
  server.on('upgrade', (req, socket, head) => {
    const sub = (req.url ?? '').slice(PREFIX.length);
    upgrades.push(sub.split('?')[0]);
    if (!authorized(req) || !/^\/api\/v1\/(ws|(sessions|deployments)\/[^/]+\/acp)\?/.test(sub)) {
      socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return;
    }
    const up = new WebSocket(upstream.replace(/^http/, 'ws') + sub);
    const early: WebSocket.RawData[] = [];
    up.on('message', (d) => early.push(d));
    up.on('unexpected-response', () => socket.destroy());
    up.on('error', () => socket.destroy());
    up.on('open', () => wss.handleUpgrade(req, socket, head, (client) => {
      clients.add(client);
      up.removeAllListeners('message');
      for (const d of early.splice(0)) client.send(d.toString());
      up.on('message', (d) => client.send(d.toString()));
      client.on('message', (d) => up.send(d.toString()));
      up.on('close', (code, reason) => {
        if (opts.dropCloseCodes) client.terminate();
        else client.close(code, reason.toString());
      });
      client.on('close', () => { clients.delete(client); up.close(); });
    }));
  });
  const port = await freePort();
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${port}`,
    upgrades,
    dropClients: () => { for (const c of clients) c.terminate(); },
    close: () => { wss.close(); server.closeAllConnections(); server.close(); },
  };
}

function endpoint(server: string, api: string, via: 'direct' | 'platform'): ZtEndpoint {
  return {
    server: server.replace(/\/+$/, ''),
    api,
    via,
    auth: { authorize: '/api/v1/access-tokens/authorize', redeem: '/api/v1/access-tokens/redeem', consent: '/#authorize' },
  };
}

function cred(token: string, extra: Partial<Credential> = {}): Credential {
  return { id: 'me', token, server: 'unused', scheme: 'http', ...extra };
}

function chat(api: ZipTiesClient, deploymentId: string, sessionId?: string, ask?: (req: RequestPermissionRequest) => Promise<string | null>): ZtChat {
  const events: ZtChatEvents = { onState: () => {}, onPatch: () => {} };
  return new ZtChat({ api, cwd: '/tmp', permissionPolicy: ask ? 'ask' : 'allow_once', askPermission: ask }, events, deploymentId, sessionId);
}

function feedIds(api: ZipTiesClient, topic: string): Promise<string[]> {
  return new Promise((resolve) => {
    const stop = feedFor(api).subscribe(topic, (items) => { stop(); resolve((items as Array<{ id: string }>).map((x) => x.id)); });
  });
}

const said = (c: ZtChat): Array<[string, string]> =>
  c.messages.filter((m) => !m._streaming).map((m) => [m.role, m.content.trim()]);

describe.skipIf(!PYTHON)('a live zip-ties gateway', () => {
  let gw: ChildProcess;
  let data: string;
  let url: string;
  let dep: string;
  let platform: Proxy;
  let lossy: Proxy;
  let brief: Proxy;
  let direct: ZipTiesClient;
  let embedded: ZipTiesClient;
  const open: ZtChat[] = [];
  const track = (c: ZtChat): ZtChat => { open.push(c); return c; };

  beforeAll(async () => {
    data = mkdtempSync(path.join(tmpdir(), 'zt-live-'));
    const port = await freePort();
    gw = spawn(PYTHON!, [path.resolve('test/zipties/gateway.py'), '--port', String(port), '--data', data], {
      env: { ...process.env, ZT_PLATFORM_SECRET: SECRET },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const ready = await new Promise<{ url: string; deployment: string }>((resolve, reject) => {
      let out = '';
      gw.stdout!.on('data', (b: Buffer) => {
        out += b.toString();
        const m = /READY (\{.*\})/.exec(out);
        if (m) resolve(JSON.parse(m[1]) as { url: string; deployment: string });
      });
      gw.on('exit', (code) => reject(new Error(`gateway exited ${code}`)));
    });
    ({ url, deployment: dep } = ready);
    platform = await platformProxy(url, { dropCloseCodes: false });
    lossy = await platformProxy(url, { dropCloseCodes: true });
    brief = await platformProxy(url, { dropCloseCodes: false, ttl: 6 });
    direct = new ZipTiesClient(url, cred('admin-key'), endpoint(url, '/api/v1', 'direct'));
    embedded = new ZipTiesClient(platform.url, cred(PLATFORM_TOKEN), endpoint(platform.url, '/zip-ties/api/v1', 'platform'));
  }, 240_000);

  afterAll(async () => {
    for (const c of open) c.close();
    platform?.close();
    lossy?.close();
    brief?.close();
    if (gw && gw.exitCode === null) {
      gw.kill('SIGTERM');
      await new Promise((r) => { const t = setTimeout(() => { gw.kill('SIGKILL'); r(null); }, 8000); gw.on('exit', () => { clearTimeout(t); r(null); }); });
    }
    if (data) rmSync(data, { recursive: true, force: true });
  }, 30_000);

  it('an agent fetches a file from this window\'s folder: by PUT direct, in chunks through a proxy that drops its token header', async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'zt-folder-'));
    const blend = Buffer.from(Array.from({ length: 1_500_000 }, (_, i) => i % 251));
    writeFileSync(path.join(folder, 'scene.blend'), blend);
    const access: LocalAccess = {
      roots: [folder], gate: { ask: () => Promise.resolve(true) },
      files: { read: (p) => Promise.resolve(readFileSync(p, 'utf8')), readBytes: (p) => Promise.resolve(new Uint8Array(readFileSync(p))), write: () => Promise.resolve() },
    };
    try {
      for (const [api, viaPut] of [[direct, true], [embedded, false]] as const) {
        const put = vi.spyOn(api, 'putFile');
        const c = track(new ZtChat({ api, cwd: folder, permissionPolicy: 'allow_once', localAccess: access }, { onState: () => {}, onPatch: () => {} }, dep));
        await c.send('!tool editor {"verb": "fetch_file", "path": "scene.blend"}', []);
        const answer = said(c).at(-1)![1];
        const id = /zt-attachment:(att_[0-9a-f]+)/.exec(answer)?.[1];
        expect(id, answer).toBeTruthy();
        expect(await put.mock.results[0]?.value).toBe(viaPut);
        const got = await fetch(`${url}/api/v1/attachments/${id}/content`, { headers: { Authorization: 'Bearer admin-key' } });
        expect(Buffer.from(await got.arrayBuffer()).equals(blend)).toBe(true);
        put.mockRestore();
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }, 90_000);

  it('lists agents and keeps them live over a ticketed feed', async () => {
    expect((await direct.deployments()).map((d) => d.id)).toContain(dep);
    expect(await feedIds(direct, 'deployments')).toContain(dep);
  }, 60_000);

  it('lists agents from the feed once it streams them, without asking REST again', async () => {
    const rest = vi.spyOn(direct, 'deployments');
    const changed = vi.fn();
    try {
      expect((await deploymentsOf(direct, changed)).map((d) => d.id)).toContain(dep);
      await vi.waitFor(() => expect(changed).toHaveBeenCalled(), { timeout: 15_000 });
      const calls = rest.mock.calls.length;
      expect((await deploymentsOf(direct, changed)).map((d) => d.id)).toContain(dep);
      expect(rest.mock.calls.length).toBe(calls);
    } finally {
      rest.mockRestore();
    }
  }, 60_000);

  it('opens a chat, prompts, and replays it on reattach', async () => {
    const a = track(chat(direct, dep));
    await a.send('hello there', []);
    expect(said(a)).toEqual([['user', 'hello there'], ['assistant', 'echo: hello there']]);
    const sid = a.sessionId!;
    a.close();
    const b = track(chat(direct, dep, sid));
    await b.ensureOpen();
    expect(said(b)).toEqual([['user', 'hello there'], ['assistant', 'echo: hello there']]);
    await b.send('again', []);
    expect(said(b).slice(-1)).toEqual([['assistant', 'echo: again']]);
  }, 90_000);

  it('works through the platform: identity, chat, reattach', async () => {
    expect(await embedded.whoami()).toMatchObject({ id: 'user:rich' });
    expect((await embedded.deployments()).map((d) => d.id)).toContain(dep);
    const a = track(chat(embedded, dep));
    await a.send('via the platform', []);
    expect(said(a)).toEqual([['user', 'via the platform'], ['assistant', 'echo: via the platform']]);
    expect((await direct.session(a.sessionId!)).owner?.id).toBe('user:rich');
    const sid = a.sessionId!;
    a.close();
    const b = track(chat(embedded, dep, sid));
    await b.ensureOpen();
    expect(said(b)).toEqual([['user', 'via the platform'], ['assistant', 'echo: via the platform']]);
    await vi.waitFor(async () => expect(await feedIds(embedded, 'sessions')).toContain(sid), { timeout: 15_000, interval: 500 });
  }, 90_000);

  it('through the platform, the chat and feed sockets renew their identity in place instead of closing at its expiry', async () => {
    const api = new ZipTiesClient(brief.url, cred(PLATFORM_TOKEN), endpoint(brief.url, '/zip-ties/api/v1', 'platform'));
    const a = track(chat(api, dep));
    await a.send('short-lived', []);
    let reconnected = false;
    const stopFeed = feedFor(api).subscribe('deployments', () => {});
    const watch = setInterval(() => { if (a.reconnecting) reconnected = true; }, 100);
    await new Promise((r) => setTimeout(r, 15_000));
    clearInterval(watch);
    await a.send('three expiries later', []);
    stopFeed();
    expect(reconnected).toBe(false);
    expect(said(a).slice(-1)).toEqual([['assistant', 'echo: three expiries later']]);
    expect(brief.upgrades.filter((p) => p.endsWith('/acp'))).toHaveLength(1);
    expect(brief.upgrades.filter((p) => p === '/api/v1/ws')).toHaveLength(1);
  }, 90_000);

  it('opening a chat starts nothing: a live one attaches, a closed one shows its transcript and resumes on the first send', async () => {
    const a = track(chat(direct, dep));
    await a.send('keep this', []);
    const sid = a.sessionId!;
    a.close();
    const live = track(chat(direct, dep, sid));
    await live.preview();
    expect(live.open).toBe(true);
    expect(said(live)).toEqual([['user', 'keep this'], ['assistant', 'echo: keep this']]);
    live.close();
    await direct.closeSession(sid);
    const closed = track(chat(direct, dep, sid));
    await closed.preview();
    expect(closed.open).toBe(false);
    expect(said(closed)).toEqual([['user', 'keep this'], ['assistant', 'echo: keep this']]);
    expect((await direct.session(sid)).state).toBe('closed');
    await closed.send('back again', []);
    expect(said(closed).slice(-2)).toEqual([['user', 'back again'], ['assistant', 'echo: back again']]);
    expect((await direct.session(sid)).state).toBe('live');
  }, 90_000);

  it('learns what the agent accepts when a chat opens, and asks again on demand without reconnecting', async () => {
    const a = track(chat(direct, dep));
    expect(a.capabilities).toBeUndefined();
    await a.send('caps', []);
    expect(a.capabilities?.loadSession).toBe(true);
    const before = a.capabilities;
    a.capabilities = undefined;
    await a.recheck();
    expect(a.capabilities).toEqual(before);
    expect(a.open).toBe(true);
  }, 60_000);

  it('every window knows itself in the roster, and the session listing says where a chat is open', async () => {
    const a = track(chat(direct, dep));
    await a.send('roster', []);
    const b = track(chat(direct, dep, a.sessionId));
    await b.preview();
    await vi.waitFor(() => expect(a.clients).toHaveLength(2), { timeout: 10_000 });
    expect(b.clients.map((c) => c.id).sort()).toEqual(a.clients.map((c) => c.id).sort());
    expect(a.clientId).toBeDefined();
    expect(b.clientId).toBeDefined();
    expect(a.clientId).not.toBe(b.clientId);
    await vi.waitFor(async () => {
      const s = (await direct.sessions()).find((x) => x.id === a.sessionId);
      expect(s?.meta?.clients).toHaveLength(2);
    }, { timeout: 10_000, interval: 300 });
  }, 60_000);

  it('two windows on one conversation: shared turns, or (an older gateway) the first goes read-only without looping', async () => {
    const asked: string[] = [];
    const a = track(chat(direct, dep, undefined, async () => { asked.push('a'); await new Promise((r) => setTimeout(r, 300)); return 'allow'; }));
    await a.send('from a', []);
    const b = track(chat(direct, dep, a.sessionId, () => { asked.push('b'); return new Promise<string | null>(() => {}); }));
    await b.ensureOpen();
    await new Promise((r) => setTimeout(r, 1500));
    console.info(`two windows: ${a.readOnly ? 'superseded (a gateway before multi-attach)' : 'both attached'}`);
    if (a.readOnly) {
      expect(a.status.detail).toMatch(/opened somewhere else/);
      await new Promise((r) => setTimeout(r, 3000));
      expect(a.reconnecting).toBe(false);
      expect(b.open).toBe(true);
      return;
    }
    await b.send('from b', []);
    await vi.waitFor(() => expect(said(a).slice(-2)).toEqual([['user', 'from b'], ['assistant', 'echo: from b']]), { timeout: 15_000 });
    expect(a.messages.find((m) => m.content === 'from b')?.injected).toBeUndefined();
    expect(a.streaming).toBe(false);
    await a.send('a again', []);
    await vi.waitFor(() => expect(said(b).slice(-1)).toEqual([['assistant', 'echo: a again']]), { timeout: 15_000 });
    await a.send('!perm execute', []);
    expect(said(a).slice(-1)[0][1]).toContain('permission: selected allow');
    expect(asked.sort()).toEqual(['a', 'b']);
    await vi.waitFor(() => expect(b.messages.at(-1)?.content).toContain('answered in another window'), { timeout: 15_000 });
    await vi.waitFor(() => expect(b.streaming).toBe(false), { timeout: 15_000 });
  }, 90_000);

  it('through a proxy that loses close codes: a dropped socket reattaches, an ended session does not', async () => {
    const api = new ZipTiesClient(lossy.url, cred(PLATFORM_TOKEN), endpoint(lossy.url, '/zip-ties/api/v1', 'platform'));
    const a = track(chat(api, dep));
    await a.send('before the drop', []);
    lossy.dropClients();
    await vi.waitFor(() => expect(a.reconnecting).toBe(true), { timeout: 5_000 });
    await vi.waitFor(() => expect(a.open && !a.reconnecting).toBe(true), { timeout: 20_000 });
    expect(said(a)).toEqual([['user', 'before the drop'], ['assistant', 'echo: before the drop']]);
    await a.send('then close it', []);
    await direct.closeSession(a.sessionId!);
    await vi.waitFor(() => expect(a.readOnly).toBe(true), { timeout: 20_000 });
    expect(a.status.detail).toMatch(/ended/);
  }, 90_000);
});
