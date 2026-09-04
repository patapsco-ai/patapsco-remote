import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';

vi.mock('./log.js', () => ({ debug() {}, warn() {}, info() {}, error() {} }));

let tmp: string;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sessstore-'));
  process.env.XDG_DATA_HOME = tmp;
});
afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
  delete process.env.XDG_DATA_HOME;
});

async function freshStore() {
  const { SessionStore } = await import('./sessionStore.js');
  return new SessionStore('localhost:8081/default/hermes-http');
}

describe('SessionStore', () => {
  it('creates an active session when none exist', async () => {
    const store = await freshStore();
    const active = await store.ensureActiveSession();
    expect(active.sessionId).toBeTruthy();
    expect(active.transcript).toEqual([]);
    expect(await store.listSessions()).toHaveLength(1);
  });

  it('round-trips the agent slash commands, and answers with none before any arrive', async () => {
    const store = await freshStore();
    expect(await store.loadCommands()).toEqual([]);
    await store.saveCommands([{ name: 'plan', description: 'Plan it', input: { hint: 'goal' } }]);
    expect(await store.loadCommands()).toEqual([{ name: 'plan', description: 'Plan it', input: { hint: 'goal' } }]);
    await store.saveCommands([]);
    expect(await store.loadCommands()).toEqual([]);
  });

  it('persists a transcript as JSONL and auto-titles from the first user message', async () => {
    const store = await freshStore();
    const { sessionId } = await store.ensureActiveSession();
    await store.saveTranscript(sessionId, [
      { role: 'user', content: 'Bro! What it be?' },
      { role: 'assistant', content: 'Vibing.' },
    ]);
    const list = await store.listSessions();
    expect(list[0].title).toBe('Bro! What it be?');
    expect(list[0].messageCount).toBe(2);
    // round-trips
    expect(await store.loadTranscript(sessionId)).toEqual([
      { role: 'user', content: 'Bro! What it be?' },
      { role: 'assistant', content: 'Vibing.' },
    ]);
    // stored as JSONL (one record per line)
    const raw = await fs.readFile(
      path.join(tmp, 'patapsco-ai/sessions/localhost_8081/default/hermes-http', `${sessionId}.jsonl`),
      'utf8',
    );
    expect(raw.trim().split('\n')).toHaveLength(2);
  });

  it('switch / rename / delete and a new session', async () => {
    const store = await freshStore();
    const a = await store.ensureActiveSession();
    const b = await store.createSession();
    expect(b).not.toBe(a.sessionId);
    await store.renameSession(a.sessionId, 'First chat');
    const switched = await store.switchToSession(a.sessionId);
    expect(switched.sessionId).toBe(a.sessionId);
    await store.deleteSession(b);
    const list = await store.listSessions();
    expect(list.map((s) => s.id)).toEqual([a.sessionId]);
    expect(list[0].title).toBe('First chat');
  });

  it('serializes concurrent saves via the lockfile (no lost write)', async () => {
    const store = await freshStore();
    const { sessionId } = await store.ensureActiveSession();
    await Promise.all([
      store.saveTranscript(sessionId, [{ role: 'user', content: 'one' }]),
      store.saveTranscript(sessionId, [{ role: 'user', content: 'two' }]),
      store.saveTranscript(sessionId, [{ role: 'user', content: 'three' }]),
    ]);
    const t = await store.loadTranscript(sessionId);
    expect(t).toHaveLength(1);
    expect(['one', 'two', 'three']).toContain(t[0].content);
    // lock released
    const dir = path.join(tmp, 'patapsco-ai/sessions/localhost_8081/default/hermes-http');
    const leftover = (await fs.readdir(dir)).filter((f) => f.endsWith('.lock'));
    expect(leftover).toEqual([]);
  });
});

describe('an unwritable data root', () => {
  it('keeps history under the config root instead of disabling it', async () => {
    const blocker = path.join(tmp, 'blocker');
    await fs.writeFile(blocker, '');
    const config = await fs.mkdtemp(path.join(os.tmpdir(), 'sesscfg-'));
    process.env.XDG_DATA_HOME = blocker;
    process.env.XDG_CONFIG_HOME = config;
    try {
      vi.resetModules();
      const { SessionStore } = await import('./sessionStore.js');
      const store = new SessionStore('localhost:8081/default/hermes-http');
      expect(store.location.startsWith(config)).toBe(true);
      const active = await store.ensureActiveSession();
      expect(active.sessionId).toBeTruthy();
      expect(await store.listSessions()).toHaveLength(1);
    } finally {
      delete process.env.XDG_CONFIG_HOME;
      await fs.rm(config, { recursive: true, force: true });
      vi.resetModules();
    }
  });

  it('lets an explicit data root fail loudly rather than moving the history', async () => {
    const blocker = path.join(tmp, 'blocker2');
    await fs.writeFile(blocker, '');
    const { SessionStore } = await import('./sessionStore.js');
    const store = new SessionStore('localhost:8081/default/hermes-http', blocker);
    await expect(store.createSession()).rejects.toThrow();
  });
});
