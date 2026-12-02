import { describe, expect, it } from 'vitest';
import { HostClient, type HostSocket } from './hostClient.js';

interface Frame { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: unknown }

/** A host on the other end of an in-memory socket: answers hello when the token matches. */
class FakeHost {
  sockets: Array<{ toClient: (t: string) => void; close: (code: number) => void; frames: Frame[] }> = [];
  hellos: Array<Record<string, unknown>> = [];
  answers = new Map<number, unknown>();

  constructor(private readonly token: string) {}

  dial = async (): Promise<{ socket: HostSocket; token: string }> => {
    const msgCbs: Array<(t: string) => void> = [];
    const closeCbs: Array<(c: number, r: string) => void> = [];
    const conn = {
      frames: [] as Frame[],
      toClient: (t: string) => { for (const cb of msgCbs) cb(t); },
      close: (code: number) => { for (const cb of closeCbs) cb(code, ''); },
    };
    this.sockets.push(conn);
    const socket: HostSocket = {
      send: (text) => {
        const f = JSON.parse(text) as Frame;
        conn.frames.push(f);
        queueMicrotask(() => this.receive(conn, f));
      },
      onMessage: (cb) => { msgCbs.push(cb); },
      onClose: (cb) => { closeCbs.push(cb); },
      close: () => conn.close(1000),
    };
    return { socket, token: this.token };
  };

  private receive(conn: FakeHost['sockets'][number], f: Frame): void {
    if (f.method === 'hello') {
      this.hellos.push(f.params ?? {});
      if (f.params?.token !== 'right') { conn.close(4401); return; }
      conn.toClient(JSON.stringify({ jsonrpc: '2.0', id: f.id, result: { version: '0.1.0', pid: 7 } }));
    } else if (f.method === 'servers/status') {
      conn.toClient(JSON.stringify({ jsonrpc: '2.0', id: f.id, result: [{ state: 'direct' }] }));
    } else if (f.method === undefined && f.id !== undefined) {
      this.answers.set(f.id, f.result ?? f.error);
    }
  }
}

const tick = () => new Promise((r) => setTimeout(r, 5));

describe('HostClient', () => {
  it('says hello with the token, then requests both ways', async () => {
    const host = new FakeHost('right');
    let readies = 0;
    const client = new HostClient({ dial: host.dial, hello: () => ({ window: 'w1' }), onReady: () => { readies++; }, sleep: async () => {} });
    client.handle('ui/confirm', (p) => ({ ok: (p as { action: string }).action === 'Delete' }));
    await client.start();
    expect(host.hellos[0]).toEqual({ window: 'w1', token: 'right' });
    expect(client.info).toEqual({ version: '0.1.0', pid: 7 });
    expect(readies).toBe(1);
    expect(await client.request('servers/status', {})).toEqual([{ state: 'direct' }]);

    host.sockets[0].toClient(JSON.stringify({ jsonrpc: '2.0', id: 42, method: 'ui/confirm', params: { action: 'Delete' } }));
    host.sockets[0].toClient(JSON.stringify({ jsonrpc: '2.0', id: 43, method: 'ui/nothing', params: {} }));
    await tick();
    expect(host.answers.get(42)).toEqual({ ok: true });
    expect(host.answers.get(43)).toMatchObject({ code: -32601 });

    const seen: unknown[] = [];
    client.on('chat/out', (p) => seen.push(p));
    host.sockets[0].toClient(JSON.stringify({ jsonrpc: '2.0', method: 'chat/out', params: { panel: 'p', out: { type: 'state' } } }));
    expect(seen).toEqual([{ panel: 'p', out: { type: 'state' } }]);
    client.close();
  });

  it('refuses a host that closes on hello', async () => {
    const host = new FakeHost('wrong');
    const client = new HostClient({ dial: host.dial, hello: () => ({ window: 'w' }), sleep: async () => {} });
    await expect(client.start()).rejects.toThrow(/4401/);
  });

  it('reconnects after a drop: hello again, state restored, waiting requests go through', async () => {
    const host = new FakeHost('right');
    let readies = 0;
    const client = new HostClient({ dial: host.dial, hello: () => ({ window: 'w' }), onReady: () => { readies++; }, sleep: async () => {} });
    const states: boolean[] = [];
    client.onState((r) => states.push(r));
    await client.start();
    host.sockets[0].close(1006);
    expect(client.ready).toBe(false);
    const answer = client.request('servers/status', {}, 2000);
    await tick();
    expect(host.hellos.length).toBe(2);
    expect(readies).toBe(2);
    expect(await answer).toEqual([{ state: 'direct' }]);
    expect(states).toEqual([true, false, true]);
    client.close();
  });

  it('fails what is in flight when the connection drops', async () => {
    const host = new FakeHost('right');
    const client = new HostClient({ dial: host.dial, hello: () => ({ window: 'w' }), sleep: () => new Promise(() => {}) });
    await client.start();
    const pending = client.request('chat/attach', { panel: 'p' });
    host.sockets[0].close(1006);
    await expect(pending).rejects.toThrow(/lost/);
    client.close();
  });
});
