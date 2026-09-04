import * as http from 'node:http';
import { WebSocketServer } from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import { connectHttpJsonRpc, connectWsJsonRpc } from './acpTransport.js';
import type { JsonRpcTransport } from '../core/acp/jsonRpc.js';

interface Harness {
  url: string;
  order: string[];
  posts: Array<{ message: Record<string, unknown>; headers: http.IncomingHttpHeaders }>;
  streams: Array<{ sessionId?: string; res: http.ServerResponse }>;
  upgrades: http.IncomingHttpHeaders[];
  emit(sessionId: string | undefined, message: unknown): void;
  close(): Promise<void>;
}

const open: Harness[] = [];
const transports: JsonRpcTransport[] = [];

afterEach(async () => {
  for (const t of transports.splice(0)) t.close();
  for (const h of open.splice(0)) await h.close();
});

/** Implements just enough of the §4 contract to observe what the SDK sends. */
async function serve(): Promise<Harness> {
  const posts: Harness['posts'] = [];
  const streams: Harness['streams'] = [];
  const upgrades: http.IncomingHttpHeaders[] = [];
  const order: string[] = [];

  const server = http.createServer((req, res) => {
    const sessionId = one(req.headers['acp-session-id']);
    if (req.method === 'DELETE') { res.writeHead(204).end(); return; }
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Set-Cookie': 'affinity=pod-a; Path=/' });
      res.flushHeaders();
      order.push(`GET ${sessionId ?? 'connection'}`);
      streams.push({ sessionId, res });
      return;
    }
    let body = '';
    req.on('data', (c) => { body += String(c); });
    req.on('end', () => {
      const message = JSON.parse(body) as Record<string, unknown>;
      posts.push({ message, headers: req.headers });
      order.push(`POST ${String(message.method)}`);
      if (message.method === 'initialize') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Acp-Connection-Id': 'conn-1',
          'Set-Cookie': 'affinity=pod-a; Path=/',
        });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: 1 } }));
        return;
      }
      res.writeHead(202).end();
      const id = message.id;
      if (message.method === 'session/new' && id !== undefined) {
        setTimeout(() => {
          for (const st of streams) {
            if (st.sessionId === undefined) {
              st.res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', id, result: { sessionId: 's1' } })}\n\n`);
            }
          }
        }, 5);
      }
    });
  });

  const wss = new WebSocketServer({ server });
  wss.on('connection', (_ws, req) => { upgrades.push(req.headers); });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  const harness: Harness = {
    url: `http://127.0.0.1:${port}/acp`,
    order,
    posts,
    streams,
    upgrades,
    emit(sessionId, message) {
      for (const s of streams) {
        if (s.sessionId === sessionId) s.res.write(`data: ${JSON.stringify(message)}\n\n`);
      }
    },
    close: () => new Promise<void>((resolve) => {
      for (const s of streams) s.res.end();
      for (const c of wss.clients) c.terminate();
      wss.close();
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
  open.push(harness);
  return harness;
}

function one(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

function until(check: () => boolean, what: string, ms = 3000): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = (): void => {
      if (check()) { resolve(); return; }
      if (Date.now() - started > ms) { reject(new Error(`timed out waiting for ${what}`)); return; }
      setTimeout(tick, 5);
    };
    tick();
  });
}

const INIT = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } });

describe('connectHttpJsonRpc', () => {
  it('sends a real Authorization header on the REST path', async () => {
    const h = await serve();
    const t = await connectHttpJsonRpc(h.url, { headers: { Authorization: 'Bearer secret' } });
    transports.push(t);
    t.send(INIT);
    await until(() => h.posts.length > 0, 'the initialize POST');
    expect(h.posts[0].headers.authorization).toBe('Bearer secret');
    expect(h.url).not.toContain('secret');
  });

  it('feeds the initialize reply back to the peer', async () => {
    const h = await serve();
    const t = await connectHttpJsonRpc(h.url);
    transports.push(t);
    const seen: string[] = [];
    t.onMessage((p) => seen.push(p));
    t.send(INIT);
    await until(() => seen.length > 0, 'the initialize reply');
    expect(JSON.parse(seen[0])).toMatchObject({ id: 1, result: { protocolVersion: 1 } });
  });

  it('omits the session header on session/new and sends it on session/prompt', async () => {
    const h = await serve();
    const t = await connectHttpJsonRpc(h.url);
    transports.push(t);
    t.send(INIT);
    await until(() => h.posts.length > 0, 'the initialize POST');

    t.send(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: '/' } }));
    await until(() => h.posts.length > 1, 'the session/new POST');
    expect(h.posts[1].headers['acp-session-id']).toBeUndefined();
    expect(h.posts[1].headers['acp-connection-id']).toBe('conn-1');

    t.send(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'session/prompt', params: { sessionId: 's1', prompt: [] } }));
    await until(() => h.posts.length > 2, 'the session/prompt POST');
    expect(h.posts[2].headers['acp-session-id']).toBe('s1');
  });

  it('opens the session stream before POSTing a reattach', async () => {
    const h = await serve();
    const t = await connectHttpJsonRpc(h.url);
    transports.push(t);
    t.send(INIT);
    await until(() => h.posts.length > 0, 'the initialize POST');
    t.send(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'session/load', params: { sessionId: 's9', cwd: '/' } }));
    await until(() => h.posts.some((p) => p.message.method === 'session/load'), 'the session/load POST');
    // The session-scoped GET is what registers the session, so a reattach that
    // POSTs first is rejected by a conformant server.
    expect(h.order.indexOf('GET s9')).toBeGreaterThan(-1);
    expect(h.order.indexOf('GET s9')).toBeLessThan(h.order.indexOf('POST session/load'));
  });

  it('replays the affinity cookie the server set', async () => {
    const h = await serve();
    const t = await connectHttpJsonRpc(h.url);
    transports.push(t);
    t.send(INIT);
    await until(() => h.posts.length > 0, 'the initialize POST');
    t.send(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: '/' } }));
    await until(() => h.posts.length > 1, 'the session/new POST');
    expect(h.posts[1].headers.cookie).toContain('affinity=pod-a');
  });

  it('delivers a server notification from the connection stream', async () => {
    const h = await serve();
    const t = await connectHttpJsonRpc(h.url);
    transports.push(t);
    const seen: string[] = [];
    t.onMessage((p) => seen.push(p));
    t.send(INIT);
    await until(() => h.streams.length > 0, 'the connection stream');
    h.emit(undefined, { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: {} } });
    await until(() => seen.some((s) => s.includes('session/update')), 'the notification');
  });
});

describe('connectWsJsonRpc', () => {
  it('sends the Authorization header on the upgrade', async () => {
    const h = await serve();
    const t = await connectWsJsonRpc(h.url.replace('http://', 'ws://'), {
      headers: { Authorization: 'Bearer secret' },
    });
    transports.push(t);
    await until(() => h.upgrades.length > 0, 'the upgrade');
    expect(h.upgrades[0].authorization).toBe('Bearer secret');
  });
});
