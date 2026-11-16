import { describe, expect, it, vi } from 'vitest';
import { AcpClient, isEditorDelegation } from './client.js';
import type { JsonRpcTransport } from './jsonRpc.js';
import type { LocalAccess, ProcessSpawner, SpawnedProcess } from './localAccess.js';
import type { RequestPermissionRequest } from './protocol.js';

/** A gateway in the path: it greets, answers our handshake, and later asks on a sub-agent's behalf with ids we never minted. */
function gateway() {
  let onMsg: (p: string) => void = () => {};
  const outbound: Record<string, unknown>[] = [];
  const transport: JsonRpcTransport = {
    send: (payload) => {
      const msg = JSON.parse(payload) as Record<string, unknown>;
      outbound.push(msg);
      if (msg.method === 'initialize') onMsg(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }));
      if (msg.method === 'session/new') onMsg(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'ses_root' } }));
    },
    onMessage: (cb) => { onMsg = cb; },
    onClose: () => {},
    close: () => {},
  };
  const ask = (id: string, method: string, params: unknown): void => onMsg(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
  const answer = (id: string) => vi.waitFor(() => {
    const m = outbound.find((x) => x.id === id);
    expect(m).toBeDefined();
    return m!;
  });
  return { transport, outbound, ask, answer };
}

const delegation: RequestPermissionRequest = {
  sessionId: 'ses_root',
  toolCall: {
    toolCallId: 'editor-ses_w', title: 'Let developer (ses_w) use your editor: fix the failing test', kind: 'other', status: 'pending',
    rawInput: { delegate: 'editor', worker: 'ses_w', role: 'developer', tools: ['read_text_file', 'write_text_file', 'terminal_create'] },
  },
  options: [
    { optionId: 'allow', name: 'Allow until it finishes', kind: 'allow_once' },
    { optionId: 'reject', name: "Don't allow", kind: 'reject_once' },
  ],
};

function spawner(): ProcessSpawner & { specs: unknown[] } {
  const specs: unknown[] = [];
  return {
    specs,
    spawn(spec) {
      specs.push(spec);
      const exit: Array<(e: { exitCode: number | null; signal: string | null }) => void> = [];
      const proc: SpawnedProcess = {
        onData: () => {},
        onExit: (cb) => { exit.push(cb); setTimeout(() => cb({ exitCode: 0, signal: null }), 0); },
        kill: () => {},
        release: () => {},
      };
      return proc;
    },
  };
}

function editor(): { access: LocalAccess; gate: ReturnType<typeof vi.fn>; disk: Record<string, string> } {
  const disk: Record<string, string> = { '/w/src/main.rs': 'fn main() {}' };
  const gate = vi.fn(async () => true);
  return {
    disk,
    gate,
    access: {
      roots: ['/w'],
      gate: { ask: gate },
      files: { read: async (p) => disk[p] ?? '', write: async (p, c) => { disk[p] = c; } },
      write: true,
      spawner: spawner(),
    },
  };
}

describe('editor delegation over a zip-ties gateway', () => {
  it('recognises the delegation by its rawInput and nothing else', () => {
    expect(isEditorDelegation(delegation)).toBe(true);
    expect(isEditorDelegation({ ...delegation, toolCall: { toolCallId: 't', rawInput: { command: 'ls' } } })).toBe(false);
    expect(isEditorDelegation(undefined)).toBe(false);
  });

  it('asks the user, then serves the sub-agent through the same local handlers as the agent itself', async () => {
    const g = gateway();
    const ed = editor();
    const asked: RequestPermissionRequest[] = [];
    const client = new AcpClient({
      transport: g.transport,
      localAccess: ed.access,
      permissionPolicy: 'allow_once',
      onPermissionRequest: async (req) => { asked.push(req); return 'allow'; },
    });
    await client.initialize();
    await client.newSession();
    expect(g.outbound[0]).toMatchObject({ method: 'initialize', params: { clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: true } } });

    g.ask('zt-north-1', 'session/request_permission', delegation);
    expect(await g.answer('zt-north-1')).toMatchObject({ result: { outcome: { outcome: 'selected', optionId: 'allow' } } });
    expect(asked).toHaveLength(1);

    g.ask('zt-north-2', 'fs/read_text_file', { sessionId: 'ses_root', path: 'src/main.rs' });
    expect(await g.answer('zt-north-2')).toMatchObject({ result: { content: 'fn main() {}' } });

    g.ask('zt-north-3', 'fs/write_text_file', { sessionId: 'ses_root', path: 'src/lib.rs', content: 'pub fn x() {}' });
    expect(await g.answer('zt-north-3')).toMatchObject({ result: {} });
    expect(ed.disk['/w/src/lib.rs']).toBe('pub fn x() {}');

    g.ask('zt-north-4', 'terminal/create', { sessionId: 'ses_root', command: 'cargo', args: ['test'] });
    expect(await g.answer('zt-north-4')).toMatchObject({ result: { terminalId: 'term-1' } });
    expect((ed.access.spawner as ReturnType<typeof spawner>).specs[0]).toMatchObject({ command: 'cargo', args: ['test'], cwd: '/w' });

    // every one of those went through the developer's gate, delegation or not
    expect(ed.gate.mock.calls.map((c) => (c[0] as { capability: string }).capability)).toEqual(['read', 'write', 'execute']);
  });

  it('refuses a path outside the workspace for a delegated read as for any other', async () => {
    const g = gateway();
    const ed = editor();
    const client = new AcpClient({ transport: g.transport, localAccess: ed.access, onPermissionRequest: async () => 'allow' });
    await client.initialize();
    g.ask('zt-north-9', 'fs/read_text_file', { sessionId: 'ses_root', path: '../etc/passwd' });
    expect(await g.answer('zt-north-9')).toMatchObject({ error: { message: expect.stringMatching(/outside this window's workspace/) } });
    expect(ed.gate).not.toHaveBeenCalled();
  });
});
