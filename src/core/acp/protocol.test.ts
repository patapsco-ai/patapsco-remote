import { describe, expect, it } from 'vitest';
import { isAbandonedTurnEcho } from './protocol.js';

const ECHO = 'Redirected the active turn with your correction.';

describe('isAbandonedTurnEcho', () => {
  it('recognises the turn hermes returns while an abandoned one still holds the session', () => {
    expect(isAbandonedTurnEcho(ECHO, 'end_turn')).toBe(true);
  });

  it('ignores leading reasoning, which the wrapper emits around content', () => {
    expect(isAbandonedTurnEcho(`<think>hm</think>${ECHO}`, 'end_turn')).toBe(true);
  });

  it('recognises the queued form, with and without a count', () => {
    expect(isAbandonedTurnEcho('Queued for the next turn. (3 queued)', 'end_turn')).toBe(true);
    expect(isAbandonedTurnEcho('Queued for the next turn.', 'end_turn')).toBe(true);
  });

  it('is false for a real answer', () => {
    expect(isAbandonedTurnEcho('The output is /workspace.', 'end_turn')).toBe(false);
  });

  it('is false when the sentence is only part of a longer answer', () => {
    expect(isAbandonedTurnEcho(`${ECHO} Here is the result.`, 'end_turn')).toBe(false);
  });

  it('is false on any other stop reason', () => {
    expect(isAbandonedTurnEcho(ECHO, 'refusal')).toBe(false);
    expect(isAbandonedTurnEcho(ECHO, 'cancelled')).toBe(false);
  });
});
