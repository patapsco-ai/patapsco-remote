import { afterEach, describe, expect, it } from 'vitest';
import type { HostClient } from '../core/backend/hostClient.js';
import { ZipTiesClient } from './api.js';
import { feedFor } from './feed.js';
import { hostSocket, setHostTransport } from './hostTransport.js';

/** Enough of HostClient for the transport: requests recorded and answered, notifications pushed by the test. */
function fakeHost(answer: (method: string, params: Record<string, unknown>) => unknown) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const listeners = new Map<string, Array<(p: unknown) => void>>();
  const stateCbs: Array<(r: boolean) => void> = [];
  const host = {
    ready: true,
    request: async (method: string, params: Record<string, unknown>) => { calls.push({ method, params }); return answer(method, params); },
    on: (m: string, cb: (p: unknown) => void) => { listeners.set(m, [...(listeners.get(m) ?? []), cb]); return () => {}; },
    onState: (cb: (r: boolean) => void) => { stateCbs.push(cb); return () => {}; },
  };
  const push = (m: string, p: unknown) => { for (const cb of listeners.get(m) ?? []) cb(p); };
  const state = (r: boolean) => { host.ready = r; for (const cb of stateCbs) cb(r); };
  return { client: host as unknown as HostClient, calls, push, state };
}

const endpoint = { server: 'https://h.example', api: '/api/v1', via: 'direct' as const, auth: { authorize: '', redeem: '', consent: '' } };

afterEach(() => setHostTransport(undefined));

describe('zip-ties through the host', () => {
  it('sends every REST call as api/request and reads the answer back', async () => {
    const h = fakeHost((method, p) => method === 'api/request' && p.path === '/whoami'
      ? { status: 200, contentType: 'application/json', b64: Buffer.from(JSON.stringify({ id: 'user:me' })).toString('base64') }
      : { status: 404, b64: Buffer.from('{"error":{"message":"no such chat"}}').toString('base64') });
    setHostTransport(h.client);
    const api = new ZipTiesClient('https://h.example', endpoint);
    expect(await api.whoami()).toEqual({ id: 'user:me' });
    await expect(api.session('s1')).rejects.toThrow(/no such chat/);
    await api.postGroupMessage('g2', 'Plans').catch(() => undefined);
    expect(h.calls[0]).toEqual({ method: 'api/request', params: { server: 'https://h.example', method: 'GET', path: '/whoami', binary: true, headers: {} } });
    expect(h.calls[2].params).toMatchObject({ method: 'POST', path: '/groups/g2/messages', body: { text: 'Plans' } });
  });

  it('feeds subscribe through the host and again after it reconnects', async () => {
    let n = 0;
    const h = fakeHost((method) => (method === 'feed/subscribe' ? { sub: `s${++n}` } : {}));
    setHostTransport(h.client);
    const feed = feedFor(new ZipTiesClient('https://h.example', endpoint));
    const got: unknown[][] = [];
    const stop = feed.subscribe('deployments', (items) => got.push(items));
    await new Promise((r) => setTimeout(r, 0));
    h.push('feed/snapshot', { sub: 's1', items: [{ id: 'dep_1' }] });
    expect(got).toEqual([[{ id: 'dep_1' }]]);
    expect(feed.snapshot('deployments')).toEqual([{ id: 'dep_1' }]);
    h.state(false);
    h.state(true);
    await new Promise((r) => setTimeout(r, 0));
    h.push('feed/snapshot', { sub: 's1', items: [{ id: 'stale' }] });
    h.push('feed/snapshot', { sub: 's2', items: [{ id: 'dep_2' }] });
    expect(got.at(-1)).toEqual([{ id: 'dep_2' }]);
    stop();
    await new Promise((r) => setTimeout(r, 0));
    expect(h.calls.filter((c) => c.method === 'feed/subscribe').map((c) => c.params)).toEqual([
      { server: 'https://h.example', topic: 'deployments' }, { server: 'https://h.example', topic: 'deployments' }]);
    expect(h.calls.at(-1)).toEqual({ method: 'feed/unsubscribe', params: { sub: 's2' } });
    feed.close();
  });

  it('relays a socket: binary as base64, text as text, the close as it came', async () => {
    const h = fakeHost((method) => (method === 'socket/open' ? { sub: 'k1' } : {}));
    setHostTransport(h.client);
    const duplex = await hostSocket(h.client, 'https://h.example', '/sessions/s1/terminal');
    const frames: Array<[string, boolean]> = [];
    duplex.onMessage((d, binary) => frames.push([binary ? `bin:${(d as Buffer).toString()}` : String(d), binary]));
    let closed: [number, string] | undefined;
    duplex.onClose((c, r) => { closed = [c, r]; });
    h.push('socket/data', { sub: 'k1', b64: Buffer.from('$ ').toString('base64') });
    h.push('socket/data', { sub: 'k1', text: '{"type":"exit"}' });
    await new Promise((r) => setTimeout(r, 0));
    duplex.send(Buffer.from('ls\n'));
    duplex.send('{"type":"resize"}');
    h.push('socket/closed', { sub: 'k1', code: 4403, reason: 'not yours' });
    expect(frames).toEqual([['bin:$ ', true], ['{"type":"exit"}', false]]);
    expect(closed).toEqual([4403, 'not yours']);
    expect(h.calls.slice(1).map((c) => c.params)).toEqual([{ sub: 'k1', b64: Buffer.from('ls\n').toString('base64') }, { sub: 'k1', text: '{"type":"resize"}' }]);
  });
});
