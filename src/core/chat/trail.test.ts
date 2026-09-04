import { describe, it, expect } from 'vitest';
import { mergeTrailEntry, type TrailEntry } from './trail';

// Projection materializes every key, so a completion event arrives with
// args/name/summary explicitly set to undefined rather than absent. These tests
// pin that shape, not a tidied-up version of it.
const projected = (e: Partial<TrailEntry>): TrailEntry => ({
  id: e.id ?? '',
  name: e.name,
  args: e.args,
  status: e.status,
  ok: e.ok,
  summary: e.summary,
  result: e.result,
  at: e.at,
  round: e.round,
});

describe('mergeTrailEntry', () => {
  const running = projected({
    id: 'call-1',
    name: 'terminal',
    args: '{"command":"grep -r Arg::new"}',
    status: 'running',
  });

  it('keeps the args when a completion event omits them', () => {
    // The reported bug: a finished tool card rendered with an empty body
    // because the completion event replaced the running entry wholesale.
    const done = mergeTrailEntry(running, projected({ id: 'call-1', status: 'completed' }));
    expect(done.args).toBe('{"command":"grep -r Arg::new"}');
    expect(done.name).toBe('terminal');
    expect(done.status).toBe('completed');
  });

  it('is not equivalent to a spread — undefined own properties must not clobber', () => {
    const next = projected({ id: 'call-1', status: 'completed' });
    expect({ ...running, ...next }.args).toBeUndefined(); // what the naive fix would do
    expect(mergeTrailEntry(running, next).args).toBe(running.args);
  });

  it('takes new values when the update actually carries them', () => {
    const merged = mergeTrailEntry(running, projected({
      id: 'call-1',
      status: 'completed',
      result: 'src/args.rs:12',
      summary: '1 match',
      ok: true,
    }));
    expect(merged).toMatchObject({
      status: 'completed',
      result: 'src/args.rs:12',
      summary: '1 match',
      ok: true,
      args: running.args,
    });
  });

  it('treats an empty string as "not carried" so a blank field cannot erase args', () => {
    expect(mergeTrailEntry(running, projected({ id: 'call-1', args: '' })).args).toBe(running.args);
  });

  it('lets ok:false through — it is meaningful, not missing', () => {
    const merged = mergeTrailEntry(
      projected({ id: 'call-1', name: 'terminal', ok: true }),
      projected({ id: 'call-1', ok: false, status: 'error' }),
    );
    expect(merged.ok).toBe(false);
    expect(merged.name).toBe('terminal');
  });

  it('covers every field — a new TrailEntry key must be handled in the merge', () => {
    // Guards the hand-written field list: anything the merge forgets shows up
    // here as a value that failed to carry over from `prev`.
    const full: Required<TrailEntry> = {
      id: 'call-1',
      name: 'terminal',
      args: '{"a":1}',
      status: 'running',
      ok: true,
      summary: 'one match',
      result: 'src/args.rs:12',
      at: 42,
      round: 1,
    };
    const merged = mergeTrailEntry(full, projected({ id: 'call-1' }));
    for (const key of Object.keys(full) as Array<keyof TrailEntry>) {
      expect(merged[key], `merge dropped "${key}"`).toEqual(full[key]);
    }
  });

  it('does not mutate either input', () => {
    const prev = projected({ id: 'call-1', name: 'terminal', args: 'a' });
    const next = projected({ id: 'call-1', status: 'completed' });
    mergeTrailEntry(prev, next);
    expect(prev.status).toBeUndefined();
    expect(next.args).toBeUndefined();
  });
});
