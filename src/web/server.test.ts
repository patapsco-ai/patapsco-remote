import { promises as fs } from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import WebSocket from 'ws';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWebContext } from './config.js';
import { startWebServer, type RunningServer } from './server.js';

const ROOT = path.resolve(__dirname, '..', '..');

function csp(html: string): string {
  return /<meta\s+http-equiv="Content-Security-Policy"[^>]*content="([^"]*)"/i.exec(html)?.[1] ?? '';
}

let root: string;
let server: RunningServer;
let base: string;

function get(pathname: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const url = new URL(base);
    const req = http.request(
      { host: url.hostname, port: url.port, path: pathname, method: 'GET', headers },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => { body += c; });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function start(token?: string): Promise<void> {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'patapsco-srv-'));
  const ctx = await createWebContext(root);
  server = await startWebServer({ ctx, rootDir: ROOT, port: 0, host: '127.0.0.1', token });
  base = server.url.split('?')[0];
}

beforeEach(() => start());
afterEach(async () => {
  await server.close();
  await fs.rm(root, { recursive: true, force: true });
});

describe('routes', () => {
  it('serves the shell', async () => {
    const res = await get('/');
    expect(res.status).toBe(200);
    expect(res.body).toContain('data-surface="shell"');
  });

  it('serves the chat surface with the bridge ahead of the app', async () => {
    const res = await get('/ui/chat');
    expect(res.status).toBe(200);
    expect(res.body).toContain('data-surface="chat"');
    expect(res.body.indexOf('/assets/web/bridge.js')).toBeLessThan(res.body.indexOf('/assets/chat/chat.js'));
  });

  it('serves the config panel with a surface marker and the theme injected', async () => {
    const res = await get('/ui/settings');
    expect(res.status).toBe(200);
    expect(res.body).toContain('data-surface="settings"');
    expect(res.body).toContain('/assets/web/theme.css');
    expect(res.body).toContain('/assets/web/bridge.js');
    expect(res.body).toContain('acquireVsCodeApi()');
  });

  it('admits the bridge socket in the config panel CSP', async () => {
    const res = await get('/ui/settings');
    const policy = csp(res.body);
    expect(policy).toContain("default-src 'none'");
    expect(policy).toMatch(/connect-src[^;]*wss:/);
  });

  it('admits the bridge socket in the chat CSP', async () => {
    expect(csp((await get('/ui/chat')).body)).toMatch(/connect-src[^;]*wss:/);
  });

  it('renders both surfaces with a socket-capable policy and a bridge', async () => {
    for (const surface of ['/ui/chat', '/ui/settings']) {
      const body = (await get(surface)).body;
      expect(body, surface).toContain('/assets/web/bridge.js');
      expect(csp(body), surface).toMatch(/connect-src/);
    }
  });

  it('serves the webview assets the surfaces ask for', async () => {
    for (const asset of ['/assets/chat/chat.js', '/assets/chat/chat.css', '/assets/web/bridge.js', '/assets/marked.min.js']) {
      expect((await get(asset)).status, asset).toBe(200);
    }
  });

  it('answers a health check', async () => {
    expect(JSON.parse((await get('/healthz')).body)).toEqual({ ok: true });
  });

  it('404s an unknown path', async () => {
    expect((await get('/nope')).status).toBe(404);
  });

  it('rejects a non-GET method', async () => {
    const url = new URL(base);
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request({ host: url.hostname, port: url.port, path: '/', method: 'POST' },
        (res) => resolve(res.statusCode ?? 0));
      req.on('error', reject);
      req.end();
    });
    expect(status).toBe(405);
  });

  it('refuses an asset path that escapes the assets directory', async () => {
    const res = await get('/assets/..%2fpackage.json');
    expect(res.status).toBe(403);
    expect(res.body).not.toContain('"name"');
  });

  it('does not serve the repo root through the assets route', async () => {
    expect((await get('/assets/web/..%2f..%2fpackage.json')).status).toBe(403);
  });
});

describe('token gate', () => {
  beforeEach(async () => {
    await server.close();
    await fs.rm(root, { recursive: true, force: true });
    await start('s3cret');
  });

  it('refuses a request with no token', async () => {
    expect((await get('/')).status).toBe(401);
  });

  it('accepts the token in the query string and sets a cookie for the frames', async () => {
    const url = new URL(base);
    const res = await new Promise<{ status: number; cookie?: string }>((resolve, reject) => {
      const req = http.request({ host: url.hostname, port: url.port, path: '/?token=s3cret' },
        (r) => { r.resume(); resolve({ status: r.statusCode ?? 0, cookie: r.headers['set-cookie']?.[0] }); });
      req.on('error', reject);
      req.end();
    });
    expect(res.status).toBe(200);
    expect(res.cookie).toContain('patapsco_web=s3cret');
  });

  it('accepts the cookie the shell was given', async () => {
    expect((await get('/ui/chat', { Cookie: 'patapsco_web=s3cret' })).status).toBe(200);
  });

  it('accepts the header form', async () => {
    expect((await get('/ui/chat', { 'X-Patapsco-Web-Token': 's3cret' })).status).toBe(200);
  });

  it('refuses a wrong token', async () => {
    expect((await get('/?token=nope')).status).toBe(401);
  });

  it('refuses a socket with no token', async () => {
    const wsBase = base.replace('http://', 'ws://');
    await expect(new Promise((resolve, reject) => {
      const ws = new WebSocket(`${wsBase}ws?surface=chat`);
      ws.on('open', () => { ws.close(); resolve('opened'); });
      ws.on('error', reject);
    })).rejects.toThrow();
  });
});

describe('bridge socket', () => {
  function open(surface: string): Promise<{ ws: WebSocket; frames: Array<Record<string, unknown>> }> {
    const wsBase = base.replace('http://', 'ws://');
    const frames: Array<Record<string, unknown>> = [];
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`${wsBase}ws?surface=${surface}`);
      ws.on('message', (raw) => { frames.push(JSON.parse(String(raw)) as Record<string, unknown>); });
      ws.on('open', () => resolve({ ws, frames }));
      ws.on('error', reject);
    });
  }

  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 250));

  it('answers the chat surface `ready` with a full state snapshot', async () => {
    const { ws, frames } = await open('chat');
    ws.send(JSON.stringify({ type: 'ready' }));
    await settle();
    ws.close();
    const state = frames.find((f) => f.type === 'state');
    expect(state).toBeDefined();
    const s = state!.state as Record<string, unknown>;
    expect(s).toMatchObject({ agents: [], messages: [], selected: null, streaming: false, inWorkspace: true });
    expect(s).toHaveProperty('sessions');
    expect(s).toHaveProperty('terminalScrollback');
  });

  it('answers the settings surface `getState` with settings and servers', async () => {
    const { ws, frames } = await open('settings');
    ws.send(JSON.stringify({ type: 'getState' }));
    await settle();
    ws.close();
    const state = frames.find((f) => f.type === 'state');
    expect(state).toMatchObject({ servers: [], settings: { defaultNamespace: '', defaultImage: '' } });
  });

  it('persists a credential added through the config surface', async () => {
    const { ws, frames } = await open('settings');
    ws.send(JSON.stringify({
      type: 'addCredential',
      credential: { id: 'tok_1', token: 'pat_1', server: 'h.test', scheme: 'https' },
    }));
    await settle();
    ws.close();
    const state = [...frames].reverse().find((f) => f.type === 'state');
    expect((state!.servers as Array<Record<string, unknown>>)[0]).toMatchObject({ host: 'h.test', scheme: 'https' });
    const onDisk = JSON.parse(await fs.readFile(path.join(root, 'credentials.json'), 'utf8')) as Record<string, string>;
    expect(onDisk['patapsco-remote-credentials']).toContain('h.test');
  });

  it('imports the digest-style URL form the panel pastes', async () => {
    const { ws, frames } = await open('settings');
    ws.send(JSON.stringify({ type: 'importCredentials', lines: 'https://tok_a:pat_b@imported.test' }));
    await settle();
    ws.close();
    expect(frames.find((f) => f.type === 'importResult')).toMatchObject({ added: 1 });
    const state = [...frames].reverse().find((f) => f.type === 'state');
    expect((state!.servers as Array<Record<string, unknown>>).map((s) => s.host)).toContain('imported.test');
  });

  it('reports a test against a server with no credential', async () => {
    const { ws, frames } = await open('settings');
    ws.send(JSON.stringify({ type: 'testServer', serverUrl: 'https://unknown.test' }));
    await settle();
    ws.close();
    expect(frames.find((f) => f.type === 'testResult')).toMatchObject({
      success: false, message: 'No matching credential found',
    });
  });

  it('broadcasts config state to every attached tab', async () => {
    const a = await open('settings');
    const b = await open('settings');
    a.ws.send(JSON.stringify({ type: 'getState' }));
    await settle();
    a.ws.close();
    b.ws.close();
    expect(a.frames.some((f) => f.type === 'state')).toBe(true);
    expect(b.frames.some((f) => f.type === 'state')).toBe(true);
  });

  it('ignores an unparseable frame and a frame with no type', async () => {
    const { ws } = await open('chat');
    ws.send('not json');
    ws.send(JSON.stringify({ nope: true }));
    ws.send(JSON.stringify({ type: 'ready' }));
    await settle();
    expect(ws.readyState).toBe(WebSocket.OPEN);
    ws.close();
  });
});

describe('startup failures', () => {
  it('explains a port already in use instead of raising ENOENT-style noise', async () => {
    const root2 = await fs.mkdtemp(path.join(os.tmpdir(), 'patapsco-dup-'));
    const ctx = await createWebContext(root2);
    const port = Number(new URL(base).port);
    await expect(startWebServer({ ctx, rootDir: ROOT, port, host: '127.0.0.1' }))
      .rejects.toThrow(new RegExp(`port ${port} is already in use.*--port`));
    await fs.rm(root2, { recursive: true, force: true });
  });
});
