import { describe, expect, it } from 'vitest';
import type { SessionUpdate } from './protocol.js';
import { AcpTranscriptCollector } from './transcript.js';

const user = (text: string): SessionUpdate =>
  ({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text } });
const agent = (text: string): SessionUpdate =>
  ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });

function replay(...updates: SessionUpdate[]) {
  const collector = new AcpTranscriptCollector('s');
  for (const u of updates) collector.apply(u);
  return collector.finish();
}

describe('AcpTranscriptCollector', () => {
  it('returns nothing for a session with no history', () => {
    expect(replay()).toEqual([]);
  });

  it('merges chunks into one message per role turn', () => {
    const out = replay(user('what is '), user('2+2?'), agent('It is '), agent('4.'));
    expect(out.map((m) => [m.role, m.content])).toEqual([
      ['user', 'what is 2+2?'],
      ['assistant', 'It is 4.'],
    ]);
  });

  it('starts a new turn when the user speaks again', () => {
    const out = replay(user('one'), agent('first'), user('two'), agent('second'));
    expect(out.map((m) => [m.role, m.content])).toEqual([
      ['user', 'one'], ['assistant', 'first'],
      ['user', 'two'], ['assistant', 'second'],
    ]);
  });

  it('gives every message a distinct id', () => {
    const ids = replay(user('a'), agent('b'), user('c'), agent('d')).map((m) => m.id);
    expect(new Set(ids).size).toBe(4);
  });

  it('hangs tool calls on the assistant turn that ran them', () => {
    const out = replay(
      user('read it'),
      { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'editor_read_file', kind: 'read', status: 'in_progress' },
      { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: 'hodgepodge' } }] },
      agent('The word is hodgepodge.'),
    );
    expect(out[1].tool_calls).toMatchObject([{ id: 't1', name: 'editor_read_file', kind: 'read', status: 'done', result: 'hodgepodge' }]);
  });

  it('marks the whole replayed answer as the agent\'s own, so nothing is trimmed as a host note', () => {
    const out = replay(user('hi'), agent('hello'));
    expect(out[1].agentContentLength).toBe('hello'.length);
  });

  it('collects a plan into a trail', () => {
    const out = replay(
      user('plan it'),
      { sessionUpdate: 'plan', entries: [{ content: 'step one', status: 'completed' }] },
    );
    expect(out[1].trails?.['acp.plan'].entries).toMatchObject([{ id: 'plan:0', args: 'step one', status: 'done' }]);
  });

  it('tolerates a replay that opens with the agent', () => {
    expect(replay(agent('resumed')).map((m) => [m.role, m.content])).toEqual([['assistant', 'resumed']]);
  });
});
