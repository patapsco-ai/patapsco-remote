import type { Credential } from './credentials.js';
import { tlsOptionsFor } from './http.js';
import { AcpClient, type PermissionPolicy } from './core/acp/client.js';
import { isAbandonedTurnEcho, type AcpVersion, type AvailableCommand, type RemoteSessionInfo } from './core/acp/protocol.js';
import { AcpAvailability, acpCandidates, primaryFailure, probeAcp, type AcpCandidate, type DeclaredAcp, type ProbeFailure, type TransportPreference } from './core/acp/discover.js';
import type { JsonRpcTransport } from './core/acp/jsonRpc.js';
import type { LocalAccess } from './core/acp/localAccess.js';
import type { Attachment, PanelMessage, ToolCallView, TrailEntry } from './core/chat/types.js';
import { connectHttpJsonRpc, connectWsJsonRpc } from './node/acpTransport.js';
import { debug, info, warn } from './log.js';

export interface DriverHooks {
  onContentDelta(text: string): void;
  onToolCalls(calls: ToolCallView[]): void;
  onTrail(field: string, kind: string, entries: TrailEntry[], label?: string): void;
  onNotice?(text: string): void;
  onReset?(): void;
  /** Seconds since the agent last said anything, or `null` once it speaks again. */
  onQuiet?(seconds: number | null): void;
}

export interface DriverConfig {
  serverUrl: string;
  credential: Credential;
  namespace: string;
  name: string;
  agentKey: string;
  localSessionId: string;
  declaredAcp?: DeclaredAcp;
  acpUrl?: string;
  acpTransport?: TransportPreference;
  acpMaxProtocolVersion?: AcpVersion;
  acpPermissionPolicy: PermissionPolicy;
  acpCwd?: string;
  localAccess?: LocalAccess;
  onPermissionRequest?: (title: string, options: Array<{ optionId: string; name: string }>) => Promise<string | null>;
}

export class AcpUnreachable extends Error {}

export interface TurnResult {
  protocol: 'acp';
  stopReason?: string;
  agentSessionId?: string;
}

/**
 * One transport per agent per window: ACP capabilities are negotiated at
 * `initialize`, so they are a property of the connection, and every chat with
 * that agent multiplexes its own session over it.
 */
interface AcpLink {
  client: AcpClient;
  dead: boolean;
  /** Agent sessions already rehydrated on this connection. A `session/load`
   *  replays the whole conversation, so it must not happen twice. */
  loaded: Set<string>;
}

// Above the BFF's own 60s waitForUpstream deadline (measured), so its 502 and
// diagnostic arrive rather than a client-side timeout with no message.
const DECLARED_CONNECT_TIMEOUT_MS = 75_000;

let lastProbeFailure: string | undefined;

// A `session/load` this soon after a drop can replay the turn the drop cut
// short (hermes-side, open), so the reattach waits the socket out.
const REATTACH_SETTLE_MS = 2_500;

// A stalled LLM provider goes silent without erroring, and hermes waits it out
// for up to 900s, so silence is worth reporting long before it is worth killing.
const QUIET_AFTER_MS = 30_000;
const QUIET_TICK_MS = 5_000;

const availability = new AcpAvailability();
const links = new Map<string, AcpLink>();
const droppedAt = new Map<string, number>();
const listable = new Map<string, boolean>();
const lastAgentSession = new Map<string, string>();
const agentCommands = new Map<string, AvailableCommand[]>();
const attaching = new Map<string, Promise<string>>();
const commandListeners = new Set<(agentKey: string, commands: AvailableCommand[]) => void>();

/** The slash commands the agent last advertised, or `undefined` if it never has
 *  on this connection — a list it has emptied is a different answer. */
export function availableCommands(agentKey: string): AvailableCommand[] | undefined {
  return agentCommands.get(agentKey);
}

export function seedAvailableCommands(agentKey: string, commands: AvailableCommand[]): void {
  if (commands.length && !agentCommands.has(agentKey)) agentCommands.set(agentKey, commands);
}

/** Opens the session a first prompt would have opened, so the agent advertises
 *  its commands before anything is typed. Silent and best-effort. */
export async function warmAgentSession(cfg: DriverConfig): Promise<void> {
  if (agentCommands.get(cfg.agentKey)?.length) return;
  // Reattaching replays the whole conversation: a first-prompt cost, not a menu's.
  if (await recallAgentSession(`${cfg.agentKey}::${cfg.localSessionId}`)) return;
  const before = availability.get(cfg.agentKey);
  const link = await acpLink(cfg);
  if (!link) {
    // A failed warm dial must not gray the agent out: the send path owns that
    // verdict, and it reports the failure and opens a terminal instead.
    if (before === undefined) availability.forget(cfg.agentKey); else availability.set(cfg.agentKey, before);
    return;
  }
  await attachSession(cfg, link, {});
}

export function onAvailableCommands(fn: (agentKey: string, commands: AvailableCommand[]) => void): () => void {
  commandListeners.add(fn);
  return () => commandListeners.delete(fn);
}

export interface AcpSessionMemory {
  get(key: string): Promise<string | undefined> | string | undefined;
  set(key: string, agentSessionId: string): Promise<void> | void;
  clear(key: string): Promise<void> | void;
}

let sessionMemory: AcpSessionMemory | undefined;

export function setAcpSessionMemory(memory: AcpSessionMemory | undefined): void {
  sessionMemory = memory;
}

async function rememberAgentSession(key: string, id: string): Promise<void> {
  lastAgentSession.set(key, id);
  try { await sessionMemory?.set(key, id); }
  catch (err) { debug(`could not persist the ACP session id: ${err instanceof Error ? err.message : String(err)}`); }
}

async function recallAgentSession(key: string): Promise<string | undefined> {
  const inMemory = lastAgentSession.get(key);
  if (inMemory) return inMemory;
  try { return (await sessionMemory?.get(key)) || undefined; }
  catch { return undefined; }
}

/**
 * False once a dial has failed, until `AcpAvailability`'s TTL expires. A
 * declaration is not a socket, so this is the only evidence the agent chats.
 */
export function acpReachable(agentKey: string): boolean {
  return availability.get(agentKey) !== false;
}

export function resetAgentProtocol(agentKey: string): void {
  availability.forget(agentKey);
  listable.delete(agentKey);
  const link = links.get(agentKey);
  if (!link) return;
  try { link.client.close(); } catch { /* already gone */ }
  links.delete(agentKey);
}

/**
 * Forgets which agent session a chat drives. The transport is shared with every
 * other chat on this agent, so it stays open.
 */
export function releaseAcpSession(agentKey: string, localSessionId: string): void {
  const key = `${agentKey}::${localSessionId}`;
  const agentSessionId = lastAgentSession.get(key);
  lastAgentSession.delete(key);
  void Promise.resolve(sessionMemory?.clear(key)).catch(() => { /* best effort */ });
  if (agentSessionId) links.get(agentKey)?.loaded.delete(agentSessionId);
}

export async function runAgentTurn(
  cfg: DriverConfig,
  userText: string,
  attachments: Attachment[],
  hooks: DriverHooks,
  signal: AbortSignal,
): Promise<TurnResult> {
  {
    const link = await acpLink(cfg);
    if (link) {
      const agentSessionId = await attachSession(cfg, link, hooks);
      let spoke = false;
      let said = '';
      const heard = quietWatch(hooks);
      const stopReason = await link.client.prompt(userText, attachments, {
        onContentDelta: (t) => { heard.bump(); if (t) { spoke = true; said += t; } hooks.onContentDelta(t); },
        onToolCalls: (c) => { heard.bump(); hooks.onToolCalls(c); },
        onTrail: (f, k, e, l) => { heard.bump(); hooks.onTrail(f, k, e, l); },
        onNotice: hooks.onNotice,
      }, signal).finally(() => heard.stop());
      if (!signal.aborted) {
        if (isAbandonedTurnEcho(said, stopReason)) {
          hooks.onReset?.();
          hooks.onNotice?.('The agent is still finishing an earlier request, so this is not an answer to what you just asked. Send it again once that one completes.');
        } else {
          const note = stopReasonNote(stopReason, spoke);
          if (note) hooks.onNotice?.(note);
        }
      }
      return { protocol: 'acp', stopReason, agentSessionId };
    }
  }
  throw new AcpUnreachable(lastProbeFailure
    ? `This agent could not be reached over ACP: ${lastProbeFailure}`
    : 'No ACP endpoint answered for this agent.');
}


/**
 * A turn that ends on anything but `end_turn` has to say so. Refusals and limit
 * stops routinely produce no content at all, which otherwise renders as an
 * empty assistant message and reads as the client having lost the reply.
 */
function stopReasonNote(reason: string, spoke: boolean): string | undefined {
  switch (reason) {
    case 'refusal':
      return 'The agent refused this request.';
    case 'max_tokens':
      return spoke ? 'The agent hit its token limit — this answer is cut off.' : 'The agent stopped at its token limit before answering.';
    case 'max_turn_requests':
      return spoke ? 'The agent hit its turn limit — this answer may be incomplete.' : 'The agent stopped at its turn limit before answering.';
    case 'cancelled':
      return 'The agent cancelled this turn.';
    case 'end_turn':
      return spoke ? undefined : 'The agent ended the turn without saying anything.';
    default:
      return `The agent stopped: ${reason}.`;
  }
}

const driverLog = {
  debug,
  info,
  warn,
  error: (m: string, e?: unknown) => warn(e === undefined ? m : `${m}: ${e instanceof Error ? e.message : String(e)}`),
};

async function acpLink(cfg: DriverConfig): Promise<AcpLink | null> {
  const existing = links.get(cfg.agentKey);
  if (existing && !existing.dead) return existing;
  if (existing) links.delete(cfg.agentKey);

  const declared = cfg.declaredAcp?.declared === true;
  if (!declared && !cfg.acpUrl) {
    lastProbeFailure = `${cfg.agentKey} does not declare an ACP endpoint`;
    debug(lastProbeFailure);
    return null;
  }
  if (availability.get(cfg.agentKey) === false) return null;

  const candidates = acpCandidates({
    serverUrl: cfg.serverUrl,
    namespace: cfg.namespace,
    name: cfg.name,
    configuredUrl: cfg.acpUrl,
    declaredTransports: cfg.declaredAcp?.transports,
    preferred: cfg.acpTransport,
  });
  if (!candidates.length) {
    const named = cfg.declaredAcp?.transports?.join(', ') || 'none';
    lastProbeFailure = `${cfg.agentKey} declares only ACP transports this client does not speak (${named})`;
    warn(lastProbeFailure);
    availability.set(cfg.agentKey, false);
    return null;
  }

  const tls = await tlsOptionsFor(cfg.credential);
  const headers = {
    Authorization: `Bearer ${cfg.credential.token}`,
    'X-PatapscoAI-Token': cfg.credential.token,
  };
  const timeoutMs = declared ? DECLARED_CONNECT_TIMEOUT_MS : undefined;

  let client: AcpClient | undefined;
  const failures: ProbeFailure[] = [];
  const connect = (candidate: AcpCandidate): Promise<JsonRpcTransport> => candidate.transport === 'http'
    // The BFF's REST surface takes a real Authorization header; only the
    // WebSocket path has to smuggle the bearer through the query string.
    ? connectHttpJsonRpc(candidate.url, {
      headers,
      insecure: cfg.credential.insecure,
      caCertPath: cfg.credential.caCertPath,
      timeoutMs,
    })
    : connectWsJsonRpc(candidate.url, { headers, tls, timeoutMs });

  const probe = await probeAcp(
    candidates,
    connect,
    async (transport) => {
      const candidate = buildClient(cfg, transport);
      await candidate.initialize();
      client = candidate;
    },
    driverLog,
    failures,
  );

  if (!probe || !client) {
    availability.set(cfg.agentKey, false);
    lastProbeFailure = primaryFailure(failures);
    const how = declared
      ? `ACP is declared for ${cfg.agentKey} but the socket did not answer`
      : `ACP not available for ${cfg.agentKey}`;
    if (declared) warn(how); else debug(how);
    return null;
  }
  lastProbeFailure = undefined;
  availability.set(cfg.agentKey, true);
  info(`ACP over ${probe.candidate.transport} for ${cfg.agentKey}`);

  const link: AcpLink = { client, dead: false, loaded: new Set() };
  probe.transport.onClose(() => {
    link.dead = true;
    links.delete(cfg.agentKey);
    droppedAt.set(cfg.agentKey, Date.now());
    debug(`ACP socket for ${cfg.agentKey} closed`);
  });
  links.set(cfg.agentKey, link);
  return link;
}

function quietWatch(hooks: DriverHooks): { bump: () => void; stop: () => void } {
  let last = Date.now();
  let quiet = false;
  const timer = setInterval(() => {
    const seconds = Math.round((Date.now() - last) / 1000);
    if (seconds * 1000 >= QUIET_AFTER_MS) { quiet = true; hooks.onQuiet?.(seconds); }
  }, QUIET_TICK_MS);
  timer.unref?.();
  return {
    bump: () => {
      last = Date.now();
      if (quiet) { quiet = false; hooks.onQuiet?.(null); }
    },
    stop: () => { clearInterval(timer); if (quiet) hooks.onQuiet?.(null); },
  };
}

async function settleAfterDrop(agentKey: string): Promise<void> {
  const dropped = droppedAt.get(agentKey);
  if (dropped === undefined) return;
  droppedAt.delete(agentKey);
  const wait = REATTACH_SETTLE_MS - (Date.now() - dropped);
  if (wait <= 0) return;
  debug(`waiting ${wait}ms before reattaching to ${agentKey}`);
  await new Promise((r) => setTimeout(r, wait));
}

/** Points the shared connection at this chat's agent session, opening or
 *  rehydrating one the first time this connection sees it. */
function attachSession(cfg: DriverConfig, link: AcpLink, hooks: Pick<DriverHooks, 'onNotice'>): Promise<string> {
  const key = `${cfg.agentKey}::${cfg.localSessionId}`;
  // A warm-up and a first prompt both want this, and two `session/new` calls
  // would leave the chat driving an agent session nothing is bound to.
  const inflight = attaching.get(key);
  if (inflight) return inflight;
  const opening = openSession(key, cfg, link, hooks).finally(() => attaching.delete(key));
  attaching.set(key, opening);
  return opening;
}

async function openSession(key: string, cfg: DriverConfig, link: AcpLink, hooks: Pick<DriverHooks, 'onNotice'>): Promise<string> {
  const client = link.client;
  const previous = await recallAgentSession(key);
  if (previous) {
    if (link.loaded.has(previous)) {
      client.useSession(previous);
      return previous;
    }
    if (client.canReattach()) {
      try {
        await settleAfterDrop(cfg.agentKey);
        await client.loadSession(previous, {});
        link.loaded.add(previous);
        info(`ACP session ${previous} reloaded`);
        return previous;
      } catch (err) {
        warn(`ACP session/load failed for ${previous}; starting a new agent session: ${err instanceof Error ? err.message : String(err)}`);
        hooks.onNotice?.('Reconnected to the agent, but its previous context could not be restored — this chat starts fresh on the agent side.');
      }
    } else {
      hooks.onNotice?.('Reconnected to the agent. It does not support reloading a session, so its context for this chat starts fresh.');
    }
  }
  const opened = await client.newSession();
  link.loaded.add(opened);
  await rememberAgentSession(key, opened);
  info(`ACP session ${opened} open for ${cfg.agentKey}`);
  return opened;
}

/**
 * The sessions the agent itself holds, newest first, or `null` when it does not
 * serve `session/list` — which is a different answer from "no sessions".
 */
export async function listRemoteSessions(cfg: DriverConfig): Promise<RemoteSessionInfo[] | null> {
  // Polled: an agent that cannot list must not spend a 75s connect per tick.
  if (listable.get(cfg.agentKey) === false) return null;
  const link = await acpLink(cfg);
  if (!link || !link.client.canListSessions()) {
    listable.set(cfg.agentKey, false);
    return null;
  }
  listable.set(cfg.agentKey, true);
  try {
    return await link.client.listRemoteSessions();
  } catch (err) {
    warn(`session/list failed for ${cfg.agentKey}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/** Replays one agent-side session into stored messages. */
export async function loadRemoteTranscript(
  cfg: DriverConfig,
  agentSessionId: string,
  cwd?: string,
): Promise<PanelMessage[] | null> {
  const link = await acpLink(cfg);
  if (!link) return null;
  await settleAfterDrop(cfg.agentKey);
  const messages = await link.client.openRemoteSession(agentSessionId, agentSessionId.slice(0, 8), cwd);
  link.loaded.add(agentSessionId);
  return messages;
}

/** The agent session a chat is bound to, for the index that `session/list` is matched against. */
export function agentSessionFor(agentKey: string, localSessionId: string): Promise<string | undefined> {
  return Promise.resolve(recallAgentSession(`${agentKey}::${localSessionId}`));
}

export async function bindAgentSession(agentKey: string, localSessionId: string, agentSessionId: string): Promise<void> {
  await rememberAgentSession(`${agentKey}::${localSessionId}`, agentSessionId);
  links.get(agentKey)?.loaded.add(agentSessionId);
}

function buildClient(cfg: DriverConfig, transport: JsonRpcTransport): AcpClient {
  return new AcpClient({
    transport,
    log: driverLog,
    cwd: cfg.acpCwd,
    maxProtocolVersion: cfg.acpMaxProtocolVersion,
    permissionPolicy: cfg.acpPermissionPolicy,
    localAccess: cfg.localAccess,
    onAvailableCommands: (_sessionId, commands) => {
      info(`${cfg.agentKey} advertises ${commands.length} slash command(s): ${commands.map((c) => c.name).join(', ') || '(none)'}`);
      agentCommands.set(cfg.agentKey, commands);
      for (const fn of commandListeners) fn(cfg.agentKey, commands);
    },
    onPermissionRequest: cfg.onPermissionRequest
      ? (req) => cfg.onPermissionRequest!(
        req.toolCall?.title || req.toolCall?.toolCallId || 'a tool call',
        (req.options || []).map((o) => ({ optionId: o.optionId, name: o.name })),
      )
      : undefined,
  });
}
