import type { RemoteSessionInfo } from '../acp/protocol.js';

export interface SessionIndexEntry {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  /** Adopted from `session/list`; its id is the agent's own session id. */
  remote?: boolean;
  /** The agent has this conversation further along than the cached transcript. */
  stale?: boolean;
  cwd?: string;
  /** The only thing a listed `sessionId` can be matched against. */
  agentSessionId?: string;
  /** The agent `updatedAt` the cache matches. Written only by a replay or by
   *  this client's own finished turn; a local write is a different clock. */
  syncedAt?: string;
}

export interface SessionPatch {
  id: string;
  title?: string;
  cwd?: string;
  stale?: boolean;
  syncedAt?: string;
}

export interface SessionSyncPlan {
  adopt: SessionIndexEntry[];
  patch: SessionPatch[];
  stamps: Record<string, string>;
}

export interface SyncOptions {
  busyId?: string;
  justFinishedId?: string;
  now?: number;
}

function newer(remote: string, synced: string | undefined): boolean {
  if (!synced) return true;
  const a = Date.parse(remote);
  const b = Date.parse(synced);
  if (Number.isNaN(a) || Number.isNaN(b)) return remote !== synced;
  return a > b;
}

function resolve(local: SessionIndexEntry[]): Map<string, SessionIndexEntry> {
  const byAgentId = new Map<string, SessionIndexEntry>();
  for (const entry of local) {
    const agentId = entry.agentSessionId ?? (entry.remote ? entry.id : undefined);
    if (agentId) byAgentId.set(agentId, entry);
  }
  return byAgentId;
}

export function planSessionSync(
  local: SessionIndexEntry[],
  remote: RemoteSessionInfo[],
  opts: SyncOptions = {},
): SessionSyncPlan {
  const known = resolve(local);
  const plan: SessionSyncPlan = { adopt: [], patch: [], stamps: {} };

  for (const session of remote) {
    if (!session?.sessionId) continue;
    const entry = known.get(session.sessionId);
    if (session.updatedAt) plan.stamps[entry?.id ?? session.sessionId] = session.updatedAt;

    if (!entry) {
      const at = Date.parse(session.updatedAt ?? '');
      const stamped = Number.isNaN(at) ? (opts.now ?? Date.now()) : at;
      plan.adopt.push({
        id: session.sessionId,
        title: session.title || '',
        createdAt: stamped,
        updatedAt: stamped,
        messageCount: 0,
        remote: true,
        stale: true,
        agentSessionId: session.sessionId,
        ...(session.cwd ? { cwd: session.cwd } : {}),
      });
      continue;
    }

    const patch: SessionPatch = { id: entry.id };
    if (!entry.title && session.title) patch.title = session.title;
    if (session.cwd && session.cwd !== entry.cwd) patch.cwd = session.cwd;

    if (entry.id === opts.justFinishedId) {
      if (session.updatedAt && session.updatedAt !== entry.syncedAt) patch.syncedAt = session.updatedAt;
      if (entry.stale) patch.stale = false;
    } else if (
      entry.id !== opts.busyId
      && !entry.stale
      && session.updatedAt
      && newer(session.updatedAt, entry.syncedAt)
    ) {
      patch.stale = true;
    }
    if (Object.keys(patch).length > 1) plan.patch.push(patch);
  }
  return plan;
}

/** A cache with nothing in it is as good a reason to replay as an explicit stale flag. */
export function needsReplay(entry: SessionIndexEntry | undefined, cachedMessages: number): boolean {
  if (!entry?.agentSessionId) return false;
  return entry.stale === true || cachedMessages === 0;
}
