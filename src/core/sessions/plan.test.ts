import { describe, expect, it } from 'vitest';
import { needsReplay, planSessionSync, type SessionIndexEntry } from './plan.js';

const local = (over: Partial<SessionIndexEntry> = {}): SessionIndexEntry => ({
  id: 'L1', title: 'local title', createdAt: 1000, updatedAt: 1000, messageCount: 2, ...over,
});

const T0 = '2026-08-30T12:00:00.000Z';
const T1 = '2026-08-30T12:05:00.000Z';
const at = (iso: string): number => Date.parse(iso);

describe('planSessionSync adoption', () => {
  it('adopts an unknown agent session under the agent id', () => {
    const plan = planSessionSync([], [{ sessionId: 'S1', title: 'from another laptop', cwd: '/workspace', updatedAt: T0 }]);
    expect(plan.adopt).toEqual([{
      id: 'S1', title: 'from another laptop', createdAt: at(T0), updatedAt: at(T0),
      messageCount: 0, remote: true, stale: true, agentSessionId: 'S1', cwd: '/workspace',
    }]);
    expect(plan.patch).toEqual([]);
  });

  it('falls back to now when the agent sends no updatedAt', () => {
    const plan = planSessionSync([], [{ sessionId: 'S1' }], { now: 5000 });
    expect(plan.adopt[0]).toMatchObject({ createdAt: 5000, updatedAt: 5000, title: '' });
  });

  it('does not adopt a chat this client already drives', () => {
    const plan = planSessionSync([local({ agentSessionId: 'S1' })], [{ sessionId: 'S1', updatedAt: T0 }]);
    expect(plan.adopt).toEqual([]);
  });

  it('matches an adopted entry by its own id when the binding is missing', () => {
    const plan = planSessionSync([local({ id: 'S1', remote: true })], [{ sessionId: 'S1', title: 'x' }]);
    expect(plan.adopt).toEqual([]);
  });

  it('ignores a listing with no sessionId', () => {
    expect(planSessionSync([], [{ sessionId: '' }]).adopt).toEqual([]);
  });
});

describe('planSessionSync patches', () => {
  it('fills a missing title and never overwrites one', () => {
    const untitled = planSessionSync([local({ agentSessionId: 'S1', title: '' })], [{ sessionId: 'S1', title: 'agent title' }]);
    expect(untitled.patch).toEqual([{ id: 'L1', title: 'agent title' }]);

    const renamed = planSessionSync([local({ agentSessionId: 'S1', title: 'mine' })], [{ sessionId: 'S1', title: 'agent title' }]);
    expect(renamed.patch).toEqual([]);
  });

  it('records a cwd change, because session/load moves it', () => {
    const plan = planSessionSync([local({ agentSessionId: 'S1', cwd: '/home/me/proj' })], [{ sessionId: 'S1', cwd: '/workspace' }]);
    expect(plan.patch).toEqual([{ id: 'L1', cwd: '/workspace' }]);
  });

  it('maps the agent stamp onto the local id', () => {
    const plan = planSessionSync([local({ agentSessionId: 'S1' })], [{ sessionId: 'S1', updatedAt: T1 }]);
    expect(plan.stamps).toEqual({ L1: T1 });
  });
});

describe('staleness compares agent time with agent time', () => {
  it('flags a session the agent stamped after the cache last matched it', () => {
    const entry = local({ agentSessionId: 'S1', syncedAt: T0 });
    expect(planSessionSync([entry], [{ sessionId: 'S1', updatedAt: T1 }]).patch)
      .toEqual([{ id: 'L1', stale: true }]);
  });

  it('flags a turn the other client finished three seconds after ours', () => {
    const ours = '2026-08-30T12:00:00.000Z';
    const theirs = '2026-08-30T12:00:03.000Z';
    const entry = local({ agentSessionId: 'S1', syncedAt: ours });
    expect(planSessionSync([entry], [{ sessionId: 'S1', updatedAt: theirs }]).patch)
      .toEqual([{ id: 'L1', stale: true }]);
  });

  it('ignores local writes entirely, however far ahead they put updatedAt', () => {
    const entry = local({ agentSessionId: 'S1', syncedAt: T1, updatedAt: Date.parse('2099-01-01T00:00:00.000Z') });
    expect(planSessionSync([entry], [{ sessionId: 'S1', updatedAt: T1 }]).patch).toEqual([]);
  });

  it('leaves a cache that already matches the agent stamp alone', () => {
    const entry = local({ agentSessionId: 'S1', syncedAt: T1 });
    expect(planSessionSync([entry], [{ sessionId: 'S1', updatedAt: T1 }]).patch).toEqual([]);
  });

  it('hydrates a session it has never matched a stamp for', () => {
    const entry = local({ agentSessionId: 'S1' });
    expect(planSessionSync([entry], [{ sessionId: 'S1', updatedAt: T0 }]).patch)
      .toEqual([{ id: 'L1', stale: true }]);
  });

  it('cannot flag anything when the agent sends no stamp', () => {
    const entry = local({ agentSessionId: 'S1' });
    expect(planSessionSync([entry], [{ sessionId: 'S1' }]).patch).toEqual([]);
  });

  it('does not re-flag a session already marked stale', () => {
    const entry = local({ agentSessionId: 'S1', syncedAt: T0, stale: true });
    expect(planSessionSync([entry], [{ sessionId: 'S1', updatedAt: T1 }]).patch).toEqual([]);
  });

  it('never writes syncedAt from a listing alone', () => {
    const entry = local({ agentSessionId: 'S1', syncedAt: T0 });
    const patch = planSessionSync([entry], [{ sessionId: 'S1', updatedAt: T1 }]).patch[0];
    expect(patch.syncedAt).toBeUndefined();
  });
});

describe('planSessionSync and this client\'s own turns', () => {
  it('never flags the streaming session', () => {
    const entry = local({ agentSessionId: 'S1', syncedAt: T0 });
    expect(planSessionSync([entry], [{ sessionId: 'S1', updatedAt: T1 }], { busyId: 'L1' }).patch)
      .toEqual([]);
  });

  it('takes the agent stamp for a turn this client just finished', () => {
    const entry = local({ agentSessionId: 'S1', syncedAt: T0 });
    expect(planSessionSync([entry], [{ sessionId: 'S1', updatedAt: T1 }], { justFinishedId: 'L1' }).patch)
      .toEqual([{ id: 'L1', syncedAt: T1 }]);
  });

  it('clears a stale flag the finished turn has already caught up with', () => {
    const entry = local({ agentSessionId: 'S1', syncedAt: T0, stale: true });
    expect(planSessionSync([entry], [{ sessionId: 'S1', updatedAt: T1 }], { justFinishedId: 'L1' }).patch)
      .toEqual([{ id: 'L1', syncedAt: T1, stale: false }]);
  });

  it('still fills a title for a busy session', () => {
    const entry = local({ agentSessionId: 'S1', title: '', syncedAt: T0 });
    expect(planSessionSync([entry], [{ sessionId: 'S1', title: 'agent title', updatedAt: T1 }], { busyId: 'L1' }).patch)
      .toEqual([{ id: 'L1', title: 'agent title' }]);
  });
});

describe('needsReplay', () => {
  it('replays a stale session and an empty cache', () => {
    expect(needsReplay(local({ agentSessionId: 'S1', stale: true }), 12)).toBe(true);
    expect(needsReplay(local({ agentSessionId: 'S1' }), 0)).toBe(true);
  });

  it('leaves a cache that is level with the agent alone', () => {
    expect(needsReplay(local({ agentSessionId: 'S1' }), 12)).toBe(false);
  });

  it('has nothing to replay for a chat with no agent session yet', () => {
    expect(needsReplay(local(), 0)).toBe(false);
    expect(needsReplay(undefined, 0)).toBe(false);
  });
});
