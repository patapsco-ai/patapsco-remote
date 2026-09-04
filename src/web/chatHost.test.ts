import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DriverHooks, TurnResult } from '../agentDriver.js';
import { createWebContext } from './config.js';
import { WebChatSession } from './chatHost.js';

const turns: Array<{ hooks: DriverHooks; signal: AbortSignal; finish: (r: TurnResult) => void; fail: (e: unknown) => void }> = [];
const released: string[] = [];
const unreachable = new Set<string>();

vi.mock('../agentDriver.js', () => ({
  runAgentTurn: (_cfg: unknown, _text: string, _a: unknown, hooks: DriverHooks, signal: AbortSignal) =>
    new Promise<TurnResult>((finish, fail) => { turns.push({ hooks, signal, finish, fail }); }),
  releaseAcpSession: (_agent: string, local: string) => { released.push(local); },
  acpReachable: (key: string) => !unreachable.has(key),
  availableCommands: () => undefined,
  seedAvailableCommands: () => {},
  onAvailableCommands: () => () => {},
  warmAgentSession: () => Promise.resolve(),
  AcpUnreachable: class AcpUnreachable extends Error {},
}));

vi.mock('../api.js', () => ({
  AgentDeploymentClient: class {},
  AgentDeploymentListClient: class {
    list() { return Promise.resolve([{ name: 'hermes', namespace: 'default', acp: { protocol_version: 1 } }]); }
  },
}));

let root: string;
let chat: WebChatSession;
let events: Array<Record<string, unknown>>;

const states = () => events.filter((e) => e.type === 'state').map((e) => e.state as Record<string, unknown>);
const lastState = () => states().at(-1)!;
const tick = () => new Promise((r) => setTimeout(r, 0));
const started = async (n: number): Promise<void> => { for (let i = 0; i < 100 && turns.length < n; i++) await tick(); };

beforeEach(async () => {
  turns.length = 0; released.length = 0; unreachable.clear(); events = [];
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'patapsco-host-'));
  const ctx = await createWebContext(root, path.join(root, 'data'));
  await ctx.credentials.add({ id: 'c', token: 't', server: 'p.test', scheme: 'https' });
  chat = new WebChatSession(ctx);
  chat.attach((e) => events.push(e as unknown as Record<string, unknown>));
  await chat.handle({ type: 'ready' });
  expect(lastState().selected).toBe('hermes');
});
afterEach(() => fs.rm(root, { recursive: true, force: true }));

async function transcript(id: string): Promise<string[]> {
  const files = await fs.readdir(path.join(root, 'data', 'p.test', 'default', 'hermes'));
  expect(files).toContain(`${id}.jsonl`);
  const raw = await fs.readFile(path.join(root, 'data', 'p.test', 'default', 'hermes', `${id}.jsonl`), 'utf8');
  return raw.split('\n').filter(Boolean).map((l) => (JSON.parse(l) as { content: string }).content);
}

describe('stopping a turn', () => {
  it('stays streaming until the agent answers the cancel, then notes the stop', async () => {
    void chat.handle({ type: 'send', text: 'go' }); await started(1);
    expect(lastState().streaming).toBe(true);
    await chat.handle({ type: 'stop' });
    expect(lastState()).toMatchObject({ streaming: true, stopping: true });
    expect(turns[0].signal.aborted).toBe(true);

    turns[0].finish({ protocol: 'acp', stopReason: 'cancelled' });
    await tick();
    expect(lastState()).toMatchObject({ streaming: false, stopping: false });
    const msgs = lastState().messages as Array<{ role: string; content: string }>;
    expect(msgs.at(-1)).toMatchObject({ role: 'assistant', content: expect.stringContaining('(stopped)') });
  });

  it('ignores a send while a turn is still running', async () => {
    void chat.handle({ type: 'send', text: 'one' }); await started(1);
    void chat.handle({ type: 'send', text: 'two' }); for (let i = 0; i < 20; i++) await tick();
    expect(turns).toHaveLength(1);
  });
});

describe('a turn that outlives its session view', () => {
  it('keeps the connection, tags patches with its session and saves to it', async () => {
    void chat.handle({ type: 'send', text: 'go' }); await started(1);
    const first = lastState().sessionId as string;

    await chat.handle({ type: 'newChat' });
    const second = lastState().sessionId as string;
    expect(second).not.toBe(first);
    expect(released).toEqual([]);
    expect(lastState()).toMatchObject({ streaming: true, streamingSessionId: first, messages: [] });

    turns[0].hooks.onContentDelta('hi');
    const patch = events.filter((e) => e.type === 'patch').at(-1)!;
    expect(patch.sessionId).toBe(first);

    turns[0].finish({ protocol: 'acp', stopReason: 'end_turn' });
    await tick(); await tick();
    expect(await transcript(first)).toEqual(['go', 'hi']);
    expect(lastState().messages).toEqual([]);
  });

  it('shows the live transcript when switching back to the streaming session', async () => {
    void chat.handle({ type: 'send', text: 'go' }); await started(1);
    const first = lastState().sessionId as string;
    await chat.handle({ type: 'newChat' });
    turns[0].hooks.onContentDelta('partial');
    await chat.handle({ type: 'switchSession', id: first });
    const msgs = lastState().messages as Array<{ content: string }>;
    expect(msgs.map((m) => m.content)).toEqual(['go', 'partial']);
    turns[0].finish({ protocol: 'acp' });
    await tick();
  });
});

describe('busy acknowledgement', () => {
  it('replaces the echoed ack with the notice', async () => {
    void chat.handle({ type: 'send', text: 'PONG' }); await started(1);
    const { hooks } = turns[0];
    hooks.onContentDelta('Redirected the active turn with your correction.');
    hooks.onReset?.();
    hooks.onNotice?.('not an answer');
    const patch = events.filter((e) => e.type === 'patch').at(-1)!.message as { content: string };
    expect(patch.content).not.toContain('Redirected');
    expect(patch.content).toContain('not an answer');
    turns[0].finish({ protocol: 'acp' });
    await tick();
  });
});

describe('an agent that declares ACP but does not answer it', () => {
  it('opens the pty instead of dead-ending the chat', async () => {
    const { AcpUnreachable } = await import('../agentDriver.js') as unknown as { AcpUnreachable: new (m: string) => Error };
    void chat.handle({ type: 'send', text: 'hello' }); await started(1);
    unreachable.add('p.test/default/hermes');
    turns[0].fail(new AcpUnreachable('ws://p.test/acp is not an ACP endpoint (initialize: 409)'));
    for (let i = 0; i < 50 && !(lastState().terminals as unknown[]).length; i++) await tick();

    expect(lastState().terminals).toHaveLength(1);
    const msgs = lastState().messages as Array<{ role: string; content: string; error?: boolean }>;
    expect(msgs.at(-1)!.content).toContain('does not answer over ACP');
    expect(msgs.at(-1)!.error).toBeFalsy();
    const agents = lastState().agents as Array<{ chat: boolean; terminal: boolean }>;
    expect(agents[0]).toMatchObject({ chat: false, terminal: true });
  });
});
