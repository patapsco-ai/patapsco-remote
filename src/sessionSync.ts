import { listRemoteSessions, loadRemoteTranscript, type DriverConfig } from './agentDriver.js';
import { serializeForStorage } from './core/chat/replay.js';
import type { PanelMessage } from './core/chat/types.js';
import { needsReplay, planSessionSync } from './core/sessions/plan.js';
import type { SessionStore } from './sessionStore.js';
import { debug, warn } from './log.js';

export interface SyncOutcome {
  changed: boolean;
  stamps: Record<string, string>;
}

const NOTHING: SyncOutcome = { changed: false, stamps: {} };

export async function syncRemoteSessions(
  cfg: DriverConfig,
  store: SessionStore,
  opts: { busyId?: string; justFinishedId?: string } = {},
): Promise<SyncOutcome> {
  const remote = await listRemoteSessions(cfg);
  if (!remote) return NOTHING;
  const plan = planSessionSync(await store.listSessions(), remote, opts);
  await store.adoptSessions(plan.adopt);
  await store.patchSessions(plan.patch);
  if (plan.adopt.length) debug(`adopted ${plan.adopt.length} session(s) from ${cfg.agentKey}`);
  return { changed: plan.adopt.length > 0 || plan.patch.length > 0, stamps: plan.stamps };
}

/**
 * Replays a session the agent has further along than the cache. `null` means
 * the cache still stands — including every failure, because a chat that renders
 * its local copy beats one that renders nothing.
 */
export async function refreshFromAgent(
  cfg: DriverConfig,
  store: SessionStore,
  localSessionId: string,
  cachedCount: number,
  syncedAt?: string,
): Promise<PanelMessage[] | null> {
  const entry = await store.entry(localSessionId);
  if (!needsReplay(entry, cachedCount)) return null;
  try {
    const messages = await loadRemoteTranscript(cfg, entry!.agentSessionId!, entry!.cwd);
    if (!messages) return null;
    await store.replaceTranscript(localSessionId, messages.map(serializeForStorage), syncedAt);
    return messages;
  } catch (err) {
    warn(`could not replay ${entry!.agentSessionId} from ${cfg.agentKey}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}
