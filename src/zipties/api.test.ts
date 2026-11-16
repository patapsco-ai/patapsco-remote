import { describe, expect, it } from 'vitest';
import { byActivity, isListedChat, type ZtSession } from './api.js';

const s = (id: string, extra: Partial<ZtSession> = {}): ZtSession => ({ id, state: 'live', purpose: 'chat', ...extra });

describe('the chats listed under an agent', () => {
  it('are its chats, like the rail: not its threads, pooled or automation sessions, archived, trashed or sub-agents', () => {
    const all = [
      s('chat'),
      s('thread-a', { purpose: 'thread' }),
      s('thread-b', { purpose: 'thread' }),
      s('pool', { purpose: 'pool', state: 'pooled' }),
      s('hook', { purpose: 'automation' }),
      s('archived', { meta: { archived: true } }),
      s('trashed', { meta: { trashed_at: '2026-11-04T00:00:00Z' } }),
      s('child', { parent_id: 'chat' }),
      s('untagged', { purpose: undefined }),
    ];
    expect(all.filter(isListedChat).map((x) => x.id)).toEqual(['chat', 'untagged']);
  });

  it('come newest activity first', () => {
    const rows = [
      s('old', { created_at: '2026-11-03T10:00:00Z' }),
      s('replied', { created_at: '2026-11-03T09:00:00Z', meta: { last_output_at: '2026-11-04T01:00:00Z' } }),
      s('new', { created_at: '2026-11-04T00:00:00Z' }),
    ];
    expect(rows.sort(byActivity).map((x) => x.id)).toEqual(['replied', 'new', 'old']);
  });
});
