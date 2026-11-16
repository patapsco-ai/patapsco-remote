import { describe, expect, it, vi } from 'vitest';
import { AcpClient, toPromptBlocks, type PermissionPolicy } from './client.js';
import type { JsonRpcTransport } from './jsonRpc.js';
import type { InitializeResponse, RequestPermissionRequest, SessionUpdate } from './protocol.js';

function agent(opts: {
  init?: Partial<InitializeResponse>;
  sessionId?: string;
  onPrompt?: (push: (u: SessionUpdate) => void) => void;
  stopReason?: string;
  promptError?: { code: number; message: string };
  holdPrompt?: boolean;
  ackCancel?: boolean;
  pages?: Array<{ sessions?: Array<Record<string, unknown>>; nextCursor?: string | null }>;
}) {
  let onMsg: (p: string) => void = () => {};
  let onClose: (e?: Error) => void = () => {};
  const outbound: Record<string, unknown>[] = [];
  const listed: Array<string | undefined> = [];
  const closed = { local: false };
  let held: unknown;

  const push = (update: SessionUpdate): void => {
    onMsg(JSON.stringify({
      jsonrpc: '2.0', method: 'session/update',
      params: { sessionId: opts.sessionId ?? 's1', update },
    }));
  };
  const ask = (id: number, method: string, params: unknown): void => {
    onMsg(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
  };

  const transport: JsonRpcTransport = {
    send: (payload) => {
      const msg = JSON.parse(payload) as Record<string, unknown>;
      outbound.push(msg);
      const reply = (result: unknown): void => onMsg(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
      switch (msg.method) {
        case 'initialize':
          reply({ protocolVersion: 1, ...opts.init });
          return;
        case 'session/new':
          reply({ sessionId: opts.sessionId ?? 's1' });
          return;
        case 'session/load':
          opts.onPrompt?.(push);
          reply(null);
          return;
        case 'session/list': {
          const params = msg.params as { cursor?: string } | undefined;
          const pages = opts.pages ?? [];
          const i = params?.cursor ? Number(params.cursor) : 0;
          listed.push(params?.cursor);
          reply(pages[i] ?? { sessions: [] });
          return;
        }
        case 'session/prompt':
          opts.onPrompt?.(push);
          if (opts.holdPrompt) { held = msg.id; return; }
          setTimeout(() => {
            if (opts.promptError) {
              onMsg(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: opts.promptError }));
              return;
            }
            reply({ stopReason: opts.stopReason ?? 'end_turn' });
          }, 0);
          return;
        case 'session/cancel':
          if (opts.ackCancel !== false && held !== undefined) {
            onMsg(JSON.stringify({ jsonrpc: '2.0', id: held, result: { stopReason: 'cancelled' } }));
          }
          return;
        case 'authenticate':
          reply(null);
          return;
        default:
          if (msg.id !== undefined) reply(null);
      }
    },
    onMessage: (cb) => { onMsg = cb; },
    onClose: (cb) => { onClose = cb; },
    close: () => { closed.local = true; onClose(); },
  };
  return { transport, outbound, push, ask, closed, listed };
}

const collect = () => {
  const cap = { text: '', thoughts: [] as Array<{ text: string }>, calls: [] as unknown[], notices: [] as string[], stop: '' };
  return {
    cap,
    hooks: {
      onContentDelta: (t: string) => { cap.text += t; },
      onThoughts: (t: Array<{ text: string }>) => { cap.thoughts = t; },
      onToolCalls: (c: unknown[]) => { cap.calls = c; },
      onNotice: (t: string) => { cap.notices.push(t); },
      onStopReason: (r: string) => { cap.stop = r; },
    },
  };
};

describe('AcpClient handshake', () => {
  it('declares form questions only when it can show one, and answers with the question id', async () => {
    const plain = agent({});
    await new AcpClient({ transport: plain.transport }).initialize();
    expect(plain.outbound[0]).toMatchObject({ params: { clientCapabilities: { fs: {}, terminal: false } } });
    expect((plain.outbound[0].params as { clientCapabilities: Record<string, unknown> }).clientCapabilities.elicitation).toBeUndefined();

    const forms = agent({});
    const asked: Array<{ message: string; id: unknown }> = [];
    const a = new AcpClient({
      transport: forms.transport,
      onElicitation: async (req, id) => { asked.push({ message: req.message, id }); return { action: 'accept', content: { color: 'red' } }; },
    });
    await a.initialize();
    expect(forms.outbound[0]).toMatchObject({ params: { clientCapabilities: { elicitation: { form: {} } } } });
    forms.ask(7, 'elicitation/create', { sessionId: 's1', message: 'red or blue?', requestedSchema: { properties: { color: { type: 'string', enum: ['red', 'blue'] } } } });
    await new Promise((r) => setTimeout(r, 0));
    expect(asked).toEqual([{ message: 'red or blue?', id: 7 }]);
    expect(forms.outbound.find((m) => m.id === 7)).toMatchObject({ result: { action: 'accept', content: { color: 'red' } } });
  });

  it('cancels a form question when no surface can show it', async () => {
    const g = agent({});
    const a = new AcpClient({ transport: g.transport });
    await a.initialize();
    g.ask(8, 'elicitation/create', { message: 'which one?' });
    await new Promise((r) => setTimeout(r, 0));
    expect(g.outbound.find((m) => m.id === 8)).toMatchObject({ result: { action: 'cancel' } });
  });

  it('advertises the highest version it speaks, in both capability spellings', async () => {
    const a = agent({});
    await new AcpClient({ transport: a.transport }).initialize();
    expect(a.outbound[0]).toMatchObject({
      method: 'initialize',
      params: {
        protocolVersion: 2,
        clientCapabilities: { fs: {}, terminal: false },
        capabilities: { fs: {}, terminal: false },
        info: { name: 'vscode' },
      },
    });
  });

  it('names itself in both info spellings, because hermes tells the model who is driving', async () => {
    const a = agent({});
    await new AcpClient({ transport: a.transport }).initialize();
    expect(a.outbound[0]).toMatchObject({
      params: {
        clientInfo: { name: 'vscode' },
        info: { name: 'vscode' },
      },
    });
  });

  it('accepts a v1 agent that answers below what was advertised', async () => {
    const a = agent({ init: { protocolVersion: 1 } });
    const c = new AcpClient({ transport: a.transport });
    await c.initialize();
    expect(c.protocolVersion).toBe(1);
  });

  it('speaks v2 when the agent answers v2', async () => {
    const a = agent({ init: { protocolVersion: 2 } });
    const c = new AcpClient({ transport: a.transport });
    await c.initialize();
    expect(c.protocolVersion).toBe(2);
  });

  it('can be pinned to v1 so it never advertises the draft', async () => {
    const a = agent({});
    const c = new AcpClient({ transport: a.transport, maxProtocolVersion: 1 });
    await c.initialize();
    expect(a.outbound[0]).toMatchObject({ params: { protocolVersion: 1 } });
    expect(c.protocolVersion).toBe(1);
  });

  it('reads the v2 capability and info spellings', async () => {
    const a = agent({ init: {
      protocolVersion: 2,
      capabilities: { loadSession: true },
      info: { name: 'v2-agent', version: '9' },
    } });
    const c = new AcpClient({ transport: a.transport });
    await c.initialize();
    expect(c.agentCapabilities?.loadSession).toBe(true);
  });

  it('keeps the agent capabilities it was told', async () => {
    const a = agent({ init: { agentCapabilities: { loadSession: true, promptCapabilities: { image: true } } } });
    const c = new AcpClient({ transport: a.transport });
    const res = await c.initialize();
    expect(res.agentCapabilities?.loadSession).toBe(true);
    expect(c.capabilities).toBe(res);
  });

  it('refuses an agent that answers with a newer protocol version', async () => {
    const a = agent({ init: { protocolVersion: 3 } });
    await expect(new AcpClient({ transport: a.transport }).initialize())
      .rejects.toThrow(/speaks ACP v3/);
  });

  it('refuses a response with no protocolVersion', async () => {
    const a = agent({ init: { protocolVersion: undefined as unknown as number } });
    await expect(new AcpClient({ transport: a.transport }).initialize())
      .rejects.toThrow(/no protocolVersion/);
  });

  it('opens a session on demand', async () => {
    const a = agent({ sessionId: 'sess-9' });
    const c = new AcpClient({ transport: a.transport });
    await c.initialize();
    expect(await c.newSession()).toBe('sess-9');
    expect(c.activeSession).toBe('sess-9');
  });
});

describe('AcpClient prompt', () => {
  it('opens a session implicitly and streams the turn', async () => {
    const a = agent({
      onPrompt: (push) => {
        push({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hmm' } });
        push({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'answer' } });
      },
    });
    const c = new AcpClient({ transport: a.transport });
    await c.initialize();
    const { cap, hooks } = collect();
    expect(await c.prompt('go', undefined, hooks)).toBe('end_turn');
    expect(cap.text).toBe('answer');
    expect(cap.thoughts.map((t) => t.text)).toEqual(['hmm']);
    expect(cap.stop).toBe('end_turn');
    expect(a.outbound.map((m) => m.method)).toEqual(['initialize', 'session/new', 'session/prompt']);
  });

  it('sends the prompt as content blocks', async () => {
    const a = agent({});
    const c = new AcpClient({ transport: a.transport });
    await c.initialize();
    await c.prompt('hello', undefined, collect().hooks);
    expect(a.outbound.at(-1)).toMatchObject({
      method: 'session/prompt',
      params: { sessionId: 's1', prompt: [{ type: 'text', text: 'hello' }] },
    });
  });

  it('surfaces the agent stop reason', async () => {
    const a = agent({ stopReason: 'max_tokens' });
    const c = new AcpClient({ transport: a.transport });
    await c.initialize();
    expect(await c.prompt('go', undefined, collect().hooks)).toBe('max_tokens');
  });

  it('rejects when the agent errors the prompt', async () => {
    const a = agent({ promptError: { code: -32000, message: 'model unavailable' } });
    const c = new AcpClient({ transport: a.transport });
    await c.initialize();
    await expect(c.prompt('go', undefined, collect().hooks)).rejects.toThrow(/model unavailable/);
  });

  it('cancels the session when the caller aborts and waits for the cancelled stop', async () => {
    const a = agent({ holdPrompt: true });
    const c = new AcpClient({ transport: a.transport });
    await c.initialize();
    await c.newSession();
    const ctrl = new AbortController();
    const p = c.prompt('go', undefined, collect().hooks, ctrl.signal);
    ctrl.abort();
    expect(a.outbound.some((m) => m.method === 'session/cancel')).toBe(true);
    await expect(p).resolves.toBe('cancelled');
    expect(a.closed.local).toBe(false);
  });

  it('does not send a prompt the caller already stopped', async () => {
    const a = agent({});
    const c = new AcpClient({ transport: a.transport });
    await c.initialize();
    const ctrl = new AbortController();
    const p = c.prompt('go', undefined, collect().hooks, ctrl.signal);
    ctrl.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(a.outbound.some((m) => m.method === 'session/prompt')).toBe(false);
    expect(a.outbound.some((m) => m.method === 'session/cancel')).toBe(false);
  });

  it('gives up on an agent that never answers the cancel and drops the connection', async () => {
    const a = agent({ holdPrompt: true, ackCancel: false });
    const c = new AcpClient({ transport: a.transport, cancelGraceMs: 20 });
    await c.initialize();
    await c.newSession();
    const ctrl = new AbortController();
    const p = c.prompt('go', undefined, collect().hooks, ctrl.signal);
    ctrl.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(a.closed.local).toBe(true);
  });

  it('ignores notifications addressed to another session', async () => {
    const a = agent({ sessionId: 'mine' });
    const c = new AcpClient({ transport: a.transport });
    await c.initialize();
    await c.newSession();
    const { cap, hooks } = collect();
    const p = c.prompt('go', undefined, hooks);
    a.push({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'mine' } });
    await p;
    expect(cap.text).toBe('mine');
  });
});

describe('AcpClient available commands', () => {
  const listen = (): { seen: Array<[string, unknown]>; onAvailableCommands: (id: string, c: unknown) => void } => {
    const seen: Array<[string, unknown]> = [];
    return { seen, onAvailableCommands: (id, c) => { seen.push([id, c]); } };
  };

  it('reports the commands the agent advertises', async () => {
    const a = agent({});
    const l = listen();
    const c = new AcpClient({ transport: a.transport, onAvailableCommands: l.onAvailableCommands });
    await c.initialize();
    await c.newSession();
    a.push({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'plan', description: 'Plan it', input: { hint: 'goal' } }] });
    expect(l.seen).toEqual([['s1', [{ name: 'plan', description: 'Plan it', input: { hint: 'goal' } }]]]);
  });

  it('reports commands for a session other than the active one', async () => {
    const a = agent({ sessionId: 'other' });
    const l = listen();
    const c = new AcpClient({ transport: a.transport, onAvailableCommands: l.onAvailableCommands });
    await c.initialize();
    c.useSession('mine');
    a.push({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'web' }] });
    expect(l.seen).toEqual([['other', [{ name: 'web' }]]]);
  });

  it('ignores an update with no command array', async () => {
    const a = agent({});
    const l = listen();
    const c = new AcpClient({ transport: a.transport, onAvailableCommands: l.onAvailableCommands });
    await c.initialize();
    a.push({ sessionUpdate: 'available_commands_update' } as unknown as SessionUpdate);
    expect(l.seen).toEqual([]);
  });
});

describe('AcpClient session/load', () => {
  it('replays history through the same hooks', async () => {
    const a = agent({
      init: { agentCapabilities: { loadSession: true } },
      onPrompt: (push) => push({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'replayed' } }),
    });
    const c = new AcpClient({ transport: a.transport });
    await c.initialize();
    const { cap, hooks } = collect();
    await c.loadSession('s1', hooks);
    expect(cap.text).toBe('replayed');
  });

  it('calls session/resume instead of session/load on a v2 agent', async () => {
    const a = agent({ init: { protocolVersion: 2 } });
    const c = new AcpClient({ transport: a.transport });
    await c.initialize();
    const { hooks } = collect();
    await c.loadSession('s1', hooks);
    expect(a.outbound.map((m) => m.method)).toContain('session/resume');
    expect(a.outbound.map((m) => m.method)).not.toContain('session/load');
  });

  it('reattaches on v2 without a loadSession capability', async () => {
    const a = agent({ init: { protocolVersion: 2, capabilities: {} } });
    const c = new AcpClient({ transport: a.transport });
    await c.initialize();
    const { hooks } = collect();
    await expect(c.loadSession('s1', hooks)).resolves.toBeUndefined();
  });

  it('refuses when the agent never advertised loadSession', async () => {
    const a = agent({});
    const c = new AcpClient({ transport: a.transport });
    await c.initialize();
    await expect(c.loadSession('s1', collect().hooks)).rejects.toThrow(/does not support session\/load/);
  });
});

describe('AcpClient permissions', () => {
  const permission = (): RequestPermissionRequest => ({
    sessionId: 's1',
    toolCall: { toolCallId: 't1', title: 'rm -rf /tmp/x' },
    options: [
      { optionId: 'no', name: 'Reject', kind: 'reject_once' },
      { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
      { optionId: 'always', name: 'Always', kind: 'allow_always' },
    ],
  });

  async function decide(policy: PermissionPolicy, onPermissionRequest?: () => Promise<string | null>) {
    const a = agent({});
    const c = new AcpClient({ transport: a.transport, permissionPolicy: policy, onPermissionRequest });
    await c.initialize();
    const { cap, hooks } = collect();
    const p = c.prompt('go', undefined, hooks);
    a.ask(500, 'session/request_permission', permission());
    await p;
    await vi.waitFor(() => expect(a.outbound.some((m) => m.id === 500)).toBe(true));
    return { reply: a.outbound.find((m) => m.id === 500), cap };
  }

  it('picks the allow_once option under the default policy', async () => {
    const { reply, cap } = await decide('allow_once');
    expect(reply).toMatchObject({ result: { outcome: { outcome: 'selected', optionId: 'yes' } } });
    expect(cap.notices.join(' ')).toMatch(/Auto-approved rm -rf/);
  });

  it('cancels under the deny policy and says why', async () => {
    const { reply, cap } = await decide('deny');
    expect(reply).toMatchObject({ result: { outcome: { outcome: 'cancelled' } } });
    expect(cap.notices.join(' ')).toMatch(/permission policy is "deny"/);
  });

  it('delegates to the handler under the ask policy', async () => {
    const { reply } = await decide('ask', () => Promise.resolve('always'));
    expect(reply).toMatchObject({ result: { outcome: { outcome: 'selected', optionId: 'always' } } });
  });

  it('cancels under ask when the user declines', async () => {
    const { reply } = await decide('ask', () => Promise.resolve(null));
    expect(reply).toMatchObject({ result: { outcome: { outcome: 'cancelled' } } });
  });

  it('cancels under ask when the surface has no prompt', async () => {
    const { reply, cap } = await decide('ask');
    expect(reply).toMatchObject({ result: { outcome: { outcome: 'cancelled' } } });
    expect(cap.notices.join(' ')).toMatch(/no permission prompt/);
  });

  it('refuses a filesystem read it never advertised', async () => {
    const a = agent({});
    const c = new AcpClient({ transport: a.transport });
    await c.initialize();
    a.ask(600, 'fs/read_text_file', { sessionId: 's1', path: '/etc/passwd' });
    await vi.waitFor(() => expect(a.outbound.some((m) => m.id === 600)).toBe(true));
    expect(a.outbound.find((m) => m.id === 600)?.error).toMatchObject({ message: /no filesystem/ });
  });
});

const LISTS = { agentCapabilities: { sessionCapabilities: { list: {}, fork: {}, resume: {} } } };

describe('AcpClient session/list', () => {
  it('says nothing rather than none when the agent cannot list', async () => {
    const a = agent({});
    const c = new AcpClient({ transport: a.transport });
    await c.initialize();
    expect(c.canListSessions()).toBe(false);
    expect(await c.listRemoteSessions()).toBeNull();
  });

  it('pages through nextCursor until it stops', async () => {
    const a = agent({ init: LISTS, pages: [
      { sessions: [{ sessionId: 'S1' }], nextCursor: '1' },
      { sessions: [{ sessionId: 'S2' }], nextCursor: '2' },
      { sessions: [{ sessionId: 'S3' }] },
    ] });
    const c = new AcpClient({ transport: a.transport });
    await c.initialize();
    expect((await c.listRemoteSessions())?.map((s) => s.sessionId)).toEqual(['S1', 'S2', 'S3']);
    expect(a.listed).toEqual([undefined, '1', '2']);
  });

  it("follows hermes' cursor, which is the last session id of the page", async () => {
    const all = ['S1', 'S2', 'S3', 'S4', 'S5'];
    const page = (from: number): { sessions: Array<Record<string, unknown>>; nextCursor?: string } => {
      const slice = all.slice(from, from + 2);
      const last = slice[slice.length - 1];
      return { sessions: slice.map((sessionId) => ({ sessionId })), ...(from + 2 < all.length ? { nextCursor: last } : {}) };
    };
    let onMsg: (p: string) => void = () => {};
    const cursors: Array<string | undefined> = [];
    const transport = {
      send: (payload: string) => {
        const msg = JSON.parse(payload) as { id: number; method: string; params?: { cursor?: string } };
        const reply = (result: unknown): void => onMsg(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
        if (msg.method === 'initialize') return reply({ protocolVersion: 1, ...LISTS });
        if (msg.method !== 'session/list') return reply(null);
        cursors.push(msg.params?.cursor);
        reply(page(msg.params?.cursor ? all.indexOf(msg.params.cursor) + 1 : 0));
      },
      onMessage: (cb: (p: string) => void) => { onMsg = cb; },
      onClose: () => {},
      close: () => {},
    };
    const c = new AcpClient({ transport });
    await c.initialize();
    expect((await c.listRemoteSessions())?.map((x) => x.sessionId)).toEqual(all);
    expect(cursors).toEqual([undefined, 'S2', 'S4']);
  });

  it('stops rather than looping when the agent repeats a cursor', async () => {
    const a = agent({ init: LISTS, pages: [{ sessions: [{ sessionId: 'S1' }], nextCursor: '0' }] });
    const c = new AcpClient({ transport: a.transport });
    await c.initialize();
    expect((await c.listRemoteSessions())?.length).toBe(1);
  });

  it('drops an entry with no sessionId', async () => {
    const a = agent({ init: LISTS, pages: [{ sessions: [{ title: 'nameless' }, { sessionId: 'S1' }] }] });
    const c = new AcpClient({ transport: a.transport });
    await c.initialize();
    expect((await c.listRemoteSessions())?.map((s) => s.sessionId)).toEqual(['S1']);
  });

  it('tolerates a boolean, which the spec does not use here', async () => {
    const a = agent({ init: { agentCapabilities: { sessionCapabilities: { list: true } } } });
    const c = new AcpClient({ transport: a.transport });
    await c.initialize();
    expect(c.canListSessions()).toBe(true);
  });

  it('does not read an absent or refused capability as support', async () => {
    for (const sessionCapabilities of [{}, { list: false }, { list: null }]) {
      const a = agent({ init: { agentCapabilities: { sessionCapabilities } } });
      const c = new AcpClient({ transport: a.transport });
      await c.initialize();
      expect(c.canListSessions()).toBe(false);
    }
  });

  it('treats sessionCapabilities.resume as reattach support on v1', async () => {
    const a = agent({ init: LISTS });
    const c = new AcpClient({ transport: a.transport });
    await c.initialize();
    expect(c.canReattach()).toBe(true);
  });
});

describe('AcpClient openRemoteSession', () => {
  it('replays a session into messages', async () => {
    const a = agent({
      init: LISTS,
      sessionId: 'S9',
      onPrompt: (push) => {
        push({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'hello' } });
        push({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi back' } });
      },
    });
    const c = new AcpClient({ transport: a.transport });
    await c.initialize();
    const messages = await c.openRemoteSession('S9', 'S9');
    expect(messages.map((m) => [m.role, m.content])).toEqual([['user', 'hello'], ['assistant', 'hi back']]);
  });

  it('leaves the active session where it found it', async () => {
    const a = agent({ init: LISTS, sessionId: 's1' });
    const c = new AcpClient({ transport: a.transport });
    await c.initialize();
    await c.newSession();
    await c.openRemoteSession('S9', 'S9');
    expect(c.activeSession).toBe('s1');
  });

  it('sends the session\'s own cwd, since the agent adopts the loader\'s', async () => {
    const a = agent({ init: LISTS, sessionId: 's1' });
    const c = new AcpClient({ transport: a.transport, cwd: '/workspace' });
    await c.initialize();
    await c.openRemoteSession('S9', 'S9', '/workspaces/acp-remote-bridge');
    expect(a.outbound.find((m) => m.method === 'session/load'))
      .toMatchObject({ params: { sessionId: 'S9', cwd: '/workspaces/acp-remote-bridge' } });
  });

  it('falls back to the configured cwd when the listing carried none', async () => {
    const a = agent({ init: LISTS, sessionId: 's1' });
    const c = new AcpClient({ transport: a.transport, cwd: '/workspace' });
    await c.initialize();
    await c.openRemoteSession('S9', 'S9');
    expect(a.outbound.find((m) => m.method === 'session/load'))
      .toMatchObject({ params: { cwd: '/workspace' } });
  });

  it('refuses when the agent cannot reattach at all', async () => {
    const a = agent({ init: { protocolVersion: 1 } });
    const c = new AcpClient({ transport: a.transport, maxProtocolVersion: 1 });
    await c.initialize();
    await expect(c.openRemoteSession('S9', 'S9')).rejects.toThrow(/session\/load/);
  });

  it('refuses to replay while a turn is streaming, and the turn keeps its stream', async () => {
    const a = agent({ init: LISTS, holdPrompt: true });
    const c = new AcpClient({ transport: a.transport });
    await c.initialize();
    await c.newSession();
    const { cap, hooks } = collect();
    const ctrl = new AbortController();
    const p = c.prompt('go', undefined, hooks, ctrl.signal);
    await expect(c.openRemoteSession('S9', 'S9')).rejects.toThrow(/streaming/);
    a.push({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'still mine' } });
    ctrl.abort();
    await expect(p).resolves.toBe('cancelled');
    expect(cap.text).toBe('still mine');
    expect(a.outbound.some((m) => m.method === 'session/load')).toBe(false);
  });
});

describe('AcpClient local access', () => {
  const files = { read: () => Promise.resolve('the secret word is hodgepodge'), write: () => Promise.resolve() };
  const access = { roots: ['/w'], gate: { ask: () => Promise.resolve(true) }, files };

  it('advertises only the capabilities it serves', async () => {
    const a = agent({});
    await new AcpClient({ transport: a.transport, localAccess: access }).initialize();
    expect(a.outbound[0]).toMatchObject({
      params: { clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false } },
    });
  });

  it('advertises nothing when the window has no workspace folder', async () => {
    const a = agent({});
    await new AcpClient({ transport: a.transport, localAccess: { ...access, roots: [] } }).initialize();
    expect(a.outbound[0]).toMatchObject({ params: { clientCapabilities: { fs: {}, terminal: false } } });
  });

  it('serves fs/read_text_file once it advertised it', async () => {
    const a = agent({});
    await new AcpClient({ transport: a.transport, localAccess: access }).initialize();
    a.ask(99, 'fs/read_text_file', { sessionId: 's1', path: 'notes.txt' });
    await new Promise((r) => setTimeout(r, 0));
    expect(a.outbound.find((m) => m.id === 99)).toMatchObject({
      result: { content: 'the secret word is hodgepodge' },
    });
  });

  it('still refuses the filesystem when no local access is wired', async () => {
    const a = agent({});
    await new AcpClient({ transport: a.transport }).initialize();
    a.ask(99, 'fs/read_text_file', { sessionId: 's1', path: 'notes.txt' });
    await new Promise((r) => setTimeout(r, 0));
    expect(a.outbound.find((m) => m.id === 99)).toMatchObject({
      error: { message: 'client exposes no filesystem' },
    });
  });
});

describe('toPromptBlocks', () => {
  it('forwards an image only when the agent accepts images', () => {
    const att = [{ name: 'p.png', mime: 'image/png', bytes: 2, b64: 'AA' }];
    const yes = toPromptBlocks('look', att, { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } });
    expect(yes[1]).toEqual({ type: 'image', mimeType: 'image/png', data: 'AA' });

    const no = toPromptBlocks('look', att, { protocolVersion: 1 });
    expect(no[1]).toMatchObject({ type: 'text' });
    expect((no[1] as { text: string }).text).toMatch(/not forwarded inline/);
  });

  it('describes a non-image attachment as text', () => {
    const blocks = toPromptBlocks('', [{ name: 'log.txt', mime: 'text/plain', bytes: 4, b64: 'x' }]);
    expect((blocks[0] as { text: string }).text).toMatch(/attachment: log.txt/);
  });

  it('never yields an empty prompt', () => {
    expect(toPromptBlocks('', undefined)).toEqual([{ type: 'text', text: '' }]);
  });
});

describe('AcpVersionMismatchError', () => {
  it('is thrown by name so discovery can tell it from a transport failure', async () => {
    const a = agent({ init: { protocolVersion: 7 } });
    const errs: string[] = [];
    const c = new AcpClient({
      transport: a.transport,
      log: { debug: () => {}, info: () => {}, warn: () => {}, error: (m) => errs.push(m) },
    });
    await expect(c.initialize()).rejects.toMatchObject({ name: 'AcpVersionMismatchError', agentVersion: 7 });
    expect(errs.join(' ')).toMatch(/version mismatch/);
  });

  it('says the client is the thing that needs updating', async () => {
    const a = agent({ init: { protocolVersion: 3 } });
    await expect(new AcpClient({ transport: a.transport }).initialize())
      .rejects.toThrow(/does not negotiate down, so this client needs updating/);
  });
});

describe('stop reasons the caller must not swallow', () => {
  it('reports a refusal as the stop reason rather than an empty turn', async () => {
    const a = agent({ stopReason: 'refusal' });
    const c = new AcpClient({ transport: a.transport });
    await c.initialize();
    const { cap, hooks } = collect();
    expect(await c.prompt('go', undefined, hooks)).toBe('refusal');
    expect(cap.stop).toBe('refusal');
    expect(cap.text).toBe('');
  });

  it('reports a limit stop', async () => {
    const a = agent({ stopReason: 'max_turn_requests' });
    const c = new AcpClient({ transport: a.transport });
    await c.initialize();
    const { cap, hooks } = collect();
    await c.prompt('go', undefined, hooks);
    expect(cap.stop).toBe('max_turn_requests');
  });
});

describe('initialize diagnostics', () => {
  it('records who answered and what auth it offers', async () => {
    const a = agent({ init: {
      agentInfo: { name: 'hermes-agent', version: '0.20.0' },
      authMethods: [{ id: 'custom', name: 'Custom' }, { id: 'hermes-setup', name: 'Setup' }],
      agentCapabilities: { loadSession: true },
    } });
    const lines: string[] = [];
    const c = new AcpClient({
      transport: a.transport,
      log: { debug: () => {}, info: (m) => lines.push(m), warn: () => {}, error: () => {} },
    });
    await c.initialize();
    expect(lines[0]).toBe('ACP v1 hermes-agent 0.20.0; reattach=true list=false authMethods=custom,hermes-setup local=none');
  });

  it('says so when the agent offers no auth methods', async () => {
    const a = agent({});
    const lines: string[] = [];
    const c = new AcpClient({
      transport: a.transport,
      log: { debug: () => {}, info: (m) => lines.push(m), warn: () => {}, error: () => {} },
    });
    await c.initialize();
    expect(lines[0]).toContain('authMethods=none');
  });
});

describe('AcpClient gateway extras', () => {
  const delegation = (): RequestPermissionRequest => ({
    sessionId: 's1',
    toolCall: { toolCallId: 'editor-w1', title: 'Let developer (w1) use your editor: fix tests', rawInput: { delegate: 'editor', worker: 'w1', tools: ['read_text_file'] } },
    options: [
      { optionId: 'allow', name: 'Allow until it finishes', kind: 'allow_once' },
      { optionId: 'reject', name: "Don't allow", kind: 'reject_once' },
    ],
  });

  async function delegate(policy: PermissionPolicy, onPermissionRequest?: () => Promise<string | null>) {
    const a = agent({});
    const notices: string[] = [];
    const c = new AcpClient({ transport: a.transport, permissionPolicy: policy, onPermissionRequest, onNotice: (t) => notices.push(t) });
    await c.initialize();
    a.ask('zt-north-1' as never, 'session/request_permission', delegation());
    await vi.waitFor(() => expect(a.outbound.some((m) => m.id === 'zt-north-1')).toBe(true));
    return { reply: a.outbound.find((m) => m.id === 'zt-north-1'), notices };
  }

  it('asks the user about an editor delegation even under allow_once', async () => {
    const ask = vi.fn(async () => 'allow');
    const { reply } = await delegate('allow_once', ask);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(reply).toMatchObject({ result: { outcome: { outcome: 'selected', optionId: 'allow' } } });
  });

  it('asks about an editor delegation under deny too, and cancels when declined', async () => {
    const { reply } = await delegate('deny', async () => null);
    expect(reply).toMatchObject({ result: { outcome: { outcome: 'cancelled' } } });
  });

  it('declines a delegation when nothing can ask, and says so outside a prompt', async () => {
    const { reply, notices } = await delegate('allow_once');
    expect(reply).toMatchObject({ result: { outcome: { outcome: 'cancelled' } } });
    expect(notices[0]).toMatch(/cannot ask/);
  });

  it('routes gateway notifications to their handlers', async () => {
    const a = agent({});
    const seen: unknown[] = [];
    const c = new AcpClient({ transport: a.transport, notifications: { '_zipties/session': (p) => seen.push(p) } });
    await c.initialize();
    a.ask(undefined as never, '_zipties/session', { sessionId: 'ses_1', resumed: false });
    expect(seen).toEqual([{ sessionId: 'ses_1', resumed: false }]);
  });

  it('feeds updates outside a prompt to the idle sink, and adopts a gateway-opened session', async () => {
    const a = agent({});
    const c = new AcpClient({ transport: a.transport });
    const idle: unknown[] = [];
    a.push({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'nobody listening' } });
    c.adoptSession('s1', { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } });
    c.setIdleSink({ apply: (u) => idle.push(u) });
    a.push({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } });
    expect(c.activeSession).toBe('s1');
    expect(c.agentCapabilities?.promptCapabilities?.image).toBe(true);
    expect(idle).toEqual([{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } }]);
  });
});
