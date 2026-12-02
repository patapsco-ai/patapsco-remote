import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { HostClient } from '../../core/backend/hostClient.js';
import { openHostSocket } from './hostSocket.js';
import { readState } from './launcher.js';

/** ZTC_BIN: a zip-ties-client build (`cargo build` in that repo). */
const bin = process.env.ZTC_BIN;
const children: ChildProcess[] = [];
afterAll(() => { for (const c of children) c.kill(); });

describe.skipIf(!bin)('zip-ties-client host, live', () => {
  it('says hello, takes the servers, reaches a gateway with their token, refuses a wrong token', async () => {
    const seen: Array<{ url?: string; auth?: string }> = [];
    const gateway = http.createServer((req, res) => {
      seen.push({ url: req.url, auth: req.headers.authorization });
      const json = (code: number, body: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (req.url === '/api/v1/discovery') return json(200, { service: 'zip-ties', api: '/api/v1', auth: { authorize: '/api/v1/access-tokens/authorize', redeem: '/api/v1/access-tokens/redeem', consent: '/#authorize' } });
      if (req.headers.authorization !== 'Bearer zt_live') return json(401, { error: { message: 'who are you' } });
      if (req.url === '/api/v1/whoami') return json(200, { id: 'user:me' });
      if (req.url === '/api/v1/deployments') return json(200, [{ id: 'dep_1', name: 'echo' }]);
      return json(404, {});
    });
    await new Promise<void>((r) => gateway.listen(0, '127.0.0.1', r));
    const gw = `http://127.0.0.1:${(gateway.address() as { port: number }).port}`;

    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ztc-live-'));
    const state = path.join(dir, 'host.json');
    const child = spawn(bin!, ['host', '--state', state], { stdio: 'ignore' });
    children.push(child);
    let st;
    for (let i = 0; i < 100 && !(st = await readState(state)); i++) await new Promise((r) => setTimeout(r, 100));
    expect(st?.pid).toBe(child.pid);

    const wrong = new HostClient({ dial: async () => ({ socket: await openHostSocket(`ws://127.0.0.1:${st!.port}/host`), token: 'nope' }), hello: () => ({ window: 'w' }), sleep: async () => {} });
    await expect(wrong.start()).rejects.toThrow(/4401/);

    const client = new HostClient({ dial: async () => ({ socket: await openHostSocket(`ws://127.0.0.1:${st!.port}/host`), token: st!.token }), hello: () => ({ window: 'live', folders: [{ path: dir, name: 'live' }] }) });
    await client.start();
    expect(client.info?.pid).toBe(child.pid);
    await client.request('servers/set', { servers: [{ url: gw, host: new URL(gw).host, id: 'me', token: 'zt_live' }] });
    const [status] = await client.request<Array<Record<string, unknown>>>('servers/status', { url: gw });
    expect(status).toMatchObject({ state: 'direct', api: '/api/v1', me: { id: 'user:me' } });
    const reply = await client.request<{ status: number; body?: unknown }>('api/request', { server: gw, method: 'GET', path: '/deployments' });
    expect(reply).toMatchObject({ status: 200, body: [{ id: 'dep_1', name: 'echo' }] });
    expect(await client.request('policy/set', { permissionPolicy: 'ask', editorAccess: 'read', shared: {}, detached: [], consent: { bypass: {}, grants: {}, window: [] } })).toEqual({});
    expect(seen.filter((s) => s.url !== '/api/v1/discovery').every((s) => s.auth === 'Bearer zt_live')).toBe(true);
    client.close();
    gateway.close();
  }, 30_000);
});
