import { AgentDeploymentClient, AgentDeploymentListClient, type AgentDeployment } from '../api.js';
import { AcpUnreachable, acpReachable, availableCommands, onAvailableCommands, releaseAcpSession, runAgentTurn, seedAvailableCommands, warmAgentSession, type DriverConfig } from '../agentDriver.js';
import { refreshFromAgent, syncRemoteSessions } from '../sessionSync.js';
import { declaredAcp } from '../core/acp/discover.js';
import { mergeTrailEntry } from '../core/chat/trail.js';
import { serializeForStorage } from '../core/chat/replay.js';
import type { AvailableCommand } from '../core/acp/protocol.js';
import type { Attachment, PanelMessage } from '../core/chat/types.js';
import type { Credential } from '../core/credentials/store.js';
import { SessionStore, type SessionIndexEntry } from '../sessionStore.js';
import { TerminalBridge } from '../terminalBridge.js';
import { debug, error as logError, info, warn } from '../log.js';
import type { WebContext } from './config.js';

interface ResolvedAgent {
  agent: AgentDeployment;
  serverUrl: string;
  serverHost: string;
}

interface EmbeddedTerminal { id: string; label: string; namespace: string; name: string; }

type Outbound =
  | { type: 'state'; state: Record<string, unknown> }
  | { type: 'patch'; sessionId?: string; message: PanelMessage }
  | { type: 'term'; id: string; data: string }
  | { type: 'termExit'; id: string; code: number }
  | { type: 'focusTerm'; id: string };

export interface Inbound {
  type: string;
  text?: string;
  id?: string;
  title?: string;
  attachments?: Attachment[];
  data?: string;
  cols?: number;
  rows?: number;
  newWindow?: boolean;
}

const agentKey = (a: ResolvedAgent): string => `${a.serverHost}/${a.agent.namespace}/${a.agent.name}`;

const isChatCapable = (a: ResolvedAgent): boolean => !!a.agent.acp;
const canChat = (a: ResolvedAgent): boolean => isChatCapable(a) && acpReachable(agentKey(a));
const isTerminalCapable = (a: ResolvedAgent): boolean => a.agent.terminal_enabled !== false;

function cryptoId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export class WebChatSession {
  private selected?: ResolvedAgent;
  private candidates: ResolvedAgent[] = [];
  private store?: SessionStore;
  private sessionId?: string;
  private sessions: SessionIndexEntry[] = [];
  private messages: PanelMessage[] = [];
  private turn?: { sessionId?: string; messages: PanelMessage[]; abort: AbortController };
  private status: { kind: string; detail?: string } = { kind: 'probing' };
  private quietSeconds: number | null = null;
  private protocol?: 'acp' | 'chat';
  private commands: AvailableCommand[] = [];
  private terminals: EmbeddedTerminal[] = [];
  private bridges = new Map<string, TerminalBridge>();
  private clients = new Set<(e: Outbound) => void>();

  private readonly stopWatchingCommands = onAvailableCommands((key, commands) => {
    if (!this.selected || agentKey(this.selected) !== key) return;
    this.commands = commands;
    void this.store?.saveCommands(commands).catch((err) => debug(`could not cache slash commands: ${String(err)}`));
    void this.emitState();
  });

  constructor(private readonly ctx: WebContext) {}

  attach(send: (e: Outbound) => void): () => void {
    this.clients.add(send);
    return () => { this.clients.delete(send); };
  }

  private broadcast(e: Outbound): void {
    for (const send of this.clients) {
      try { send(e); } catch (err) { debug(`dropping a closed client: ${String(err)}`); }
    }
  }

  private async emitState(): Promise<void> {
    this.broadcast({ type: 'state', state: await this.snapshot() });
  }

  private async snapshot(): Promise<Record<string, unknown>> {
    const settings = await this.ctx.settings.all();
    return {
      selected: this.selected?.agent.name ?? null,
      selectedKey: this.selected ? agentKey(this.selected) : null,
      sub: this.selected?.agent.namespace ?? '',
      status: this.status,
      protocol: this.protocol ?? null,
      commands: this.commands,
      inWorkspace: true,
      agents: this.candidates.map((c) => ({
        key: agentKey(c), name: c.agent.name, namespace: c.agent.namespace, serverHost: c.serverHost,
        chat: canChat(c), terminal: isTerminalCapable(c),
        phase: c.agent.phase || c.agent.status || '',
        workspaceName: c.agent.workspace_name ?? null, sessionId: c.agent.session_id ?? null,
      })),
      sessions: this.sessions,
      sessionId: this.sessionId ?? null,
      workspaceCwds: [],
      localAccess: false,
      bypass: {},
      messages: this.messages,
      streaming: !!this.turn,
      stopping: !!this.turn?.abort.signal.aborted,
      streamingSessionId: this.turn?.sessionId ?? null,
      quietSeconds: this.quietSeconds,
      terminals: this.terminals.map((t) => ({ id: t.id, label: t.label, name: t.name, namespace: t.namespace })),
      terminalScrollback: settings.terminalScrollback,
    };
  }

  async handle(msg: Inbound): Promise<void> {
    switch (msg.type) {
      case 'ready':
        if (!this.candidates.length) await this.refreshAgents();
        else await this.emitState();
        return;
      case 'refreshAgents':
      case 'switchAgent':
        await this.refreshAgents();
        return;
      case 'chooseAgent': {
        const a = this.candidates.find((c) => agentKey(c) === msg.id);
        if (a) await this.select(a);
        return;
      }
      case 'newChat': await this.newSession(); return;
      case 'switchSession': if (msg.id) await this.switchSession(msg.id); return;
      case 'syncSessions': await this.syncSessions(); return;
      case 'renameSession':
        if (this.store && msg.id) {
          await this.store.renameSession(msg.id, (msg.title || '').trim());
          await this.reloadSessions();
        }
        return;
      case 'deleteSession': if (msg.id) await this.deleteSession(msg.id); return;
      case 'openTerminal': {
        const a = this.candidates.find((c) => agentKey(c) === msg.id);
        if (a) await this.openTerminal(a);
        return;
      }
      case 'termInput':
        if (msg.id && msg.data != null) this.bridges.get(msg.id)?.write(msg.data);
        return;
      case 'termResize':
        if (msg.id && typeof msg.cols === 'number' && typeof msg.rows === 'number') {
          this.bridges.get(msg.id)?.resize(msg.cols, msg.rows);
        }
        return;
      case 'termClose':
        if (msg.id) await this.closeTerminal(msg.id);
        return;
      case 'stop':
        this.turn?.abort.abort();
        await this.emitState();
        return;
      case 'send': {
        const text = (msg.text || '').trim();
        if (!text && !(msg.attachments && msg.attachments.length)) return;
        if (!this.selected || this.turn) return;
        await this.runTurn(text, msg.attachments || []);
        return;
      }
      case 'connectWorkspace':
        warn('connectWorkspace is a VS Code action and has no browser equivalent');
        return;
      default:
        warn(`chatHost: unknown message type ${msg.type}`);
    }
  }

  async refreshAgents(): Promise<void> {
    const all: ResolvedAgent[] = [];
    for (const serverUrl of await this.ctx.credentials.serverUrls()) {
      const cred = await this.ctx.credentials.getForServer(serverUrl);
      if (!cred) continue;
      const host = new URL(serverUrl).host;
      try {
        for (const agent of await new AgentDeploymentListClient(serverUrl, cred).list()) {
          all.push({ agent, serverUrl, serverHost: host });
        }
      } catch (err) {
        warn(`listing agents on ${host} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    this.candidates = all;
    if (this.selected) {
      const key = agentKey(this.selected);
      const still = all.find((a) => agentKey(a) === key);
      if (still) { this.selected = still; await this.emitState(); return; }
      this.selected = undefined;
    }
    const chatable = all.filter(canChat);
    if (chatable.length === 1) { await this.select(chatable[0]); return; }
    await this.emitState();
  }

  private async select(a: ResolvedAgent): Promise<void> {
    if (!canChat(a)) {
      if (isTerminalCapable(a)) { await this.openTerminal(a); return; }
      warn(`${a.agent.name} has no chat gateway or terminal`);
      return;
    }
    this.selected = a;
    this.protocol = undefined;
    this.status = { kind: a.agent.acp ? 'ready' : 'pending', detail: a.agent.phase };
    const store = new SessionStore(agentKey(a), this.ctx.dataRoot);
    this.commands = availableCommands(agentKey(a)) ?? await store.loadCommands();
    seedAvailableCommands(agentKey(a), this.commands);
    try {
      const active = await store.ensureActiveSession();
      this.store = store;
      this.sessionId = active.sessionId;
      this.messages = active.transcript as PanelMessage[];
      this.sessions = await store.listSessions();
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      logError(`transcripts cannot be stored under ${store.location} — history will not persist. Pass --data-root or set XDG_DATA_HOME`, err);
      this.store = undefined;
      this.sessionId = undefined;
      this.messages = [];
      this.status = { kind: this.status.kind, detail: `history disabled: ${detail}` };
    }
    await this.emitState();
    if (!this.commands.length) void this.withDriver(this.sessionId, warmAgentSession);
    await this.syncSessions();
  }

  private async reloadSessions(): Promise<void> {
    this.sessions = this.store ? await this.store.listSessions() : [];
    await this.emitState();
  }

  private dropAcp(localSessionId: string | undefined): void {
    if (!localSessionId || !this.selected) return;
    releaseAcpSession(agentKey(this.selected), localSessionId);
  }

  private async newSession(): Promise<void> {
    if (!this.store) return;
    if (this.turn?.sessionId !== this.sessionId) this.dropAcp(this.sessionId);
    this.sessionId = await this.store.createSession();
    this.messages = [];
    await this.reloadSessions();
  }

  private async switchSession(id: string): Promise<void> {
    if (!this.store) return;
    const active = await this.store.switchToSession(id);
    this.sessionId = active.sessionId;
    this.messages = this.turn?.sessionId === id ? this.turn.messages : active.transcript as PanelMessage[];
    await this.reloadSessions();
    await this.syncSessions();
  }

  private async deleteSession(id: string): Promise<void> {
    if (!this.store) return;
    if (this.turn?.sessionId === id) this.turn.abort.abort();
    this.dropAcp(id);
    await this.store.deleteSession(id);
    if (this.sessionId === id) {
      const active = await this.store.ensureActiveSession();
      this.sessionId = active.sessionId;
      this.messages = active.transcript as PanelMessage[];
    }
    await this.reloadSessions();
  }

  private async credentialFor(serverUrl: string): Promise<Credential | undefined> {
    return this.ctx.credentials.getForServer(serverUrl);
  }

  private async driverConfig(
    selected: ResolvedAgent,
    credential: Credential,
    localSessionId: string | undefined,
  ): Promise<DriverConfig> {
    const settings = await this.ctx.settings.all();
    return {
      serverUrl: selected.serverUrl,
      credential,
      namespace: selected.agent.namespace,
      name: selected.agent.name,
      agentKey: agentKey(selected),
      localSessionId: localSessionId ?? 'unsaved',
      declaredAcp: declaredAcp(selected.agent),
      acpUrl: settings.chatAcpUrl || undefined,
      acpTransport: settings.chatAcpTransport,
      acpMaxProtocolVersion: settings.chatAcpProtocolVersion === '1' ? 1 : undefined,
      acpCwd: settings.chatAcpCwd || undefined,
      acpPermissionPolicy: settings.chatAcpPermissionPolicy,
    };
  }

  private async withDriver<T>(
    localSessionId: string | undefined,
    fn: (cfg: DriverConfig) => Promise<T>,
  ): Promise<T | undefined> {
    const selected = this.selected;
    if (!selected || !this.store) return undefined;
    const credential = await this.credentialFor(selected.serverUrl);
    if (!credential) return undefined;
    try {
      return await fn(await this.driverConfig(selected, credential, localSessionId));
    } catch (err) {
      debug(`agent session sync failed: ${err instanceof Error ? err.message : String(err)}`);
      return undefined;
    }
  }

  private async syncSessions(justFinishedId?: string): Promise<void> {
    const outcome = await this.withDriver(this.sessionId, (cfg) =>
      syncRemoteSessions(cfg, this.store!, { busyId: this.turn?.sessionId, justFinishedId }));
    if (!outcome) return;
    if (outcome.changed) await this.reloadSessions();
    const active = this.sessionId;
    if (active) await this.replayIfStale(active, this.messages.length, outcome.stamps[active]);
  }

  private async replayIfStale(id: string, cachedCount: number, syncedAt?: string): Promise<void> {
    if (this.turn?.sessionId === id) return;
    const messages = await this.withDriver(id, (cfg) => refreshFromAgent(cfg, this.store!, id, cachedCount, syncedAt));
    if (!messages || this.sessionId !== id || this.turn?.sessionId === id) return;
    this.messages = messages;
    await this.reloadSessions();
  }

  private async runTurn(userText: string, attachments: Attachment[]): Promise<void> {
    const selected = this.selected;
    if (!selected) return;
    const userMsg: PanelMessage = {
      id: cryptoId(), role: 'user', content: userText,
      attachments: attachments.length ? attachments : undefined,
    };
    const asstMsg: PanelMessage = { id: cryptoId(), role: 'assistant', content: '', _streaming: true };
    this.messages.push(userMsg, asstMsg);
    // Claimed before the first snapshot: `streaming` derives from it, and
    // assigning it later published a state saying the turn was already over.
    const turn = { sessionId: this.sessionId, messages: this.messages, abort: new AbortController() };
    this.turn = turn;
    await this.emitState();
    const patch = (): void => this.broadcast({ type: 'patch', sessionId: turn.sessionId, message: asstMsg });

    const note = (text: string): void => {
      (asstMsg.hostNotes ??= []).push({ at: asstMsg.content.length, length: text.length });
      asstMsg.content += text;
    };

    const credential = await this.credentialFor(selected.serverUrl);
    if (!credential) {
      note(`_No credential for ${selected.serverHost} — add one in the Config tab._`);
      asstMsg.error = true;
      asstMsg._streaming = false;
      this.turn = undefined;
      await this.emitState();
      return;
    }

    try {
      const result = await runAgentTurn(
        await this.driverConfig(selected, credential, this.sessionId),
        userText, attachments, {
        onContentDelta: (t) => { asstMsg.content += t; patch(); },
        onToolCalls: (calls) => { asstMsg.tool_calls = calls; patch(); },
        onTrail: (field, kind, entries, label) => {
          asstMsg.trails = asstMsg.trails || {};
          const group = asstMsg.trails[field] || (asstMsg.trails[field] = { kind, label, entries: [] });
          for (const e of entries) {
            const i = group.entries.findIndex((x) => x.id === e.id);
            if (i >= 0) group.entries[i] = mergeTrailEntry(group.entries[i], e);
            else group.entries.push(e);
          }
          patch();
        },
        onReset: () => { asstMsg.content = ''; asstMsg.hostNotes = undefined; },
        onQuiet: (seconds) => { this.quietSeconds = seconds; void this.emitState(); },
        onNotice: (text) => { note(`\n\n_${text}_\n\n`); patch(); },
      }, turn.abort.signal);
      this.protocol = result.protocol;
      if (result.agentSessionId && this.store && turn.sessionId) {
        await this.store.bindAgentSession(turn.sessionId, result.agentSessionId);
      }
      if (turn.abort.signal.aborted) note('\n\n_(stopped)_');
      debug(`chat turn via ${result.protocol}${result.stopReason ? ` (${result.stopReason})` : ''}`);
    } catch (err) {
      if ((err as Error).name === 'AbortError') note('\n\n_(stopped)_');
      else if (err instanceof AcpUnreachable && isTerminalCapable(selected)) {
        note(`\n\n_${selected.agent.name} does not answer over ACP. Opening its terminal instead — ${(err as Error).message}_`);
        patch();
        await this.openTerminal(selected);
      }
      else {
        const m = err instanceof Error ? err.message : String(err);
        note(`\n\n_Error: ${m}_`);
        asstMsg.error = true;
        logError(`chat turn failed for ${selected.agent.name}`, err);
      }
    } finally {
      this.turn = undefined;
      this.quietSeconds = null;
      asstMsg._streaming = false;
      await this.emitState();
      if (this.store && turn.sessionId && this.sessions.some((x) => x.id === turn.sessionId)) {
        const finished = turn.sessionId;
        this.store.saveTranscript(finished, turn.messages.map(serializeForStorage))
          // One listing stamps syncedAt for our own turn, or the next sync replays over it.
          .then(() => this.syncSessions(finished))
          .catch((e) => logError('saveTranscript failed', e));
      }
    }
  }

  private async openTerminal(a: ResolvedAgent): Promise<void> {
    const existing = this.terminals.find((t) => t.namespace === a.agent.namespace && t.name === a.agent.name);
    if (existing) { this.broadcast({ type: 'focusTerm', id: existing.id }); return; }
    const credential = await this.credentialFor(a.serverUrl);
    if (!credential) { warn(`no credential for ${a.serverHost}; cannot open a terminal`); return; }
    const settings = await this.ctx.settings.all();
    const id = cryptoId();
    const client = new AgentDeploymentClient(a.serverUrl, credential, a.agent.namespace, a.agent.name);
    const bridge = new TerminalBridge(client, a.agent.name, Math.max(1, settings.terminalReplayKiB) * 1024);
    bridge.onData((d) => this.broadcast({ type: 'term', id, data: Buffer.from(d).toString('base64') }));
    bridge.onExit((code) => {
      this.terminals = this.terminals.filter((t) => t.id !== id);
      this.bridges.delete(id);
      this.broadcast({ type: 'termExit', id, code });
      void this.emitState();
    });
    this.terminals.push({ id, label: a.agent.name, namespace: a.agent.namespace, name: a.agent.name });
    this.bridges.set(id, bridge);
    await this.emitState();
    try {
      await bridge.open();
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      this.broadcast({ type: 'term', id, data: Buffer.from(`\r\n\x1b[31mFailed to connect: ${m}\x1b[0m\r\n`).toString('base64') });
      logError(`embedded terminal failed for ${a.agent.name}`, err);
    }
  }

  private async closeTerminal(id: string): Promise<void> {
    this.bridges.get(id)?.close();
    this.bridges.delete(id);
    this.terminals = this.terminals.filter((t) => t.id !== id);
    await this.emitState();
  }

  dispose(): void {
    this.stopWatchingCommands();
    for (const bridge of this.bridges.values()) bridge.close();
    this.bridges.clear();
    this.terminals = [];
    info('chat session disposed');
  }
}

