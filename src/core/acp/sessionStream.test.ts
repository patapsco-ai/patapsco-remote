import { describe, expect, it } from 'vitest';
import { AcpTurnFolder, isTurnContent, toolResultText } from './sessionStream.js';
import type { ThoughtView, ToolCallView, TrailEntry } from '../chat/types.js';
import type { SessionUpdate } from './protocol.js';

interface Captured {
  text: string;
  thoughts: ThoughtView[];
  calls: ToolCallView[];
  trails: Array<{ field: string; entries: TrailEntry[]; label?: string }>;
}

function fold(...updates: SessionUpdate[]): Captured {
  const cap: Captured = { text: '', thoughts: [], calls: [], trails: [] };
  const f = new AcpTurnFolder({
    onContentDelta: (t) => { cap.text += t; },
    onThoughts: (t) => { cap.thoughts = t; },
    onToolCalls: (c) => { cap.calls = c; },
    onTrail: (field, _kind, entries, label) => cap.trails.push({ field, entries, label }),
  });
  for (const u of updates) f.apply(u);
  f.flush();
  return cap;
}

const say = (text: string): SessionUpdate => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
const think = (text: string): SessionUpdate => ({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text } });

describe('AcpTurnFolder content', () => {
  it('concatenates message chunks', () => {
    expect(fold(say('Hel'), say('lo')).text).toBe('Hello');
  });

  it('keeps thoughts out of the text, each where it came', () => {
    const cap = fold(think('plan'), think('ning'), say('done'), think('again'));
    expect(cap.text).toBe('done');
    expect(cap.thoughts).toEqual([{ text: 'planning', at: 0, order: 0 }, { text: 'again', at: 4, order: 1 }]);
  });

  it('leaves a literal think tag in the agent\'s words alone', () => {
    expect(fold(say('use <think> here')).text).toBe('use <think> here');
  });

  it('ignores updates that are not transcript content', () => {
    const cap = fold({ sessionUpdate: 'available_commands_update', availableCommands: [] }, say('hi'));
    expect(cap.text).toBe('hi');
    expect(cap.calls).toEqual([]);
  });

  it('ignores the agent echoing our own prompt back', () => {
    expect(fold({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'mine' } }).text).toBe('');
  });
});

describe('AcpTurnFolder tool calls', () => {
  it('orders thoughts and calls at one offset as they came: a thought between two calls stays between them', () => {
    const call = (id: string): SessionUpdate => ({ sessionUpdate: 'tool_call', toolCallId: id, title: id } as SessionUpdate);
    const cap = fold(say('Looking.'), call('a'), think('first'), call('b'), think('second'), call('c'), think('third'), say('Done.'));
    expect(cap.text).toBe('Looking.Done.');
    const seq = [...cap.calls.map((c) => ({ at: c.at, order: c.order, what: c.id })), ...cap.thoughts.map((t) => ({ at: t.at, order: t.order, what: t.text }))]
      .sort((x, y) => (x.at ?? 0) - (y.at ?? 0) || (x.order ?? 0) - (y.order ?? 0)).map((x) => x.what);
    expect(seq).toEqual(['a', 'first', 'b', 'second', 'c', 'third']);
    expect(new Set([...cap.calls.map((c) => c.at), ...cap.thoughts.map((t) => t.at)])).toEqual(new Set([8]));
  });

  it('announces a call with its id, title and raw input', () => {
    const cap = fold(say('Reading. '), {
      sessionUpdate: 'tool_call', toolCallId: 't1', title: 'read_file',
      kind: 'read', status: 'in_progress', rawInput: { path: 'a.txt' },
    });
    expect(cap.calls).toEqual([{
      id: 't1', name: 'read_file', arguments: '{"path":"a.txt"}',
      status: 'done', round: 0, at: 9, order: 0, kind: 'read',
    }]);
  });

  it('carries the kind and locations the card renders', () => {
    const cap = fold({
      sessionUpdate: 'tool_call', toolCallId: 't1', title: 'editor_write_file', status: 'in_progress',
    }, {
      sessionUpdate: 'tool_call_update', toolCallId: 't1', kind: 'edit', status: 'completed',
      locations: [{ path: '/w/hello.txt', line: 1 }],
    });
    expect(cap.calls[0]).toMatchObject({ kind: 'edit', locations: [{ path: '/w/hello.txt', line: 1 }] });
  });

  it('records the result and keeps it byte-identical in `sent`', () => {
    const cap = fold(
      { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'read_file', status: 'pending', rawInput: {} },
      {
        sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: 'file body' } }],
      },
    );
    expect(cap.calls[0]).toMatchObject({ result: 'file body', sent: 'file body', status: 'done' });
  });

  it('does not let a status-only update erase args or title', () => {
    const cap = fold(
      { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'grep', rawInput: { q: 'x' } },
      { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' },
    );
    expect(cap.calls[0]).toMatchObject({ name: 'grep', arguments: '{"q":"x"}', status: 'done' });
  });

  it('marks a failed call and carries a reason', () => {
    const cap = fold(
      { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'run', rawInput: {} },
      {
        sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'failed',
        content: [{ type: 'content', content: { type: 'text', text: 'exit 1' } }],
      },
    );
    expect(cap.calls[0]).toMatchObject({ status: 'error', error: 'exit 1' });
  });

  it('materializes a call it only ever saw an update for', () => {
    const cap = fold({ sessionUpdate: 'tool_call_update', toolCallId: 'ghost', status: 'completed', rawOutput: 'out' });
    expect(cap.calls).toHaveLength(1);
    expect(cap.calls[0]).toMatchObject({ id: 'ghost', sent: 'out' });
  });

  it('groups a turn into rounds when work resumes between calls', () => {
    const cap = fold(
      { sessionUpdate: 'tool_call', toolCallId: 'a', title: 'first', rawInput: {} },
      { sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'completed', rawOutput: 'ok' },
      say('Now the next step. '),
      { sessionUpdate: 'tool_call', toolCallId: 'b', title: 'second', rawInput: {} },
    );
    expect(cap.calls.map((c) => [c.name, c.round])).toEqual([['first', 0], ['second', 1]]);
  });

  it('keeps parallel calls in one round', () => {
    const cap = fold(
      { sessionUpdate: 'tool_call', toolCallId: 'a', title: 'first', rawInput: {} },
      { sessionUpdate: 'tool_call', toolCallId: 'b', title: 'second', rawInput: {} },
    );
    expect(cap.calls.map((c) => c.round)).toEqual([0, 0]);
  });

  it('settles a call the agent left running', () => {
    const cap = fold({ sessionUpdate: 'tool_call', toolCallId: 'a', title: 'x', status: 'in_progress', rawInput: {} });
    expect(cap.calls[0].status).toBe('done');
  });

  it('drops a call with no id', () => {
    expect(fold({ sessionUpdate: 'tool_call', toolCallId: '', title: 'x' }).calls).toEqual([]);
  });
});

describe('AcpTurnFolder plan', () => {
  it('reports the plan on the trail channel, not as tool calls', () => {
    const cap = fold({
      sessionUpdate: 'plan',
      entries: [
        { content: 'read the file', status: 'completed' },
        { content: 'edit it', status: 'in_progress' },
        { content: 'test', status: 'pending' },
      ],
    });
    expect(cap.calls).toEqual([]);
    expect(cap.trails[0].field).toBe('acp.plan');
    expect(cap.trails[0].label).toBe('Plan');
    expect(cap.trails[0].entries.map((e) => e.status)).toEqual(['done', 'running', 'pending']);
  });

  it('ignores an empty plan', () => {
    expect(fold({ sessionUpdate: 'plan', entries: [] }).trails).toEqual([]);
  });
});

describe('toolResultText', () => {
  it('renders a diff by path and new text', () => {
    expect(toolResultText({ toolCallId: 't', content: [{ type: 'diff', path: 'a.ts', newText: 'next' }] }))
      .toBe('--- a.ts\nnext');
  });

  it('names a terminal it cannot inline', () => {
    expect(toolResultText({ toolCallId: 't', content: [{ type: 'terminal', terminalId: 'x' }] })).toBe('[terminal x]');
  });

  it('describes an image block', () => {
    expect(toolResultText({ toolCallId: 't', content: [{ type: 'content', content: { type: 'image', mimeType: 'image/png', data: 'AA' } }] }))
      .toBe('[image image/png]');
  });

  it('falls back to stringified rawOutput', () => {
    expect(toolResultText({ toolCallId: 't', rawOutput: { n: 1 } })).toBe('{"n":1}');
  });

  it('reports nothing when there is nothing yet', () => {
    expect(toolResultText({ toolCallId: 't' })).toBeUndefined();
  });
});

describe('ACP v2 session updates', () => {
  const u = (o: Record<string, unknown>): SessionUpdate => o as unknown as SessionUpdate;

  it('creates a tool call from tool_call_update, which v2 sends without tool_call', () => {
    const cap = fold(u({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', title: 'terminal', status: 'in_progress' }));
    expect(cap.calls[0]).toMatchObject({ id: 'c1', name: 'terminal' });
  });

  it('appends streamed tool output from tool_call_content_chunk', () => {
    const cap = fold(
      u({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', title: 'terminal' }),
      u({ sessionUpdate: 'tool_call_content_chunk', toolCallId: 'c1', content: { type: 'content', content: { type: 'text', text: '/work' } } }),
      u({ sessionUpdate: 'tool_call_content_chunk', toolCallId: 'c1', content: { type: 'content', content: { type: 'text', text: 'space' } } }),
    );
    expect(cap.calls[0].result).toBe('/workspace');
  });

  it('reads plan entries from plan_update, which v2 nests under plan', () => {
    const cap = fold(u({ sessionUpdate: 'plan_update', plan: { type: 'items', entries: [{ content: 'inspect', status: 'in_progress' }] } }));
    expect(cap.trails[0].entries[0]).toMatchObject({ args: 'inspect', status: 'running' });
  });

  it('treats a cancelled tool call as an error rather than success', () => {
    const cap = fold(u({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', title: 't', status: 'cancelled' }));
    expect(cap.calls[0].status).toBe('error');
  });

  it('emits the whole-message v2 variants as content and reasoning', () => {
    const cap = fold(
      u({ sessionUpdate: 'agent_thought', content: { type: 'text', text: 'hmm' } }),
      u({ sessionUpdate: 'agent_message', content: { type: 'text', text: 'done' } }),
    );
    expect(cap.text).toBe('done');
    expect(cap.thoughts.map((t) => t.text)).toEqual(['hmm']);
  });

  it('ignores update kinds it does not know', () => {
    expect(() => fold(
      u({ sessionUpdate: 'terminal_output_chunk', terminalId: 't1' }),
      u({ sessionUpdate: 'state_update' }),
    )).not.toThrow();
  });
});

describe('tool call arguments', () => {
  const u = (o: Record<string, unknown>): SessionUpdate => o as unknown as SessionUpdate;

  it('carries rawInput when the agent sends one', () => {
    const cap = fold(u({ sessionUpdate: 'tool_call', toolCallId: 'c1', title: 't', rawInput: { command: 'pwd' } }));
    expect(cap.calls[0].arguments).toBe('{"command":"pwd"}');
  });

  it('reports no arguments when rawInput is absent or empty', () => {
    for (const raw of [undefined, null, {}]) {
      const cap = fold(u({ sessionUpdate: 'tool_call', toolCallId: 'c1', title: 't', rawInput: raw }));
      expect(cap.calls[0].arguments).toBe('');
    }
  });
});

describe('isTurnContent', () => {
  it('starts a turn only for what a turn says', () => {
    expect(isTurnContent({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } } as never)).toBe(true);
    expect(isTurnContent({ sessionUpdate: 'tool_call_update', toolCallId: 'a' } as never)).toBe(true);
    for (const kind of ['usage_update', 'session_info_update', 'current_mode_update', 'available_commands_update']) {
      expect(isTurnContent({ sessionUpdate: kind } as never)).toBe(false);
    }
  });
});
