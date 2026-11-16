import { describe, expect, it, vi } from 'vitest';
import type { ZtTransport } from './wsTransport.js';

const gateways: Array<(msg: { id?: number; method?: string }, reply: (m: unknown) => void) => void> = [];
const connects = { n: 0 };
vi.mock('./wsTransport.js', () => ({
  connectZtWs: () => {
    connects.n++;
    const serve = gateways.shift() ?? (() => {});
    let deliver: (p: string) => void = () => {};
    let closed = false;
    const t: ZtTransport & { closed: () => boolean } = {
      send: (payload) => serve(JSON.parse(payload), (m) => queueMicrotask(() => deliver(JSON.stringify(m)))),
      onMessage: (cb) => { deliver = cb; },
      onClose: () => {},
      close: () => { closed = true; },
      closeInfo: () => (closed ? { code: 1000, reason: 'client closed' } : undefined),
      closed: () => closed,
    };
    return Promise.resolve(t);
  },
}));

const { RoomEditorLink } = await import('./roomEditor.js');
const api = { socket: () => Promise.resolve({ url: 'ws://x', headers: {}, tls: {} }) } as never;

function answer(msg: { id?: number; method?: string }, reply: (m: unknown) => void, roster: boolean): void {
  if (msg.method === 'initialize') reply({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  if (msg.method === 'session/new') {
    reply({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'grp_1' } });
    if (roster) reply({ jsonrpc: '2.0', method: '_zipties/clients', params: { clients: [{ id: 'room#1', name: 'VS Code', workspace: '/w' }] } });
  }
}

describe('RoomEditorLink', () => {
  it('lends on a gateway that sends the roster', async () => {
    gateways.push((m, r) => answer(m, r, true));
    const seen: unknown[] = [];
    const link = new RoomEditorLink(api, 'grp_1', () => ({ cwd: '/w' }), (c) => seen.push(c));
    link.start();
    await vi.waitFor(() => expect(link.supported).toBe(true));
    expect(link.clients.map((c) => c.id)).toEqual(['room#1']);
    link.dispose();
  });

  it('lets go of an older gateway that never lends editors, and does not come back', async () => {
    vi.useFakeTimers();
    gateways.push((m, r) => answer(m, r, false));
    const link = new RoomEditorLink(api, 'grp_1', () => ({ cwd: '/w' }), () => {});
    const before = connects.n;
    link.start();
    await vi.advanceTimersByTimeAsync(3500);
    expect(link.supported).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(connects.n - before).toBe(1);
    link.dispose();
    vi.useRealTimers();
  });
});
