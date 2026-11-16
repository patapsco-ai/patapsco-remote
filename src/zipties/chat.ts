import { AcpClient, type ContextUsage, type PermissionPolicy } from '../core/acp/client.js';
import type { LocalAccess } from '../core/acp/localAccess.js';
import { withUploads } from './roomEditor.js';
import type { AgentCapabilities, AvailableCommand, ElicitationRequest, ElicitationResponse, RequestPermissionRequest, RequestPermissionResponse } from '../core/acp/protocol.js';
import { isTurnContent, type AcpTurnFolder } from '../core/acp/sessionStream.js';
import { mergeTrailEntry } from '../core/chat/trail.js';
import type { Attachment, PanelMessage } from '../core/chat/types.js';
import { policyLine, type PolicyNote } from '../core/zipties/policy.js';
import { appendHostNote, foldReplay, folderInto, isPermissionRequest, promptMeta, promptText, type ReplayRow } from '../core/zipties/replay.js';
import { debug, info, warn } from '../log.js';
import { ZipTiesError, type ZipTiesClient, type ZtClientRosterEntry, type ZtEditorLease } from './api.js';
import { connectZtWs, isFinalSessionClose, WsClosedError, type ZtTransport } from './wsTransport.js';

export interface ZtChatEnv {
  api: ZipTiesClient;
  cwd: string;
  permissionPolicy: PermissionPolicy;
  localAccess?: LocalAccess;
  windowId?: string;
  askPermission?: (req: RequestPermissionRequest, requestId?: unknown) => Promise<string | null>;
  /** `gone` fires when the question no longer needs this window (another window answered it, or it was withdrawn). */
  askElicitation?: (req: ElicitationRequest, requestId?: unknown, gone?: AbortSignal) => Promise<ElicitationResponse>;
}

export interface ZtChatEvents {
  onState(chat: ZtChat): void;
  onPatch(chat: ZtChat, message: PanelMessage): void;
  onCommands?(chat: ZtChat, commands: AvailableCommand[]): void;
}

interface Hello {
  sessionId: string;
  clientId?: number;
  resumed?: boolean;
  protocolVersion?: number;
  agentCapabilities?: AgentCapabilities;
  restarted?: boolean;
  loaded?: boolean;
}

export interface EditorBanner extends ZtEditorLease {
  state: 'granted';
}

const HELLO_TIMEOUT_MS = 30_000;
const REPLAY_TIMEOUT_MS = 120_000;
const RETRY_MAX_ATTEMPTS = 12;
// The retry budget only refills after a connection has held this long, so two clients evicting each other stop.
const STABLE_MS = 30_000;
// No code: a dropped network, or a proxy (the platform's) that closes without relaying the gateway's frame.
const CODELESS = new Set([1001, 1005, 1006, 1011]);

class AnsweredElsewhere extends Error {
  constructor() {
    super('answered in another window');
  }
}

const driverLog = {
  debug,
  info,
  warn,
  error: (m: string, e?: unknown) => warn(e === undefined ? m : `${m}: ${e instanceof Error ? e.message : String(e)}`),
};

function cryptoId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function questionKeys(toolCallId?: string, requestId?: unknown): string[] {
  const keys: string[] = [];
  if (toolCallId) keys.push(`tc:${toolCallId}`);
  if (requestId !== undefined && requestId !== null) keys.push(`rid:${String(requestId)}`);
  return keys;
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} did not arrive within ${ms / 1000}s`)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

/**
 * One zip-ties session over its own socket. The gateway owns the transcript:
 * a reattach replays it, and turns other parties start (delivered messages)
 * stream in between ours.
 */
export class ZtChat {
  sessionId?: string;
  messages: PanelMessage[] = [];
  readOnly = false;
  reconnecting = false;
  lease: EditorBanner | null = null;
  clients: ZtClientRosterEntry[] = [];
  /** This window's entry in `clients`. */
  clientId?: number;
  /** What the agent declares now: re-read on every attach, after a restart, and on demand. */
  capabilities?: AgentCapabilities;
  agentInfo?: { name?: string; title?: string; version?: string };
  commands: AvailableCommand[] = [];
  usage: ContextUsage | null = null;
  status: { kind: string; detail?: string } = { kind: 'ready' };
  private client?: AcpClient;
  private transport?: ZtTransport;
  private ownTurn?: { abort: AbortController; message: PanelMessage };
  private idleMessage?: PanelMessage;
  private idleFolder?: AcpTurnFolder;
  private busy = false;
  private opening?: Promise<void>;
  private attempt = 0;
  private openedAt = 0;
  private lastClose?: { code: number; reason: string };
  private readonly asking = new Map<string, () => void>();
  private closedByUs = false;
  private n = 0;

  constructor(
    private readonly env: ZtChatEnv,
    private events: ZtChatEvents,
    readonly deploymentId: string | undefined,
    sessionId?: string,
  ) {
    this.sessionId = sessionId;
  }

  get open(): boolean {
    return !!this.client && !this.transport?.closeInfo();
  }

  get streaming(): boolean {
    return !!this.ownTurn || this.busy;
  }

  get stopping(): boolean {
    return !!this.ownTurn?.abort.signal.aborted;
  }

  /** Another owner takes this chat over (a controller adopting one that kept running in the background). */
  rebind(events: ZtChatEvents): void {
    this.events = events;
  }

  private emitState(): void { this.events.onState(this); }
  private patch(m: PanelMessage): void { this.events.onPatch(this, m); }

  private note(text: string): void {
    const target = this.ownTurn?.message ?? this.idleMessage;
    if (target) {
      appendHostNote(target, text);
      this.patch(target);
      return;
    }
    const m: PanelMessage = { id: this.nextId(), role: 'assistant', content: `_${text}_`, hostNotes: [{ at: 0, length: text.length + 2 }] };
    this.messages.push(m);
    this.emitState();
  }

  private nextId(): string {
    return `${(this.sessionId ?? 'new').slice(0, 8)}-${this.n++}-${cryptoId()}`;
  }

  /**
   * Show a chat without starting anything: its transcript over REST. A live chat attaches at once (its harness is
   * already running); a closed one attaches, and so resumes, on the first send.
   */
  async preview(): Promise<void> {
    if (!this.sessionId || this.open) return;
    const [s, rows] = await Promise.all([this.env.api.session(this.sessionId), this.env.api.transcript(this.sessionId)]);
    if (this.open) return;
    const folded = foldReplay(rows.map((r) => ({ seq: r.seq, direction: r.direction, ts: r.ts, message: r.payload })), this.sessionId.slice(0, 8));
    this.messages = folded.messages;
    if (folded.commands) {
      this.commands = folded.commands;
      this.events.onCommands?.(this, folded.commands);
    }
    this.status = s.state === 'live' ? { kind: 'pending', detail: 'attaching' } : { kind: 'ready', detail: 'resumes when you send' };
    this.emitState();
    if (s.state === 'live') await this.ensureOpen();
  }

  ensureOpen(): Promise<void> {
    if (this.open) return Promise.resolve();
    if (this.opening) return this.opening;
    this.opening = this.connect().finally(() => { this.opening = undefined; });
    return this.opening;
  }

  private async connect(): Promise<void> {
    const api = this.env.api;
    if (!this.sessionId && !this.deploymentId) throw new Error('no agent to open a chat with');
    const sock = await api.socket(this.sessionId
      ? `/sessions/${encodeURIComponent(this.sessionId)}/acp`
      : `/deployments/${encodeURIComponent(this.deploymentId ?? '')}/acp`);
    this.closedByUs = false;
    const transport = await connectZtWs(sock.url, { headers: sock.headers, tls: sock.tls });

    let greet: (h: Hello) => void = () => {};
    let refuse: (e: Error) => void = () => {};
    const dropped = new Promise<never>((_, rej) => { refuse = rej; });
    const hello = Promise.race([new Promise<Hello>((res) => { greet = res; }), dropped]);
    let replayDone: () => void = () => {};
    const replayed = Promise.race([new Promise<void>((res) => { replayDone = res; }), dropped]);
    const rows: ReplayRow[] = [];
    hello.catch(() => {});
    replayed.catch(() => {});

    const client = new AcpClient({
      transport,
      log: driverLog,
      cwd: this.env.cwd,
      permissionPolicy: this.env.permissionPolicy,
      localAccess: withUploads(this.env.localAccess, this.env.api),
      windowId: this.env.windowId,
      onPermissionRequest: this.env.askPermission ? (req, rid) => this.askOnce(req, rid) : undefined,
      onElicitation: this.env.askElicitation
        ? (req, rid) => this.askElicitationOnce(req, rid)
        : undefined,
      onNotice: (text) => this.note(text),
      onUsage: (u) => { this.usage = u; this.emitState(); },
      onAvailableCommands: (_sid, commands) => {
        this.commands = commands;
        this.events.onCommands?.(this, commands);
      },
      onOrphanResponse: (msg) => this.onOrphanReply(msg),
      notifications: {
        '_zipties/session': (p) => greet(p as Hello),
        '_zipties/replay': (p) => { rows.push(p as ReplayRow); },
        '_zipties/replay_done': () => replayDone(),
        '_zipties/injected': (p) => {
          const q = p as { message?: Record<string, unknown>; origin?: string } | undefined;
          this.onInjected(q?.message, q?.origin === 'client');
        },
        '_zipties/auto_approved': (p) => this.note(`Auto-approved by the agent's settings: ${(p as { title?: string })?.title ?? 'a tool call'}`),
        '_zipties/resolved': (p) => this.onResolved(p as { toolCallId?: string; requestId?: unknown; by?: string }),
        '_zipties/policy': (p) => this.note(policyLine(p as PolicyNote)),
        '_zipties/editor': (p) => this.onEditor(p as { state?: string } & ZtEditorLease),
        '_zipties/restarted': (p) => this.onRestarted(p as { loaded?: boolean; reason?: string }),
        '_zipties/clients': (p) => this.onClients(p as { event?: string; clients?: ZtClientRosterEntry[] }),
        '_zipties/credential': () => { void this.renew(transport); },
      },
    });
    transport.onClose((err) => {
      refuse(err ?? new Error('closed'));
      this.onClosed(transport, err);
    });

    let h: Hello;
    try {
      h = await withTimeout(hello, HELLO_TIMEOUT_MS, 'the gateway greeting');
    } catch (err) {
      transport.close();
      throw err;
    }
    this.sessionId = h.sessionId;
    this.clientId = h.clientId;
    this.transport = transport;
    this.client = client;
    if (h.resumed) {
      client.adoptSession(h.sessionId, { protocolVersion: h.protocolVersion, agentCapabilities: h.agentCapabilities });
      await withTimeout(replayed, REPLAY_TIMEOUT_MS, 'the transcript replay');
      this.applyReplay(rows, h);
      // zip-ties 45 §4: tell the gateway what THIS client is — its fs / terminal capabilities and its folder, which
      // becomes the local root the agent's editor paths map to. The gateway answers both itself (the harness keeps
      // its cwd and its memory); an older gateway forwarded them, so a failure here is logged, not fatal.
      try {
        await client.initialize();
        if (client.canReattach()) await client.loadSession(h.sessionId, { onNotice: (text) => this.note(text) });
      } catch (err) {
        debug(`zip-ties session ${h.sessionId}: re-initialize on attach failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      this.learn(client);
    } else {
      await client.initialize();
      this.learn(client);
      const opened = await client.newSession();
      if (opened !== h.sessionId) debug(`zip-ties session ${h.sessionId} answered session/new with ${opened}`);
    }
    client.setIdleSink({ apply: (u) => { if (this.idleFolder || isTurnContent(u)) this.idleTurn().apply(u); } });
    this.openedAt = Date.now();
    this.reconnecting = false;
    this.readOnly = false;
    this.status = { kind: 'ready' };
    info(`zip-ties chat ${h.sessionId} ${h.resumed ? 'reattached' : 'opened'} on ${api.host}`);
    this.emitState();
  }

  private learn(client: AcpClient): void {
    this.capabilities = client.agentCapabilities;
    const init = client.capabilities;
    this.agentInfo = init?.agentInfo ?? init?.info;
  }

  /** Ask the agent what it accepts now; other ACP clients keep their first `initialize` for the whole session. */
  async recheck(): Promise<void> {
    const client = this.client;
    if (!client) return;
    try {
      await client.initialize();
      this.learn(client);
    } catch (err) {
      debug(`zip-ties chat ${this.sessionId}: recheck failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    this.emitState();
  }

  private applyReplay(rows: ReplayRow[], h: Hello): void {
    const folded = foldReplay(rows, this.sessionId?.slice(0, 8) ?? 'r');
    const sending = this.ownTurn ? this.messages.slice(this.messages.indexOf(this.ownTurn.message) - 1) : [];
    this.messages = folded.messages;
    if (folded.commands) {
      this.commands = folded.commands;
      this.events.onCommands?.(this, folded.commands);
    }
    this.busy = folded.inflight;
    const last = this.messages[this.messages.length - 1];
    if (folded.inflight && last?.role === 'assistant') {
      this.idleMessage = last;
      this.idleFolder = folderInto(last, () => this.patch(last));
    }
    if (h.restarted && this.messages.some((m) => m.role === 'user')) {
      const content = h.loaded
        ? '_The agent was restarted for this chat and reloaded its memory of it._'
        : '_The agent was restarted for this chat and could not reload its memory: it only knows what you say from here._';
      this.messages.push({ id: this.nextId(), role: 'assistant', content, hostNotes: [{ at: 0, length: content.length }] });
    }
    this.messages.push(...sending);
    for (const req of folded.unanswered) {
      if (!isPermissionRequest(req) || !this.client) continue;
      const client = this.client;
      void client.decideReplayed(req.params).then(
        (res: RequestPermissionResponse) => client.respond(req.id, res),
        (err) => { if (!(err instanceof AnsweredElsewhere)) warn(`could not answer a replayed permission request: ${String(err)}`); },
      );
    }
  }

  private idleTurn(): AcpTurnFolder {
    if (this.idleFolder && this.idleMessage) return this.idleFolder;
    const last = this.messages[this.messages.length - 1];
    const msg: PanelMessage = last?.role === 'assistant' && last._streaming
      ? last
      : { id: this.nextId(), role: 'assistant', content: '', _streaming: true };
    if (msg !== last) this.messages.push(msg);
    this.idleMessage = msg;
    this.idleFolder = folderInto(msg, () => this.patch(msg));
    this.busy = true;
    this.emitState();
    return this.idleFolder;
  }

  private endIdleTurn(stopReason?: string): void {
    this.idleFolder?.flush();
    if (this.idleMessage) {
      this.idleMessage._streaming = false;
      this.idleMessage.agentContentLength = this.idleMessage.content.length;
      if (stopReason && stopReason !== 'end_turn') {
        this.idleMessage.content += `\n\n_The agent stopped: ${stopReason}._`;
      }
      this.patch(this.idleMessage);
    }
    this.idleFolder = undefined;
    this.idleMessage = undefined;
    this.busy = false;
    this.emitState();
  }

  private onInjected(message: Record<string, unknown> | undefined, fromClient = false): void {
    if (!message || message.method !== 'session/prompt') return;
    const params = message.params as { prompt?: unknown } | undefined;
    this.endIdleTurn();
    const { queued, ...meta } = promptMeta(params);
    this.messages.push({ id: this.nextId(), role: 'user', content: promptText(params?.prompt), ...meta, ...(fromClient || queued ? {} : { injected: true }) });
    this.idleTurn();
  }

  /** A question every window was asked: the first answer counts, so a prompt still open here is dropped unanswered. */
  private askOnce(req: RequestPermissionRequest, requestId?: unknown): Promise<string | null> {
    const ask = this.env.askPermission!;
    const keys = questionKeys(req.toolCall?.toolCallId, requestId);
    if (!keys.length) return ask(req, requestId);
    return new Promise<string | null>((resolve, reject) => {
      const drop = (): void => reject(new AnsweredElsewhere());
      for (const k of keys) this.asking.set(k, drop);
      ask(req, requestId).then(resolve, (e: unknown) => {
        if (e instanceof AnsweredElsewhere) resolve(null);
        else reject(e);
      }).finally(() => { for (const k of keys) this.asking.delete(k); });
    });
  }

  private askElicitationOnce(req: ElicitationRequest, requestId?: unknown): Promise<ElicitationResponse> {
    const ask = this.env.askElicitation!;
    const keys = questionKeys(undefined, requestId);
    const gone = new AbortController();
    if (!keys.length) return ask(req, requestId, gone.signal);
    return new Promise<ElicitationResponse>((resolve, reject) => {
      const drop = (): void => { gone.abort(); reject(new AnsweredElsewhere()); };
      for (const k of keys) this.asking.set(k, drop);
      ask(req, requestId, gone.signal).then(resolve, (e: unknown) => {
        if (e instanceof AnsweredElsewhere) resolve({ action: 'cancel' });
        else reject(e);
      }).finally(() => { for (const k of keys) this.asking.delete(k); });
    });
  }

  private onResolved(p: { toolCallId?: string; requestId?: unknown; by?: string } | undefined): void {
    for (const k of questionKeys(p?.toolCallId, p?.requestId)) this.asking.get(k)?.();
    if (p?.toolCallId || p?.requestId !== undefined) this.note(`A question was answered in ${p?.by ?? 'another window'}.`);
  }

  /** Another window attached, left, or changed what it is (zip-ties 45 §4): the roster follows live. */
  private onClients(p: { event?: string; clients?: ZtClientRosterEntry[] } | undefined): void {
    if (!Array.isArray(p?.clients)) return;
    this.clients = p.clients;
    this.emitState();
  }

  /** The gateway asks a minute before the socket's credential expires (zip-ties 34 §4): renew it in place. */
  private async renew(transport: ZtTransport): Promise<void> {
    try {
      const { ticket } = await this.env.api.wsTicket();
      if (!transport.closeInfo()) transport.send(JSON.stringify({ jsonrpc: '2.0', method: '_zipties/refresh', params: { ticket } }));
    } catch (err) {
      debug(`zip-ties chat ${this.sessionId}: no ticket to renew with; it reattaches at the expiry: ${String(err)}`);
    }
  }

  private onOrphanReply(msg: Record<string, unknown>): void {
    const result = msg.result as { stopReason?: string } | undefined;
    const error = msg.error as { message?: string } | undefined;
    if (this.ownTurn) return;
    this.endIdleTurn(error ? `error: ${error.message ?? 'unknown'}` : result?.stopReason);
  }

  private onEditor(ev: { state?: string } & ZtEditorLease): void {
    if (ev.state === 'granted') {
      this.lease = { ...ev, state: 'granted' };
      this.note(`${ev.role || 'A sub-agent'} (${ev.worker_session_id ?? '?'}) now controls your editor tools: ${(ev.verbs || []).join(', ')}${ev.reason ? ` — ${ev.reason}` : ''}`);
    } else {
      this.lease = null;
      const e = ev as { reason?: string; summary?: string; role?: string };
      this.note(`Editor control released by ${e.role || 'the sub-agent'}${e.reason ? `: ${e.reason}` : ''}${e.summary ? ` — ${e.summary}` : ''}`);
    }
    this.emitState();
  }

  private onRestarted(ev: { loaded?: boolean; reason?: string }): void {
    this.endIdleTurn();
    void this.recheck();
    this.note(ev.loaded
      ? `The agent was restarted with new settings (${ev.reason || 'configuration changed'}) and reloaded its memory of this chat.`
      : `The agent was restarted with new settings (${ev.reason || 'configuration changed'}) and could not reload its memory: it only knows what you say from here.`);
  }

  private onClosed(transport: ZtTransport, err?: Error): void {
    if (this.transport !== transport) return;
    this.transport = undefined;
    this.client = undefined;
    this.idleFolder = undefined;
    const closeInfo = transport.closeInfo() ?? (err instanceof WsClosedError ? { code: err.code, reason: err.reason } : { code: 1006, reason: err?.message ?? '' });
    if (this.closedByUs) return;
    for (const settle of this.asking.values()) settle();
    if (Date.now() - this.openedAt >= STABLE_MS) this.attempt = 0;
    this.lastClose = closeInfo;
    const { code, reason } = closeInfo;
    debug(`zip-ties chat ${this.sessionId} socket closed: ${code} ${reason}`);
    if (reason === 'replaced') {
      this.finish('This window reconnected to the chat elsewhere; this view is now read-only.');
      return;
    }
    if (reason === 'superseded') {
      this.finish('This chat was opened somewhere else; this view is now read-only.');
      return;
    }
    if (isFinalSessionClose(code, reason)) {
      this.finish(code >= 4000 && reason ? reason : 'The session ended.');
      return;
    }
    void this.reattach();
  }

  private finish(why: string): void {
    this.readOnly = true;
    this.reconnecting = false;
    this.status = { kind: 'unreachable', detail: why };
    this.ownTurn?.abort.abort();
    this.endIdleTurn();
    this.note(why);
    this.emitState();
  }

  private async reattach(): Promise<void> {
    if (!this.sessionId) return;
    this.reconnecting = true;
    this.status = { kind: 'pending', detail: 'reconnecting' };
    this.emitState();
    while (this.attempt < RETRY_MAX_ATTEMPTS && !this.closedByUs) {
      const wait = Math.min(1000 * 2 ** Math.min(this.attempt, 4), 15_000);
      this.attempt++;
      await new Promise((r) => setTimeout(r, wait));
      if (this.closedByUs) return;
      const gone = CODELESS.has(this.lastClose?.code ?? 1006) ? await this.endedOnServer() : undefined;
      if (gone) { this.finish(gone); return; }
      try {
        await this.ensureOpen();
        return;
      } catch (err) {
        if (err instanceof WsClosedError && err.code >= 4000 && err.code !== 4503) {
          this.finish(err.reason || 'The session cannot be reached again.');
          return;
        }
        debug(`zip-ties chat ${this.sessionId} reattach ${this.attempt} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    this.finish('Lost the connection to this chat and could not get it back.');
  }

  private async endedOnServer(): Promise<string | undefined> {
    if (!this.sessionId) return undefined;
    try {
      const s = await this.env.api.session(this.sessionId);
      if (s.state === 'closed' || s.state === 'failed') return `The session ended${s.closed_reason ? `: ${s.closed_reason}` : ''}.`;
      if (s.meta?.trashed_at) return 'This chat was moved to the trash.';
    } catch (err) {
      if (err instanceof ZipTiesError && [401, 403, 404].includes(err.status)) return err.message;
    }
    return undefined;
  }

  async send(text: string, attachments: Attachment[]): Promise<void> {
    if (this.readOnly) throw new Error('this chat is read-only');
    if (this.streaming) throw new Error('a turn is already in progress');
    const userMsg: PanelMessage = { id: this.nextId(), role: 'user', content: text, attachments: attachments.length ? attachments : undefined };
    const asst: PanelMessage = { id: this.nextId(), role: 'assistant', content: '', _streaming: true };
    this.messages.push(userMsg, asst);
    const turn = { abort: new AbortController(), message: asst };
    this.ownTurn = turn;
    this.emitState();
    try {
      await this.ensureOpen();
      const client = this.client!;
      const stop = await client.prompt(text, attachments, {
        onContentDelta: (t) => { asst.content += t; this.patch(asst); },
        onThoughts: (thoughts) => { asst.thoughts = thoughts; this.patch(asst); },
        onToolCalls: (calls) => { asst.tool_calls = calls; this.patch(asst); },
        onTrail: (field, kind, entries, label) => {
          const trails = asst.trails ??= {};
          const group = trails[field] ??= { kind, label, entries: [] };
          for (const e of entries) {
            const i = group.entries.findIndex((x) => x.id === e.id);
            if (i >= 0) group.entries[i] = mergeTrailEntry(group.entries[i], e); else group.entries.push(e);
          }
          this.patch(asst);
        },
        onNotice: (t) => this.note(t),
      }, turn.abort.signal);
      if (stop !== 'end_turn' && !turn.abort.signal.aborted) this.note(`The agent stopped: ${stop}.`);
    } catch (err) {
      if ((err as Error).name === 'AbortError') this.note('(stopped)');
      else {
        asst.error = true;
        this.note(`Error: ${err instanceof Error ? err.message : String(err)}`);
      }
    } finally {
      asst._streaming = false;
      asst.agentContentLength = asst.content.length;
      if (this.ownTurn === turn) this.ownTurn = undefined;
      this.patch(asst);
      this.emitState();
    }
  }

  stop(): void {
    if (this.ownTurn) { this.ownTurn.abort.abort(); this.emitState(); return; }
    if (this.busy && this.client) {
      // Not our prompt to cancel by id; the gateway routes the cancel to the live turn.
      this.client.useSession(this.sessionId);
      this.transport?.send(JSON.stringify({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: this.sessionId } }));
    }
    // A turn still running elsewhere reopens one with its next update.
    this.endIdleTurn('cancelled');
  }

  close(): void {
    this.closedByUs = true;
    for (const settle of this.asking.values()) settle();
    this.ownTurn?.abort.abort();
    try { this.client?.close(); } catch { /* already gone */ }
    this.client = undefined;
    this.transport = undefined;
  }
}
