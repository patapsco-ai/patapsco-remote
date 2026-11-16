import type { Logger } from '../ports.js';
import type { Attachment, ToolCallView, TrailEntry } from '../chat/types.js';
import { JsonRpcPeer, type JsonRpcTransport } from './jsonRpc.js';
import { clientCapabilitiesFor, registerLocalHandlers, servesAnything, type LocalAccess, type LocalHandlers } from './localAccess.js';
import { AcpTurnFolder, type AcpStreamHooks } from './sessionStream.js';
import { AcpTranscriptCollector } from './transcript.js';
import {
  M,
  MAX_PROTOCOL_VERSION,
  agentMethods,
  offered,
  type AcpVersion,
  type AvailableCommand,
  type ClientInfo,
  type ContentBlock,
  type ElicitationRequest,
  type ElicitationResponse,
  type InitializeResponse,
  type NewSessionResponse,
  type PermissionOption,
  type PromptResponse,
  type SessionCapabilities,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type ListSessionsResponse,
  type RemoteSessionInfo,
  type SessionNotification,
  type StopReason,
} from './protocol.js';
import type { PanelMessage } from '../chat/types.js';

export type PermissionPolicy = 'allow_once' | 'ask' | 'deny';

export class AcpVersionMismatchError extends Error {
  constructor(message: string, readonly agentVersion: number) {
    super(message);
    this.name = 'AcpVersionMismatchError';
  }
}

export interface ContextUsage {
  used: number;
  size: number;
  cost?: { amount?: number; currency?: string };
}

export interface AcpClientOptions {
  transport: JsonRpcTransport;
  maxProtocolVersion?: AcpVersion;
  log?: Logger;
  cwd?: string;
  permissionPolicy?: PermissionPolicy;
  /** `requestId` is the gateway's own id for this question (it lets another window's answer close this one). */
  onPermissionRequest?: (req: RequestPermissionRequest, requestId?: unknown) => Promise<string | null>;
  /** ACP form elicitation. Without one every question is declined. */
  onElicitation?: (req: ElicitationRequest, requestId?: unknown) => Promise<ElicitationResponse>;
  cancelGraceMs?: number;
  localAccess?: LocalAccess;
  onAvailableCommands?: (sessionId: string, commands: AvailableCommand[]) => void;
  /** One id per editor window, so a gateway lets the window's reconnect replace its old connection at once. */
  windowId?: string;
  /** ACP `usage_update`: how full the context window is. */
  onUsage?: (usage: ContextUsage) => void;
  /** Non-ACP notifications from a gateway in the path (`_zipties/*`), by method. */
  notifications?: Record<string, (params: unknown) => void>;
  onOrphanResponse?: (msg: Record<string, unknown>) => void;
  /** Where notices land when no prompt of ours is in flight. */
  onNotice?: (text: string) => void;
}

/** A gateway asking, on a sub-agent's behalf, to use this editor (zip-ties 16). Always a human decision. */
export function isEditorDelegation(req: RequestPermissionRequest | undefined): boolean {
  const raw = req?.toolCall?.rawInput;
  return !!raw && typeof raw === 'object' && (raw as { delegate?: unknown }).delegate === 'editor';
}

const CANCEL_GRACE_MS = 10_000;
const MAX_SESSION_PAGES = 100;
// The gateway maps a name containing "code"/"vscode" to "VS Code" (zip-ties 45 §4); `title` stays ours.
export const CLIENT_INFO: ClientInfo = { name: 'vscode', title: 'Patapsco Remote', version: '0.2.0' };
const CLIENT_META = { 'zip-ties/client': CLIENT_INFO };

export interface AcpPromptHooks extends AcpStreamHooks {
  onStopReason?: (reason: StopReason) => void;
  onNotice?: (text: string) => void;
}

export class AcpClient {
  private readonly peer: JsonRpcPeer;
  private readonly log?: Logger;
  private readonly cwd: string;
  private readonly policy: PermissionPolicy;
  private readonly askPermission?: (req: RequestPermissionRequest, requestId?: unknown) => Promise<string | null>;
  private readonly askElicitation?: (req: ElicitationRequest, requestId?: unknown) => Promise<ElicitationResponse>;
  private init?: InitializeResponse;
  private readonly maxVersion: AcpVersion;
  private readonly cancelGraceMs: number;
  private version: AcpVersion = 1;
  private sessionId?: string;
  private folder?: AcpTurnFolder;
  private sink?: { apply(update: SessionNotification['update']): void };
  private idle?: { apply(update: SessionNotification['update']): void };
  private hooks?: AcpPromptHooks;
  private readonly idleNotice?: (text: string) => void;
  private readonly clientCaps: ReturnType<typeof clientCapabilitiesFor>;
  private readonly local?: LocalHandlers;
  private readonly onCommands?: (sessionId: string, commands: AvailableCommand[]) => void;
  private readonly onUsage?: (usage: ContextUsage) => void;
  private readonly meta: Record<string, unknown>;

  constructor(opts: AcpClientOptions) {
    this.log = opts.log;
    this.cwd = opts.cwd || '/';
    this.policy = opts.permissionPolicy || 'allow_once';
    this.maxVersion = opts.maxProtocolVersion ?? MAX_PROTOCOL_VERSION;
    this.cancelGraceMs = opts.cancelGraceMs ?? CANCEL_GRACE_MS;
    this.askPermission = opts.onPermissionRequest;
    this.askElicitation = opts.onElicitation;
    this.onCommands = opts.onAvailableCommands;
    this.onUsage = opts.onUsage;
    this.meta = opts.windowId ? { ...CLIENT_META, 'zip-ties/window': opts.windowId } : CLIENT_META;
    this.idleNotice = opts.onNotice;
    this.peer = new JsonRpcPeer(opts.transport, (m) => this.log?.debug(`acp: ${m}`));
    for (const [method, handler] of Object.entries(opts.notifications ?? {})) this.peer.notify(method, handler);
    if (opts.onOrphanResponse) this.peer.onOrphanResponse(opts.onOrphanResponse);

    this.peer.notify(M.update, (params) => {
      const note = params as SessionNotification;
      if (!note?.update) return;
      // Ahead of the session filter: the agent advertises commands while
      // `session/new` is still in flight, so `this.sessionId` is another chat's.
      if (note.update.sessionUpdate === 'available_commands_update') {
        const commands = (note.update as { availableCommands?: AvailableCommand[] }).availableCommands;
        if (Array.isArray(commands)) this.onCommands?.(note.sessionId || this.sessionId || '', commands);
        return;
      }
      if (this.sessionId && note.sessionId && note.sessionId !== this.sessionId) return;
      if (note.update.sessionUpdate === 'usage_update') {
        const u = note.update as Partial<ContextUsage>;
        if (typeof u.size === 'number' && u.size > 0) this.onUsage?.({ used: Number(u.used) || 0, size: u.size, cost: u.cost });
        return;
      }
      (this.sink ?? this.idle)?.apply(note.update);
    });

    this.peer.handle(M.requestPermission, (params, id) => this.decide(params as RequestPermissionRequest, id));
    this.peer.handle(M.elicitationCreate, (params, id) => this.elicit(params as ElicitationRequest, id));

    this.clientCaps = clientCapabilitiesFor(opts.localAccess, !!opts.onElicitation);
    if (opts.localAccess && servesAnything(opts.localAccess)) {
      this.local = registerLocalHandlers(this.peer, opts.localAccess);
    }
    const refuse = (): never => { throw new Error('client exposes no filesystem'); };
    if (!this.clientCaps.fs?.readTextFile) this.peer.handle(M.readTextFile, refuse);
    if (!this.clientCaps.fs?.writeTextFile) this.peer.handle(M.writeTextFile, refuse);
  }

  get capabilities(): InitializeResponse | undefined { return this.init; }
  get protocolVersion(): AcpVersion { return this.version; }
  get agentCapabilities(): InitializeResponse['agentCapabilities'] {
    return this.init?.agentCapabilities ?? this.init?.capabilities;
  }
  get activeSession(): string | undefined { return this.sessionId; }

  async initialize(): Promise<InitializeResponse> {
    // Both capability spellings go out together: it is the only way to
    // advertise 2 without breaking agents that cannot negotiate down.
    const res = await this.peer.request<InitializeResponse>(M.initialize, {
      protocolVersion: this.maxVersion,
      clientCapabilities: this.clientCaps,
      capabilities: this.clientCaps,
      clientInfo: CLIENT_INFO,
      info: CLIENT_INFO,
      _meta: this.meta,
    });
    if (typeof res?.protocolVersion !== 'number') {
      throw new Error('ACP initialize returned no protocolVersion');
    }
    if (res.protocolVersion > this.maxVersion) {
      const msg = `agent speaks ACP v${res.protocolVersion}, this client speaks up to v${this.maxVersion} — the agent does not negotiate down, so this client needs updating`;
      this.log?.error(`ACP version mismatch: ${msg}`);
      throw new AcpVersionMismatchError(msg, res.protocolVersion);
    }
    this.version = res.protocolVersion >= 2 ? 2 : 1;
    this.init = res;
    this.log?.debug(`ACP initialize result: ${JSON.stringify(res)}`);
    // authMethods is recorded because this client never calls `authenticate`:
    // if a session or prompt ever fails for auth reasons, what the agent
    // offered is the first thing anyone will want and it is not asked for twice.
    const info = res.agentInfo ?? res.info;
    const who = info?.name ? `${info.name}${info.version ? ` ${info.version}` : ''}` : 'agent';
    const auth = res.authMethods?.length ? res.authMethods.map((m) => m.id).join(',') : 'none';
    this.log?.info(`ACP v${this.version} ${who}; reattach=${this.canReattach()} list=${this.canListSessions()} authMethods=${auth} local=${describeLocal(this.clientCaps)}`);
    return res;
  }

  async authenticate(methodId: string): Promise<void> {
    await this.peer.request(agentMethods(this.version).authenticate, { methodId });
  }

  /** v2 has no `loadSession` capability flag; `session/resume` is always present. */
  canReattach(): boolean {
    return this.version >= 2
      || !!this.agentCapabilities?.loadSession
      || offered(this.sessionCapabilities?.resume);
  }

  get sessionCapabilities(): SessionCapabilities | undefined {
    return this.agentCapabilities?.sessionCapabilities;
  }

  canListSessions(): boolean {
    return offered(this.sessionCapabilities?.list);
  }

  /** Points later prompts at an already-open agent session. */
  useSession(sessionId: string | undefined): void {
    this.sessionId = sessionId;
  }

  /** A session a gateway already opened and initialized for us: no handshake of our own. */
  adoptSession(sessionId: string, init?: Partial<InitializeResponse>): void {
    this.sessionId = sessionId;
    if (init && !this.init) {
      this.init = { protocolVersion: init.protocolVersion ?? 1, ...init };
      this.version = (init.protocolVersion ?? 1) >= 2 ? 2 : 1;
    }
  }

  /** Receives updates that arrive outside a prompt of ours (a turn another party started). */
  setIdleSink(sink: { apply(update: SessionNotification['update']): void } | undefined): void {
    this.idle = sink;
  }

  /** Answers a request replayed from before this connection existed. */
  respond(id: unknown, result: unknown): void {
    this.peer.respond(id, result);
  }

  async decideReplayed(req: RequestPermissionRequest): Promise<RequestPermissionResponse> {
    return this.decide(req);
  }

  /** `null` when the agent does not serve `session/list`, so callers can tell
   *  "no sessions" from "cannot ask". */
  async listRemoteSessions(cwd?: string): Promise<RemoteSessionInfo[] | null> {
    if (!this.canListSessions()) return null;
    const out: RemoteSessionInfo[] = [];
    const seenSession = new Set<string>();
    const seenCursor = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < MAX_SESSION_PAGES; page++) {
      const res = await this.peer.request<ListSessionsResponse>(M.listSessions, {
        ...(cwd ? { cwd } : {}),
        ...(cursor ? { cursor } : {}),
      });
      for (const s of res?.sessions || []) {
        if (!s?.sessionId || seenSession.has(s.sessionId)) continue;
        seenSession.add(s.sessionId);
        out.push(s);
      }
      const next = res?.nextCursor;
      if (!next || seenCursor.has(next)) break;
      seenCursor.add(next);
      cursor = next;
    }
    return out;
  }

  /** `cwd` must be the session's own: hermes adopts the loader's, so a read otherwise rewrites it for everyone. */
  async openRemoteSession(sessionId: string, idPrefix: string, cwd?: string): Promise<PanelMessage[]> {
    const method = agentMethods(this.version).reattach;
    if (!this.canReattach()) throw new Error(`agent does not support ${method}`);
    // The sink is shared per connection: replaying now would eat a live turn's stream.
    if (this.folder) throw new Error('a turn is streaming on this connection — replay once it finishes');
    const collector = new AcpTranscriptCollector(idPrefix);
    const previous = this.sessionId;
    const previousSink = this.sink;
    this.sessionId = sessionId;
    this.sink = collector;
    try {
      await this.peer.request(method, { sessionId, cwd: cwd || this.cwd, mcpServers: [] });
      return collector.finish();
    } finally {
      this.sessionId = previous;
      this.sink = previousSink;
    }
  }

  async newSession(): Promise<string> {
    const res = await this.peer.request<NewSessionResponse>(M.newSession, {
      cwd: this.cwd,
      mcpServers: [],
      clientInfo: CLIENT_INFO,
      _meta: CLIENT_META,
    });
    if (!res?.sessionId) throw new Error('session/new returned no sessionId');
    this.sessionId = res.sessionId;
    return res.sessionId;
  }

  async loadSession(sessionId: string, hooks: AcpPromptHooks): Promise<void> {
    const method = agentMethods(this.version).reattach;
    if (!this.canReattach()) {
      throw new Error(`agent does not support ${method}`);
    }
    this.sessionId = sessionId;
    this.folder = new AcpTurnFolder(hooks);
    this.sink = this.folder;
    this.hooks = hooks;
    try {
      await this.peer.request(method, {
        sessionId,
        cwd: this.cwd,
        mcpServers: [],
        clientInfo: CLIENT_INFO,
        _meta: CLIENT_META,
      });
      this.folder.flush();
    } finally {
      this.folder = undefined;
      this.sink = undefined;
      this.hooks = undefined;
    }
  }

  async prompt(
    text: string,
    attachments: Attachment[] | undefined,
    hooks: AcpPromptHooks,
    signal?: AbortSignal,
  ): Promise<StopReason> {
    const folder = new AcpTurnFolder(hooks);
    this.folder = folder;
    this.sink = folder;
    this.hooks = hooks;
    // hermes treats a prompt that races its cancel as a correction to the live
    // turn, so this must not resolve until the agent answers with `cancelled`.
    let grace: ReturnType<typeof setTimeout> | undefined;
    let sent = false;
    let giveUp: (err: Error) => void = () => {};
    const abandoned = new Promise<never>((_, reject) => { giveUp = reject; });
    const onAbort = (): void => {
      if (!sent) return;
      this.peer.send(M.cancel, { sessionId: this.sessionId });
      grace = setTimeout(() => {
        const err = new Error(`agent did not acknowledge session/cancel within ${this.cancelGraceMs}ms`);
        err.name = 'AbortError';
        giveUp(err);
        this.peer.close();
      }, this.cancelGraceMs);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      if (!this.sessionId) await this.newSession();
      if (signal?.aborted) {
        const err = new Error('stopped before the prompt was sent');
        err.name = 'AbortError';
        throw err;
      }
      sent = true;
      const res = await Promise.race([
        this.peer.request<PromptResponse>(M.prompt, {
          sessionId: this.sessionId,
          prompt: toPromptBlocks(text, attachments, this.init),
        }),
        abandoned,
      ]);
      folder.flush();
      const reason = res?.stopReason || 'end_turn';
      hooks.onStopReason?.(reason);
      return reason;
    } finally {
      clearTimeout(grace);
      signal?.removeEventListener('abort', onAbort);
      this.folder = undefined;
      this.sink = undefined;
      this.hooks = undefined;
    }
  }

  close(): void {
    this.local?.dispose();
    this.peer.close();
  }

  private async decide(req: RequestPermissionRequest, requestId?: unknown): Promise<RequestPermissionResponse> {
    const label = req?.toolCall?.title || req?.toolCall?.toolCallId || 'a tool call';
    if (isEditorDelegation(req)) {
      if (!this.askPermission) {
        this.notice(`Declined "${label}" — this surface cannot ask you.`);
        return { outcome: { outcome: 'cancelled' } };
      }
      const chosen = await this.askPermission(req, requestId);
      this.notice(chosen ? `You allowed: ${label}` : `You declined: ${label}`);
      if (!chosen) return { outcome: { outcome: 'cancelled' } };
      return { outcome: { outcome: 'selected', optionId: chosen } };
    }
    if (this.policy === 'deny') {
      this.notice(`Denied permission for ${label} (permission policy is "deny").`);
      return { outcome: { outcome: 'cancelled' } };
    }
    if (this.policy === 'ask') {
      if (!this.askPermission) {
        this.notice(`Denied permission for ${label} — no permission prompt is available on this surface.`);
        return { outcome: { outcome: 'cancelled' } };
      }
      const chosen = await this.askPermission(req, requestId);
      if (!chosen) return { outcome: { outcome: 'cancelled' } };
      return { outcome: { outcome: 'selected', optionId: chosen } };
    }
    const option = pickAllowOnce(req?.options || []);
    if (!option) {
      this.notice(`Agent asked permission for ${label} but offered no option to allow it.`);
      return { outcome: { outcome: 'cancelled' } };
    }
    this.log?.warn(`ACP auto-approved "${label}" via option ${option.optionId}`);
    this.notice(`Auto-approved ${label}.`);
    return { outcome: { outcome: 'selected', optionId: option.optionId } };
  }

  private async elicit(req: ElicitationRequest, requestId?: unknown): Promise<ElicitationResponse> {
    if (!this.askElicitation) {
      this.notice(`Declined a question — this surface cannot ask you: ${req?.message || ''}`.trim());
      return { action: 'cancel' };
    }
    return this.askElicitation(req, requestId);
  }

  private notice(text: string): void {
    if (!this.hooks) { this.idleNotice?.(text); return; }
    this.hooks.onNotice?.(text);
    this.hooks.onTrail?.('acp.permission', 'tool_trail', [{
      id: `perm:${text.slice(0, 40)}`,
      name: 'permission',
      args: text,
      status: 'done',
    } satisfies TrailEntry], 'Permissions');
  }
}

function describeLocal(caps: ReturnType<typeof clientCapabilitiesFor>): string {
  const served = [
    caps.fs?.readTextFile ? 'read' : '',
    caps.fs?.writeTextFile ? 'write' : '',
    caps.terminal ? 'terminal' : '',
  ].filter(Boolean);
  return served.length ? served.join('+') : 'none';
}

function pickAllowOnce(options: PermissionOption[]): PermissionOption | undefined {
  return options.find((o) => o.kind === 'allow_once')
    ?? options.find((o) => typeof o.kind === 'string' && o.kind.startsWith('allow'))
    ?? undefined;
}

export function toPromptBlocks(
  text: string,
  attachments: Attachment[] | undefined,
  init?: InitializeResponse,
): ContentBlock[] {
  const blocks: ContentBlock[] = [];
  if (text) blocks.push({ type: 'text', text });
  const acceptsImages = init?.agentCapabilities?.promptCapabilities?.image === true;
  for (const a of attachments || []) {
    if (a.mime?.startsWith('image/') && acceptsImages) {
      blocks.push({ type: 'image', mimeType: a.mime, data: a.b64 });
      continue;
    }
    blocks.push({
      type: 'text',
      text: `[attachment: ${a.name} (${a.mime}, ${a.bytes} bytes) — not forwarded inline]`,
    });
  }
  if (!blocks.length) blocks.push({ type: 'text', text: '' });
  return blocks;
}

export type { ToolCallView };
