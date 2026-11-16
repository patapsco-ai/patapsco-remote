import { describe, expect, it } from 'vitest';
import { foldReplay, isInjectedPromptId, type ReplayRow } from './replay.js';

const n2s = (seq: number, message: Record<string, unknown>): ReplayRow => ({ seq, direction: 'north_to_south', message });
const s2n = (seq: number, message: Record<string, unknown>): ReplayRow => ({ seq, direction: 'south_to_north', message });
const chunk = (seq: number, text: string, kind = 'agent_message_chunk'): ReplayRow =>
  s2n(seq, { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: kind, content: { type: 'text', text } } } });
const prompt = (seq: number, id: unknown, text: string): ReplayRow =>
  n2s(seq, { jsonrpc: '2.0', id, method: 'session/prompt', params: { sessionId: 's', prompt: [{ type: 'text', text }] } });
const reply = (seq: number, id: unknown): ReplayRow => s2n(seq, { jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });

describe('foldReplay', () => {
  it('folds prompts and streamed chunks into user/assistant pairs', () => {
    const out = foldReplay([
      prompt(1, 1, 'hi'), chunk(2, 'hel'), chunk(3, 'lo'), reply(4, 1),
      prompt(5, 2, 'again'), chunk(6, 'yes'), reply(7, 2),
    ], 'r');
    expect(out.messages.map((m) => [m.role, m.content])).toEqual([
      ['user', 'hi'], ['assistant', 'hello'], ['user', 'again'], ['assistant', 'yes'],
    ]);
    expect(out.inflight).toBe(false);
    expect(out.messages.every((m) => !m._streaming)).toBe(true);
  });

  it('marks a gateway-delivered prompt as injected', () => {
    const out = foldReplay([prompt(1, 'zt-msg-abc', 'from a channel'), reply(2, 'zt-msg-abc')], 'r');
    expect(out.messages[0].injected).toBe(true);
    expect(isInjectedPromptId('zt-north-1')).toBe(false);
  });

  it('reads zip-ties _meta as its own chat does: briefings hidden, notices quiet, the window and person kept', () => {
    const meta = (seq: number, id: unknown, prompt: unknown[], m: Record<string, unknown>): ReplayRow =>
      n2s(seq, { jsonrpc: '2.0', id, method: 'session/prompt', params: { sessionId: 's', prompt, _meta: m } });
    const out = foldReplay([
      meta(1, 'zt-msg-1', [{ type: 'text', text: 'editor attached', annotations: { audience: ['assistant'] } }],
        { 'zip-ties/notices': [{ source: 'editor', label: 'attached' }] }), reply(2, 'zt-msg-1'),
      meta(3, 7, [{ type: 'text', text: 'briefing', annotations: { audience: ['assistant'] } }, { type: 'text', text: 'hello' }],
        { 'zip-ties/client': { name: 'VS Code', workspace: '/w/app' }, 'zip-ties/from': { id: 'user:ann', name: 'Ann' } }), reply(4, 7),
      meta(5, 'zt-msg-2', [{ type: 'text', text: 'queued while busy' }], { 'zip-ties/queued': ['north'] }), reply(6, 'zt-msg-2'),
    ], 'r');
    const users = out.messages.filter((m) => m.role === 'user');
    expect(users[0]).toMatchObject({ content: '', notice: 'Editor attached to this chat' });
    expect(users[1]).toMatchObject({ content: 'hello', client: { name: 'VS Code', workspace: '/w/app' }, from: { id: 'user:ann', name: 'Ann' } });
    expect(users[2].injected).toBeUndefined();
  });

  it('reports a turn still in flight and leaves its message streaming', () => {
    const out = foldReplay([prompt(1, 1, 'go'), chunk(2, 'working')], 'r');
    expect(out.inflight).toBe(true);
    expect(out.messages[1]._streaming).toBe(true);
  });

  it('folds tool calls into the assistant message', () => {
    const out = foldReplay([
      prompt(1, 1, 'ls'),
      s2n(2, { method: 'session/update', params: { update: { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'ls', status: 'in_progress' } } }),
      s2n(3, { method: 'session/update', params: { update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', rawOutput: 'a b' } } }),
      reply(4, 1),
    ], 'r');
    expect(out.messages[1].tool_calls).toMatchObject([{ id: 't1', name: 'ls', status: 'done', result: 'a b' }]);
  });

  it('lists agent requests nobody answered and forgets answered ones', () => {
    const ask = (seq: number, id: string): ReplayRow => s2n(seq, { id, method: 'session/request_permission', params: { toolCall: { toolCallId: id } } });
    const out = foldReplay([
      prompt(1, 1, 'x'), ask(2, 'p1'), n2s(3, { id: 'p1', result: { outcome: { outcome: 'cancelled' } } }), ask(4, 'p2'),
    ], 'r');
    expect(out.unanswered.map((r) => r.id)).toEqual(['p2']);
  });

  it('keeps the last advertised commands', () => {
    const out = foldReplay([
      s2n(1, { method: 'session/update', params: { update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'help' }] } } }),
    ], 'r');
    expect(out.commands).toEqual([{ name: 'help' }]);
    expect(out.messages).toEqual([]);
  });

  it('orders by seq regardless of arrival order', () => {
    const out = foldReplay([chunk(2, 'b'), prompt(1, 1, 'q'), reply(3, 1)], 'r');
    expect(out.messages.map((m) => m.content)).toEqual(['q', 'b']);
  });

  it("shows another window's prompt as the person's own, and policy notes where they happened", () => {
    const policy = (seq: number, params: Record<string, unknown>): ReplayRow =>
      ({ seq, direction: 'internal', message: { jsonrpc: '2.0', method: '_zipties/policy', params } });
    const out = foldReplay([
      policy(1, { outcome: 'held', summary: 'egress to x.test' }),
      prompt(2, 'zt-c2-1', 'from the phone'), chunk(3, 'ok'),
      policy(4, { outcome: 'denied', summary: 'runner/bash', rule: 'rule:No secrets out' }),
      reply(5, 'zt-c2-1'),
    ], 'r');
    expect(out.messages.map((m) => [m.role, m.content, !!m.injected])).toEqual([
      ['assistant', '_Egress to x.test is waiting for an administrator_', false],
      ['user', 'from the phone', false],
      ['assistant', 'ok\n\n_zip-ties stopped runner/bash — No secrets out_\n\n', false],
    ]);
    expect(out.messages[2].hostNotes).toEqual([{ at: 2, length: 'zip-ties stopped runner/bash — No secrets out'.length + 6 }]);
  });
});
