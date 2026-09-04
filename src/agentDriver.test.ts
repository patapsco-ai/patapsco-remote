import { describe, expect, it, vi } from 'vitest';
import type { JsonRpcTransport } from './core/acp/jsonRpc.js';
import type { DriverConfig } from './agentDriver.js';

vi.mock('./log.js', () => ({ debug() {}, warn() {}, info() {}, error() {} }));
vi.mock('./http.js', () => ({ tlsOptionsFor: () => Promise.resolve({}) }));
vi.mock('./node/acpTransport.js', () => ({
  connectHttpJsonRpc: () => Promise.reject(new Error('unused')),
  connectWsJsonRpc: () => Promise.reject(new Error('unused')),
}));

const wire: Record<string, unknown>[] = [];
let commands: unknown[] = [{ name: 'help', description: 'List available commands' }];
let openDelayMs = 0;

function transport(): JsonRpcTransport {
  let onMsg: (p: string) => void = () => {};
  let sessions = 0;
  return {
    send: (payload) => {
      const msg = JSON.parse(payload) as Record<string, unknown>;
      wire.push(msg);
      const reply = (result: unknown): void => onMsg(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
      if (msg.method === 'initialize') return reply({ protocolVersion: 1 });
      if (msg.method === 'session/new') {
        const id = `s${++sessions}`;
        setTimeout(() => {
          reply({ sessionId: id });
          onMsg(JSON.stringify({
            jsonrpc: '2.0', method: 'session/update',
            params: { sessionId: id, update: { sessionUpdate: 'available_commands_update', availableCommands: commands } },
          }));
        }, openDelayMs);
        return;
      }
      if (msg.method === 'session/prompt') return setTimeout(() => reply({ stopReason: 'end_turn' }), 0);
      if (msg.id !== undefined) reply(null);
    },
    onMessage: (cb) => { onMsg = cb; },
    onClose: () => {},
    close: () => {},
  };
}

let reachable = true;
vi.mock('./core/acp/discover.js', async (orig) => ({
  ...(await orig() as object),
  acpCandidates: () => (reachable ? [{ url: 'ws://agent/acp', transport: 'ws' }] : []),
  probeAcp: async (
    candidates: unknown[],
    _connect: unknown,
    use: (t: JsonRpcTransport) => Promise<void>,
  ) => {
    const t = transport();
    await use(t);
    return { candidate: candidates[0], transport: { ...t, onClose: () => {} } };
  },
}));

let n = 0;
function cfg(): DriverConfig {
  const agentKey = `agent-${++n}`;
  return {
    serverUrl: 'https://p.test', credential: { token: 't' } as DriverConfig['credential'],
    namespace: 'default', name: agentKey, agentKey, localSessionId: 'local-1',
    acpUrl: 'ws://agent/acp', acpPermissionPolicy: 'allow_once',
  };
}

describe('warming a chat for its slash commands', () => {
  it('opens a session and records what the agent advertises', async () => {
    const { warmAgentSession, availableCommands } = await import('./agentDriver.js');
    const c = cfg();
    await warmAgentSession(c);
    expect(availableCommands(c.agentKey)).toEqual([{ name: 'help', description: 'List available commands' }]);
  });

  it('opens one session when a prompt races the warm-up', async () => {
    const { warmAgentSession, runAgentTurn } = await import('./agentDriver.js');
    const c = cfg();
    openDelayMs = 10;
    wire.length = 0;
    const hooks = { onContentDelta() {}, onToolCalls() {}, onTrail() {} };
    await Promise.all([
      warmAgentSession(c),
      runAgentTurn(c, 'hi', [], hooks, new AbortController().signal),
    ]);
    openDelayMs = 0;
    expect(wire.filter((m) => m.method === 'session/new')).toHaveLength(1);
    const prompts = wire.filter((m) => m.method === 'session/prompt');
    expect(prompts).toHaveLength(1);
    expect((prompts[0].params as { sessionId: string }).sessionId).toBe('s1');
  });

  it('leaves the agent chat-capable when the warm dial fails', async () => {
    const { warmAgentSession, acpReachable } = await import('./agentDriver.js');
    const c = cfg();
    reachable = false;
    await warmAgentSession(c);
    reachable = true;
    expect(acpReachable(c.agentKey)).toBe(true);
  });

  it('does not dial again once the commands are known', async () => {
    const { warmAgentSession } = await import('./agentDriver.js');
    const c = cfg();
    await warmAgentSession(c);
    wire.length = 0;
    await warmAgentSession({ ...c, localSessionId: 'local-2' });
    expect(wire).toEqual([]);
  });

  it('skips a chat whose agent session would have to be replayed', async () => {
    const { warmAgentSession, setAcpSessionMemory } = await import('./agentDriver.js');
    const c = cfg();
    commands = [];
    setAcpSessionMemory({ get: () => 'already-open', set: () => {}, clear: () => {} });
    wire.length = 0;
    await warmAgentSession(c);
    setAcpSessionMemory(undefined);
    commands = [{ name: 'help', description: 'List available commands' }];
    expect(wire).toEqual([]);
  });
});
