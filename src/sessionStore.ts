import { promises as fs, mkdirSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { AvailableCommand } from './core/acp/protocol.js';
import type { SessionIndexEntry, SessionPatch } from './core/sessions/plan.js';
import { debug, warn } from './log.js';

export type { SessionIndexEntry, SessionPatch };

interface StoredMessage {
  role?: string;
  content?: unknown;
}

export interface ActiveSession {
  sessionId: string;
  transcript: StoredMessage[];
}

const LOCK_TIMEOUT_MS = 30_000;
const STALE_LOCK_MS = 60_000;

function dataRoot(): string {
  const xdg = process.env.XDG_DATA_HOME;
  const base = xdg && xdg.trim() ? xdg : path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'patapsco-ai', 'sessions');
}

function configFallbackRoot(): string {
  const xdg = process.env.XDG_CONFIG_HOME;
  const base = xdg && xdg.trim() ? xdg : path.join(os.homedir(), '.config');
  return path.join(base, 'patapsco-ai', 'sessions');
}

const resolvedRoots = new Map<string, string>();

/** A host with no store silently stops syncing, adopting and persisting. */
function writableRoot(preferred: string): string {
  const cached = resolvedRoots.get(preferred);
  if (cached) return cached;
  let chosen = preferred;
  try {
    mkdirSync(preferred, { recursive: true });
  } catch (err) {
    const fallback = configFallbackRoot();
    if (preferred === fallback) throw err;
    mkdirSync(fallback, { recursive: true });
    warn(`${preferred} is not writable (${(err as NodeJS.ErrnoException).code}); keeping chat history in ${fallback}`);
    chosen = fallback;
  }
  resolvedRoots.set(preferred, chosen);
  return chosen;
}

const sanitize = (s: string): string => s.replace(/[^A-Za-z0-9._-]/g, '_') || '_';

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function withLock<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const lock = `${file}.lock`;
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let handle: fs.FileHandle | undefined;
  for (;;) {
    try {
      handle = await fs.open(lock, 'wx');
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const age = await fs.stat(lock).then((s) => Date.now() - s.mtimeMs).catch(() => 0);
      if (age > STALE_LOCK_MS) {
        warn(`Stealing stale session lock (${Math.round(age / 1000)}s old): ${lock}`);
        await fs.unlink(lock).catch(() => {});
        continue;
      }
      if (Date.now() > deadline) throw new Error(`Timed out after 30s waiting for session lock ${lock}`);
      await sleep(80 + Math.floor(Math.random() * 120));
    }
  }
  try {
    return await fn();
  } finally {
    try { await handle.close(); } catch { /* */ }
    try { await fs.unlink(lock); } catch { /* */ }
  }
}

async function readJSON<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function generateId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export class SessionStore {
  private readonly dir: string;

  /**
   * @param partition e.g. `localhost:8081/default/hermes-http` — sanitized per-segment.
   * @param root Override the transcript root. The relay takes `--data-root`,
   * because the XDG default is not always writable (a devcontainer whose
   * `~/.local/share` belongs to root), and a chat that cannot persist should
   * say so rather than losing every reload.
   */
  constructor(partition: string, root?: string) {
    const segs = partition.split('/').map(sanitize);
    this.dir = path.join(root ?? writableRoot(dataRoot()), ...segs);
  }

  get location(): string { return this.dir; }

  private get indexFile(): string { return path.join(this.dir, 'index.json'); }
  private get activeFile(): string { return path.join(this.dir, 'active'); }
  private transcriptFile(id: string): string { return path.join(this.dir, `${sanitize(id)}.jsonl`); }
  private get commandsFile(): string { return path.join(this.dir, 'commands.json'); }

  /** Last advertised slash commands for this agent. Cached across reloads
   *  because ACP only pushes them, and not before a session is open. */
  loadCommands(): Promise<AvailableCommand[]> {
    return readJSON<AvailableCommand[]>(this.commandsFile, []);
  }

  async saveCommands(commands: AvailableCommand[]): Promise<void> {
    const next = JSON.stringify(commands, null, 2);
    if (next === await fs.readFile(this.commandsFile, 'utf8').catch(() => undefined)) return;
    await this.ensureDir();
    await fs.writeFile(this.commandsFile, next);
  }

  private async ensureDir(): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
  }

  private loadIndex(): Promise<SessionIndexEntry[]> {
    return readJSON<SessionIndexEntry[]>(this.indexFile, []);
  }

  async listSessions(): Promise<SessionIndexEntry[]> {
    const index = await this.loadIndex();
    return index.sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt));
  }

  async loadTranscript(id: string): Promise<StoredMessage[]> {
    let raw: string;
    try { raw = await fs.readFile(this.transcriptFile(id), 'utf8'); }
    catch { return []; }
    const out: StoredMessage[] = [];
    for (const line of raw.split('\n')) {
      const t = line.trim();
      if (!t) continue;
      try { out.push(JSON.parse(t)); } catch { /* skip a corrupt line */ }
    }
    return out;
  }

  async createSession(): Promise<string> {
    await this.ensureDir();
    const id = generateId();
    const now = Date.now();
    await withLock(this.indexFile, async () => {
      const index = await this.loadIndex();
      index.unshift({ id, title: '', createdAt: now, updatedAt: now, messageCount: 0 });
      await fs.writeFile(this.indexFile, JSON.stringify(index, null, 2));
    });
    await fs.writeFile(this.transcriptFile(id), '');
    await fs.writeFile(this.activeFile, id).catch(() => {});
    debug(`Created chat session ${id} in ${this.dir}`);
    return id;
  }

  async switchToSession(id: string): Promise<ActiveSession> {
    await fs.writeFile(this.activeFile, id).catch(() => {});
    return { sessionId: id, transcript: await this.loadTranscript(id) };
  }

  async saveTranscript(id: string, transcript: StoredMessage[]): Promise<void> {
    await this.ensureDir();
    const jsonl = transcript.map((m) => JSON.stringify(m)).join('\n');
    await withLock(this.transcriptFile(id), async () => {
      await fs.writeFile(this.transcriptFile(id), jsonl);
    });
    await withLock(this.indexFile, async () => {
      const index = await this.loadIndex();
      const entry = index.find((s) => s.id === id);
      if (!entry) return;
      entry.updatedAt = Date.now();
      entry.messageCount = transcript.filter((m) => m.role === 'user' || m.role === 'assistant').length;
      if (!entry.title) {
        const firstUser = transcript.find((m) => m.role === 'user');
        const content = firstUser && typeof firstUser.content === 'string' ? firstUser.content : '';
        if (content) entry.title = content.slice(0, 60) + (content.length > 60 ? '…' : '');
      }
      await fs.writeFile(this.indexFile, JSON.stringify(index, null, 2));
    });
  }

  async entry(id: string): Promise<SessionIndexEntry | undefined> {
    return (await this.loadIndex()).find((s) => s.id === id);
  }

  /** Inserts sessions the agent knows about and this client does not. */
  async adoptSessions(entries: SessionIndexEntry[]): Promise<void> {
    if (!entries.length) return;
    await this.ensureDir();
    await withLock(this.indexFile, async () => {
      const index = await this.loadIndex();
      const known = new Set(index.map((s) => s.id));
      const added = entries.filter((e) => !known.has(e.id));
      if (!added.length) return;
      index.push(...added);
      await fs.writeFile(this.indexFile, JSON.stringify(index, null, 2));
      debug(`Adopted ${added.length} agent session(s) into ${this.dir}`);
    });
  }

  async patchSessions(patches: SessionPatch[]): Promise<void> {
    if (!patches.length) return;
    await withLock(this.indexFile, async () => {
      const index = await this.loadIndex();
      let touched = false;
      for (const patch of patches) {
        const entry = index.find((s) => s.id === patch.id);
        if (!entry) continue;
        if (patch.title !== undefined) entry.title = patch.title;
        if (patch.cwd !== undefined) entry.cwd = patch.cwd;
        if (patch.stale !== undefined) entry.stale = patch.stale;
        if (patch.syncedAt !== undefined) entry.syncedAt = patch.syncedAt;
        touched = true;
      }
      if (touched) await fs.writeFile(this.indexFile, JSON.stringify(index, null, 2));
    });
  }

  async bindAgentSession(id: string, agentSessionId: string): Promise<void> {
    await withLock(this.indexFile, async () => {
      const index = await this.loadIndex();
      const entry = index.find((s) => s.id === id);
      if (!entry || entry.agentSessionId === agentSessionId) return;
      entry.agentSessionId = agentSessionId;
      await fs.writeFile(this.indexFile, JSON.stringify(index, null, 2));
    });
  }

  /** `syncedAt` must be the stamp listed *before* the replay, or a turn that landed in between is lost. */
  async replaceTranscript(id: string, transcript: StoredMessage[], syncedAt?: string): Promise<void> {
    await this.ensureDir();
    const jsonl = transcript.map((m) => JSON.stringify(m)).join('\n');
    await withLock(this.transcriptFile(id), async () => {
      await fs.writeFile(this.transcriptFile(id), jsonl);
    });
    await withLock(this.indexFile, async () => {
      const index = await this.loadIndex();
      const entry = index.find((s) => s.id === id);
      if (!entry) return;
      entry.stale = false;
      if (syncedAt) entry.syncedAt = syncedAt;
      entry.messageCount = transcript.filter((m) => m.role === 'user' || m.role === 'assistant').length;
      await fs.writeFile(this.indexFile, JSON.stringify(index, null, 2));
    });
  }

  async renameSession(id: string, title: string): Promise<void> {
    await withLock(this.indexFile, async () => {
      const index = await this.loadIndex();
      const entry = index.find((s) => s.id === id);
      if (!entry) return;
      entry.title = title;
      await fs.writeFile(this.indexFile, JSON.stringify(index, null, 2));
    });
  }

  async deleteSession(id: string): Promise<void> {
    await withLock(this.indexFile, async () => {
      const index = (await this.loadIndex()).filter((s) => s.id !== id);
      await fs.writeFile(this.indexFile, JSON.stringify(index, null, 2));
    });
    await fs.unlink(this.transcriptFile(id)).catch(() => {});
    const active = await fs.readFile(this.activeFile, 'utf8').catch(() => '');
    if (active.trim() === id) await fs.unlink(this.activeFile).catch(() => {});
  }

  async ensureActiveSession(): Promise<ActiveSession> {
    const active = (await fs.readFile(this.activeFile, 'utf8').catch(() => '')).trim();
    const index = await this.listSessions();
    if (active && index.some((s) => s.id === active)) {
      return { sessionId: active, transcript: await this.loadTranscript(active) };
    }
    if (index.length > 0) {
      await fs.writeFile(this.activeFile, index[0].id).catch(() => {});
      return { sessionId: index[0].id, transcript: await this.loadTranscript(index[0].id) };
    }
    const id = await this.createSession();
    return { sessionId: id, transcript: [] };
  }
}
