import { describe, expect, it } from 'vitest';
import { makeReasoningWrapper, parseThinking, splitThinking } from './thinking.js';

describe('parseThinking', () => {
  it('splits a closed block out of the body', () => {
    const r = parseThinking('before<think>plan</think>after');
    expect(r.content).toBe('beforeafter');
    expect(r.segments).toEqual([{ text: 'plan', live: false }]);
    expect(r.stillThinking).toBe(false);
  });

  it('keeps multiple blocks independent', () => {
    const r = parseThinking('<think>a</think>one<thinking>b</thinking>two');
    expect(r.segments.map((s) => s.text)).toEqual(['a', 'b']);
    expect(r.content).toBe('onetwo');
  });

  it('marks an unterminated block live', () => {
    const r = parseThinking('hi<think>mid');
    expect(r.segments).toEqual([{ text: 'mid', live: true }]);
    expect(r.stillThinking).toBe(true);
  });

  it('treats a bare closer as terminating a block', () => {
    const r = parseThinking('leaked reasoning</think>answer');
    expect(r.segments).toEqual([{ text: 'leaked reasoning', live: false }]);
    expect(r.content).toBe('answer');
  });
});


describe('makeReasoningWrapper', () => {
  it('wraps reasoning_content and closes on the first content delta', () => {
    const w = makeReasoningWrapper();
    expect(w({ reasoning_content: 'why' })).toBe('<think>why');
    expect(w({ reasoning_content: ' more' })).toBe(' more');
    expect(w({ content: 'answer' })).toBe('</think>answer');
    expect(w.flush()).toBe('');
  });

  it('accepts the `reasoning` spelling', () => {
    const w = makeReasoningWrapper();
    expect(w({ reasoning: 'k2 style' })).toBe('<think>k2 style');
  });

  it('flushes a block left open when the turn ends in a tool call', () => {
    const w = makeReasoningWrapper();
    w({ reasoning: 'thinking then calling a tool' });
    expect(w.flush()).toBe('</think>');
    expect(w.flush()).toBe('');
  });

  it('ignores empty deltas without closing the block', () => {
    const w = makeReasoningWrapper();
    w({ reasoning: 'a' });
    expect(w({})).toBe('');
    expect(w({ content: 'b' })).toBe('</think>b');
  });
});

describe('splitThinking', () => {
  it('joins segments into one blob', () => {
    expect(splitThinking('<think>a</think>x<think>b</think>y')).toEqual({ content: 'xy', thinking: 'a\n\nb' });
  });
});
