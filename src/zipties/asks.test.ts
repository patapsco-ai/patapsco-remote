import { describe, expect, it } from 'vitest';
import { AskQueue } from './asks.js';

describe('AskQueue', () => {
  it('lists a question until it is answered, and answers with what the card sent', async () => {
    let changes = 0;
    const q = new AskQueue(() => { changes++; });
    const got = q.ask('claude', { message: 'Bump it?', requestedSchema: { properties: { answer: { type: 'string', enum: ['Yes', 'No'] } } } });
    const [card] = q.list();
    expect(card).toMatchObject({ agent: 'claude', message: 'Bump it?' });
    q.answer(card.id, { action: 'accept', content: { answer: 'Yes' } });
    expect(await got).toEqual({ action: 'accept', content: { answer: 'Yes' } });
    expect(q.list()).toEqual([]);
    expect(changes).toBe(2);
  });

  it('drops a question another window answered, and declines a dismissed one', async () => {
    const q = new AskQueue(() => {});
    const gone = new AbortController();
    const elsewhere = q.ask('a', { message: 'x' }, gone.signal);
    gone.abort();
    expect(await elsewhere).toEqual({ action: 'cancel' });
    const dismissed = q.ask('a', { message: 'y' });
    q.answer(q.list()[0].id, { action: 'decline' });
    expect(await dismissed).toEqual({ action: 'decline' });
  });
});
