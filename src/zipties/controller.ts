import type { ContextUsage } from '../core/acp/client.js';
import type { AgentCapabilities, AvailableCommand } from '../core/acp/protocol.js';
import type { Attachment, PanelMessage } from '../core/chat/types.js';
import { debug, info, warn } from '../log.js';
import { isListedChat, sessionTitle, windowLabel, type ZipTiesClient, type ZtClientRosterEntry, type ZtDeployment, type ZtSession } from './api.js';
import { ZtChat, type EditorBanner, type ZtChatEnv, type ZtChatEvents } from './chat.js';
import { feedFor } from './feed.js';

export interface SessionIndexEntry {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  /** The agent has this conversation further along than this window has seen. */
  stale?: boolean;
  /** Where it is open now. */
  windows?: string[];
}

export interface ZtControllerEvents {
  onState(): void;
  onPatch(sessionId: string | undefined, message: PanelMessage): void;
  onCommands(commands: AvailableCommand[]): void;
}

export interface ZtControllerSnapshot {
  sessions: SessionIndexEntry[];
  sessionId: string | null;
  messages: PanelMessage[];
  streaming: boolean;
  stopping: boolean;
  streamingSessionId: string | null;
  status: { kind: string; detail?: string };
  commands: AvailableCommand[];
  readOnly: boolean;
  reconnecting: boolean;
  banner: EditorBanner | null;
  clients: ZtClientRosterEntry[];
  clientId: number | null;
  capabilities: AgentCapabilities | null;
  me: string | null;
  /** zip-ties' `work_groups` switch: runs of tool calls fold into one row, as in its own chat. */
  groupWork: boolean;
  /** The terminal feature is on and this person owns the agent: what zip-ties requires before it opens one. */
  terminal: boolean;
  agentInfo: { name?: string; title?: string; version?: string } | null;
  usage: ContextUsage | null;
}

function usageOf(s: ZtSession | undefined): ContextUsage | null {
  const c = s?.meta?.context;
  return c && typeof c.size === 'number' && c.size > 0 ? { used: Number(c.used) || 0, size: c.size, cost: c.cost } : null;
}

function toIndexEntry(s: ZtSession): SessionIndexEntry {
  const created = Date.parse(s.created_at ?? '') || 0;
  const updated = Date.parse(s.meta?.last_output_at ?? s.opened_at ?? s.created_at ?? '') || created;
  return {
    id: s.id,
    title: sessionTitle(s) + (s.state !== 'live' ? ` (${s.state})` : ''),
    createdAt: created,
    updatedAt: updated,
    messageCount: 0,
    stale: !!s.meta?.unread,
    windows: (s.meta?.clients ?? []).map(windowLabel),
  };
}

/**
 * One agent's chats on a zip-ties gateway: the sessions list (live from the
 * feed), the chat being shown, and any other chat still finishing a turn.
 */
/** Chats whose turn was running when their controller went away (another agent was picked): open until the turn ends. */
const background = new Map<string, ZtChat>();

export class ZtChatController {
  sessions: ZtSession[] = [];
  private me: string | null = null;
  private groupWork = true;
  private terminal = false;
  private active?: ZtChat;
  private readonly chats = new Map<string, ZtChat>();
  private stopFeed?: () => void;
  private reconnectAfterTurn = false;
  private readonly chatEvents: ZtChatEvents;

  constructor(
    readonly api: ZipTiesClient,
    readonly agent: ZtDeployment,
    private readonly env: () => Omit<ZtChatEnv, 'api'>,
    private readonly events: ZtControllerEvents,
  ) {
    this.chatEvents = {
      onState: (chat) => {
        if (chat === this.active && this.reconnectAfterTurn && !chat.streaming) { void this.reconnect(); return; }
        if (chat === this.active) this.events.onState();
        else if (!chat.streaming && chat.sessionId) this.release(chat);
      },
      onPatch: (chat, m) => { if (chat === this.active) this.events.onPatch(chat.sessionId, m); },
      onCommands: (chat, commands) => { if (chat === this.active) this.events.onCommands(commands); },
    };
    this.stopFeed = feedFor(api).subscribe('sessions', (items) => {
      this.sessions = (items as ZtSession[]).filter((s) => isListedChat(s) && s.target?.deployment_id === agent.id);
      this.followLive();
      this.events.onState();
    });
    void this.refreshSessions();
    void api.whoami().then((w) => {
      this.me = w.id;
      const features = (w as { features?: Record<string, boolean> }).features;
      this.groupWork = features?.work_groups !== false;
      this.terminal = features?.terminal === true && (!agent.owner?.id || agent.owner.id === w.id);
      this.events.onState();
    }, (err: unknown) => debug(`whoami for ${agent.name}: ${err instanceof Error ? err.message : String(err)}`));
  }

  get key(): string {
    return `${this.api.host}/zt/${this.agent.id}`;
  }

  async refreshSessions(): Promise<void> {
    try {
      this.sessions = (await this.api.sessions()).filter((s) => isListedChat(s) && s.target?.deployment_id === this.agent.id);
      this.followLive();
      this.events.onState();
    } catch (err) {
      warn(`listing zip-ties chats for ${this.agent.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** The chat on screen joins its session the moment it is live: another window sending to it brought it up. */
  private followLive(): void {
    const a = this.active;
    if (!a?.sessionId || a.open || a.readOnly) return;
    if (this.sessions.find((s) => s.id === a.sessionId)?.state !== 'live') return;
    a.ensureOpen().catch((err: unknown) => debug(`joining live chat ${a.sessionId}: ${err instanceof Error ? err.message : String(err)}`));
  }

  private newChat(sessionId?: string): ZtChat {
    return new ZtChat({ api: this.api, ...this.env() }, this.chatEvents, this.agent.id, sessionId);
  }

  private release(chat: ZtChat): void {
    if (chat === this.active) return;
    chat.close();
    if (chat.sessionId && this.chats.get(chat.sessionId) === chat) this.chats.delete(chat.sessionId);
  }

  private show(chat: ZtChat): void {
    const previous = this.active;
    this.active = chat;
    if (chat.sessionId) this.chats.set(chat.sessionId, chat);
    if (previous && previous !== chat && !previous.streaming) this.release(previous);
    this.events.onState();
    this.events.onCommands(chat.commands);
  }

  /** A chat with nothing said yet; the session opens on the first send. */
  startNew(): void {
    this.show(this.newChat());
  }

  async openSession(sessionId: string): Promise<void> {
    const existing = this.chats.get(sessionId);
    if (existing) { this.show(existing); return; }
    const kept = background.get(`${this.api.host}/${sessionId}`);
    if (kept) {
      background.delete(`${this.api.host}/${sessionId}`);
      kept.rebind(this.chatEvents);
      this.show(kept);
      return;
    }
    const chat = this.newChat(sessionId);
    this.show(chat);
    try {
      await chat.preview();
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      chat.readOnly = true;
      chat.status = { kind: 'unreachable', detail: m };
      chat.messages.push({ id: `${sessionId.slice(0, 8)}-open-error`, role: 'assistant', content: `_Could not open this chat: ${m}_`, error: true });
      this.events.onState();
    }
  }

  /** The viewer's standing conversation with this agent (22 §1). */
  async openThread(): Promise<void> {
    const thread = await this.api.thread(this.agent.id);
    await this.openSession(thread.head_session_id);
  }

  async send(text: string, attachments: Attachment[]): Promise<void> {
    const chat = this.active ?? this.newChat();
    if (!this.active) this.show(chat);
    const before = chat.sessionId;
    await chat.send(text, attachments);
    if (chat.sessionId && chat.sessionId !== before) {
      this.chats.set(chat.sessionId, chat);
      info(`zip-ties chat ${chat.sessionId} started with ${this.agent.name}`);
      void this.refreshSessions();
    }
  }

  /** Reopen the chat in view so the gateway hears this window's capabilities again; a running turn finishes first. */
  async reconnect(): Promise<void> {
    const a = this.active;
    if (a?.streaming) { this.reconnectAfterTurn = true; return; }
    this.reconnectAfterTurn = false;
    for (const c of [...this.chats.values()]) if (c !== a && !c.streaming) this.release(c);
    if (!a) return;
    const sid = a.sessionId;
    a.close();
    if (sid) this.chats.delete(sid);
    this.active = undefined;
    if (sid) await this.openSession(sid);
    else this.startNew();
  }

  stop(): void {
    this.active?.stop();
    this.events.onState();
  }

  async revokeEditor(): Promise<void> {
    const sid = this.active?.sessionId;
    if (!sid) return;
    await this.api.revokeEditor(sid);
  }

  async trash(sessionId: string): Promise<void> {
    const chat = this.chats.get(sessionId);
    if (chat) { chat.close(); this.chats.delete(sessionId); }
    if (this.active?.sessionId === sessionId) this.active = undefined;
    await this.api.trashSession(sessionId);
    this.sessions = this.sessions.filter((s) => s.id !== sessionId);
    this.events.onState();
  }

  async rename(sessionId: string, title: string): Promise<void> {
    await this.api.renameSession(sessionId, title);
    void this.refreshSessions();
  }

  snapshot(): ZtControllerSnapshot {
    const a = this.active;
    const streamingElsewhere = [...this.chats.values()].find((c) => c !== a && c.streaming);
    return {
      sessions: this.sessions.map(toIndexEntry),
      sessionId: a?.sessionId ?? null,
      messages: a?.messages ?? [],
      streaming: !!a?.streaming,
      stopping: !!a?.stopping,
      streamingSessionId: a?.streaming ? (a.sessionId ?? null) : (streamingElsewhere?.sessionId ?? null),
      status: a?.status ?? { kind: this.agent.status === 'ready' ? 'ready' : 'pending', detail: this.agent.status },
      commands: a?.commands ?? [],
      readOnly: !!a?.readOnly,
      reconnecting: !!a?.reconnecting,
      banner: a?.lease ?? null,
      clients: a?.clients ?? [],
      clientId: a?.clientId ?? null,
      capabilities: a?.capabilities ?? null,
      me: this.me,
      groupWork: this.groupWork,
      terminal: this.terminal,
      agentInfo: a?.agentInfo ?? null,
      usage: a?.usage ?? usageOf(this.sessions.find((s) => s.id === a?.sessionId)),
    };
  }

  /** A chat whose turn is still running stays connected until the turn ends; the rest close now. */
  dispose(): void {
    this.stopFeed?.();
    this.stopFeed = undefined;
    for (const c of new Set([...this.chats.values(), ...(this.active ? [this.active] : [])])) {
      if (!c.streaming || !c.sessionId) { c.close(); continue; }
      const key = `${this.api.host}/${c.sessionId}`;
      background.set(key, c);
      c.rebind({
        onState: (chat) => {
          if (chat.streaming || background.get(key) !== chat) return;
          background.delete(key);
          chat.close();
        },
        onPatch: () => {},
      });
    }
    this.chats.clear();
    this.active = undefined;
    debug(`zip-ties controller for ${this.agent.name} disposed`);
  }
}
