import * as vscode from 'vscode';
import {
  AgentDeploymentClient,
  AgentDeploymentListClient,
  type AgentDeployment,
} from './api.js';
import { mergeTrailEntry } from './core/chat/trail.js';
import { serializeForStorage } from './core/chat/replay.js';
import type { PermissionPolicy } from './core/acp/client.js';
import { AcpUnreachable, acpReachable, availableCommands, onAvailableCommands, releaseAcpSession, runAgentTurn, seedAvailableCommands, warmAgentSession, type DriverConfig } from './agentDriver.js';
import { refreshFromAgent, syncRemoteSessions } from './sessionSync.js';
import { declaredAcp, type TransportPreference } from './core/acp/discover.js';
import type { AcpVersion, AvailableCommand } from './core/acp/protocol.js';
import type { Attachment, PanelMessage, ToolCallView, TrailGroup } from './core/chat/types.js';
import { findCredential, getServerUrls, type Credential } from './credentials.js';
import { listAgentsForWorkspaceAuthority, pickAgent, isChatCapable, isTerminalCapable, type ResolvedAgent } from './workspaceAgents.js';
import { openAgentDeploymentTerminal, terminalReplayBytes } from './agentTerminal.js';
import { SessionStore, type SessionIndexEntry } from './sessionStore.js';
import { TerminalBridge } from './terminalBridge.js';
import { buildLocalAccess, localRoots, servesLocalAccess } from './vscode/adapters/localAccess.js';
import { bypassState, setBypass } from './vscode/adapters/localConsent.js';
import { debug, info, warn, error as logError } from './log.js';

interface EmbeddedTerminal { id: string; label: string; namespace: string; name: string; }

type ChatEvent =
  | { type: 'state' }
  | { type: 'patch'; sessionId?: string; message: PanelMessage }
  | { type: 'term'; id: string; data: string }
  | { type: 'termExit'; id: string; code: number }
  | { type: 'focusTerm'; id: string };

class ChatSession {
  selected: ResolvedAgent | undefined;
  candidates: ResolvedAgent[] = [];
  store: SessionStore | undefined;
  sessionId: string | undefined;
  sessions: SessionIndexEntry[] = [];
  messages: PanelMessage[] = [];
  turn: { sessionId: string | undefined; messages: PanelMessage[]; abort: AbortController } | undefined;
  status: { kind: string; detail?: string } = { kind: 'probing' };
  quietSeconds: number | null = null;
  protocol: 'acp' | 'chat' | undefined;
  commands: AvailableCommand[] = [];
  terminals: EmbeddedTerminal[] = [];
  bridges = new Map<string, TerminalBridge>();
  private listeners = new Set<(e: ChatEvent) => void>();

  subscribe(fn: (e: ChatEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  emitState(): void { for (const fn of this.listeners) fn({ type: 'state' }); }
  emitPatch(message: PanelMessage, sessionId?: string): void { for (const fn of this.listeners) fn({ type: 'patch', sessionId, message }); }
  emitTerm(id: string, data: string): void { for (const fn of this.listeners) fn({ type: 'term', id, data }); }
  emitTermExit(id: string, code: number): void { for (const fn of this.listeners) fn({ type: 'termExit', id, code }); }
  emitFocusTerm(id: string): void { for (const fn of this.listeners) fn({ type: 'focusTerm', id }); }

  partition(a: ResolvedAgent): string {
    return `${a.serverHost}/${a.agent.namespace}/${a.agent.name}`;
  }
  async refreshSessions(): Promise<void> {
    this.sessions = this.store ? await this.store.listSessions() : [];
  }
}

const session = new ChatSession();

onAvailableCommands((key, commands) => {
  if (!session.selected || agentKey(session.selected) !== key) return;
  session.commands = commands;
  session.emitState();
  void session.store?.saveCommands(commands).catch((err) => debug(`could not cache slash commands: ${String(err)}`));
});

async function selectAgent(resolved: ResolvedAgent): Promise<void> {
  session.selected = resolved;
  session.protocol = undefined;
  session.status = { kind: resolved.agent.acp ? 'ready' : 'pending', detail: resolved.agent.phase };
  session.store = new SessionStore(session.partition(resolved));
  const key = agentKey(resolved);
  session.commands = availableCommands(key) ?? await session.store.loadCommands();
  seedAvailableCommands(key, session.commands);
  try {
    const active = await session.store.ensureActiveSession();
    session.sessionId = active.sessionId;
    session.messages = active.transcript as PanelMessage[];
    await session.refreshSessions();
  } catch (err) {
    logError('Failed to open session store', err);
    session.sessionId = undefined;
    session.messages = [];
  }
  session.emitState();
  if (!session.commands.length) void withDriver(session.sessionId, warmAgentSession);
  await syncSessions();
}

function agentKey(a: ResolvedAgent): string {
  return `${a.serverHost}/${a.agent.namespace}/${a.agent.name}`;
}

function canChat(a: ResolvedAgent): boolean {
  return isChatCapable(a) && acpReachable(agentKey(a));
}

function inAgentWorkspace(): boolean {
  const a = vscode.env.remoteAuthority;
  return !!a && a.includes('ws~');
}

async function connectAgentWorkspace(a: ResolvedAgent, newWindow: boolean): Promise<void> {
  const sessionId = a.agent.session_id;
  const name = a.agent.workspace_name;
  if (!sessionId || !name) {
    void vscode.window.showWarningMessage(`Agent ${a.agent.name} is not attached to a connectable workspace.`);
    return;
  }
  await vscode.commands.executeCommand('patapscoRemote.connectAgentWorkspace', {
    sessionId, name, serverHost: a.serverHost, serverUrl: a.serverUrl, newWindow,
  });
}

export function notifyChatState(): void {
  session.emitState();
}

export async function refreshAgents(): Promise<void> {
  const remoteAuthority = vscode.env.remoteAuthority;
  const all = remoteAuthority && remoteAuthority.includes('ws~')
    ? await listAgentsForWorkspaceAuthority(remoteAuthority)
    : await listAllAgents();
  session.candidates = all;
  if (session.selected) {
    const k = agentKey(session.selected);
    session.selected = all.find(a => agentKey(a) === k);
    if (session.selected) { session.emitState(); return; }
  }
  const chatable = all.filter(canChat);
  if (chatable.length === 1) { await selectAgent(chatable[0]); return; }
  session.emitState();
}

async function listAllAgents(): Promise<ResolvedAgent[]> {
  const servers = await getServerUrls();
  const all: ResolvedAgent[] = [];
  for (const serverUrl of servers) {
    const cred = await findCredential(serverUrl);
    if (!cred) continue;
    const host = new URL(serverUrl).host;
    try {
      const deps = await new AgentDeploymentListClient(serverUrl, cred).list();
      for (const agent of deps) all.push({ agent, serverUrl, serverHost: host });
    } catch (err) {
      warn(`listAllAgents: ${host}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return all;
}

async function selectOrOpenAgent(picked: ResolvedAgent): Promise<void> {
  if (canChat(picked)) { await selectAgent(picked); return; }
  if (isTerminalCapable(picked)) {
    info(`Agent ${picked.agent.name} has no chat gateway — opening its terminal`);
    await routeTerminal(picked.serverUrl, picked.serverHost, picked.agent.namespace, picked.agent.name);
    return;
  }
  void vscode.window.showWarningMessage(`Agent ${picked.agent.name} has no chat gateway or terminal available.`);
}

export class AgentChatViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'patapscoRemote.chat';
  public static readonly dockViewType = 'patapscoRemote.chatDock';

  constructor(private readonly extensionUri: vscode.Uri) {}

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    webviewView.webview.options = { enableScripts: true, localResourceRoots: [this.extensionUri] };
    webviewView.webview.html = chatHtml(webviewView.webview, this.extensionUri);
    const cleanup = bindWebview(webviewView.webview);
    webviewView.onDidDispose(cleanup);
  }
}

function revealChat(): void {
  void vscode.commands.executeCommand('patapscoRemote.chatDock.focus');
}

export function openChatForAgent(_extensionUri: vscode.Uri, serverUrl: string, serverHost: string, agent: AgentDeployment): void {
  const resolved: ResolvedAgent = { agent, serverUrl, serverHost };
  void selectAgent(resolved);
  session.candidates = [resolved, ...session.candidates.filter(c => c.agent.name !== agent.name)];
  revealChat();
}

export async function routeTerminal(serverUrl: string, serverHost: string, namespace: string, name: string): Promise<void> {
  const loc = vscode.workspace.getConfiguration('patapscoRemote').get<string>('terminalLocation', 'chat');
  if (loc === 'panel') { await openAgentDeploymentTerminal(serverUrl, namespace, name); return; }
  await openEmbeddedTerminal(serverUrl, namespace, name);
}

async function openEmbeddedTerminal(serverUrl: string, namespace: string, name: string): Promise<void> {
  const existing = session.terminals.find(t => t.namespace === namespace && t.name === name);
  if (existing) {
    revealChat();
    session.emitFocusTerm(existing.id);
    return;
  }
  const credential = await findCredential(serverUrl);
  if (!credential) { await openAgentDeploymentTerminal(serverUrl, namespace, name); return; }
  const id = cryptoId();
  const client = new AgentDeploymentClient(serverUrl, credential, namespace, name);
  const bridge = new TerminalBridge(client, name, terminalReplayBytes());
  bridge.onData((d) => session.emitTerm(id, Buffer.from(d).toString('base64')));
  bridge.onExit((code) => {
    session.terminals = session.terminals.filter(t => t.id !== id);
    session.bridges.delete(id);
    session.emitTermExit(id, code);
    session.emitState();
  });
  session.terminals.push({ id, label: name, namespace, name });
  session.bridges.set(id, bridge);
  session.emitState();
  revealChat();
  try {
    await bridge.open();
  } catch (err) {
    const m = err instanceof Error ? err.message : String(err);
    session.emitTerm(id, Buffer.from(`\r\n\x1b[31mFailed to connect: ${m}\x1b[0m\r\n`).toString('base64'));
    logError(`embedded terminal failed for ${name}`, err);
  }
}

export function openAgentChatTab(extensionUri: vscode.Uri): void {
  const panel = vscode.window.createWebviewPanel(
    'patapscoRemote.chatTab',
    session.selected ? `Agent: ${session.selected.agent.name}` : 'Agent Chat',
    vscode.ViewColumn.Active,
    { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [extensionUri] },
  );
  panel.webview.html = chatHtml(panel.webview, extensionUri);
  const cleanup = bindWebview(panel.webview, panel);
  panel.onDidDispose(cleanup);
}

function bindWebview(webview: vscode.Webview, panel?: vscode.WebviewPanel): () => void {
  const post = (e: ChatEvent): void => {
    if (e.type === 'state') postState(webview, panel);
    else if (e.type === 'patch') webview.postMessage({ type: 'patch', sessionId: e.sessionId, message: e.message });
    else if (e.type === 'term') webview.postMessage({ type: 'term', id: e.id, data: e.data });
    else if (e.type === 'focusTerm') webview.postMessage({ type: 'focusTerm', id: e.id });
    else webview.postMessage({ type: 'termExit', id: e.id, code: e.code });
  };
  const unsubscribe = session.subscribe(post);

  const disposable = webview.onDidReceiveMessage(async (msg: { type: string; text?: string; id?: string; title?: string; attachments?: Attachment[]; data?: string; cols?: number; rows?: number; newWindow?: boolean; scope?: string; on?: boolean }) => {
    switch (msg.type) {
      case 'ready':
        postState(webview, panel);
        return;
      case 'newChat':
        await newSession();
        return;
      case 'switchAgent': {
        const picked = await pickAgent(session.candidates);
        if (picked) await selectOrOpenAgent(picked);
        return;
      }
      case 'chooseAgent': {
        const a = session.candidates.find(c => agentKey(c) === msg.id);
        if (a) await selectOrOpenAgent(a);
        return;
      }
      case 'refreshAgents':
        await refreshAgents();
        return;
      case 'connectWorkspace': {
        const a = session.candidates.find(c => agentKey(c) === msg.id);
        if (a) await connectAgentWorkspace(a, !!msg.newWindow);
        return;
      }
      case 'openTerminal': {
        const a = session.candidates.find(c => agentKey(c) === msg.id);
        if (a) await routeTerminal(a.serverUrl, a.serverHost, a.agent.namespace, a.agent.name);
        return;
      }
      case 'termInput':
        if (msg.id && msg.data != null) session.bridges.get(msg.id)?.write(msg.data);
        return;
      case 'termResize':
        if (msg.id && typeof msg.cols === 'number' && typeof msg.rows === 'number') session.bridges.get(msg.id)?.resize(msg.cols, msg.rows);
        return;
      case 'termClose': {
        if (!msg.id) return;
        session.bridges.get(msg.id)?.close();
        session.bridges.delete(msg.id);
        session.terminals = session.terminals.filter(t => t.id !== msg.id);
        session.emitState();
        return;
      }
      case 'switchSession':
        if (msg.id) await switchSession(msg.id);
        return;
      case 'syncSessions':
        await syncSessions();
        return;
      case 'toggleBypass': {
        const scope = msg.scope === 'agent' ? 'agent' : 'session';
        if (!msg.id) return;
        await setBypass(scope, msg.id, !!msg.on);
        session.emitState();
        return;
      }
      case 'renameSession':
        if (session.store && msg.id) {
          await session.store.renameSession(msg.id, (msg.title || '').trim());
          await session.refreshSessions();
          session.emitState();
        }
        return;
      case 'deleteSession':
        if (session.store && msg.id) await deleteSession(msg.id);
        return;
      case 'stop':
        session.turn?.abort.abort();
        session.emitState();
        return;
      case 'send': {
        const text = (msg.text || '').trim();
        if (!text && !(msg.attachments && msg.attachments.length)) return;
        if (!session.selected || session.turn) return;
        await runChatTurn(text, msg.attachments || []);
        return;
      }
      default:
        warn(`chatPanel: unknown message type ${msg.type}`);
    }
  });

  return () => { unsubscribe(); disposable.dispose(); };
}

function dropAcpSession(localSessionId: string | undefined): void {
  if (!localSessionId || !session.selected) return;
  releaseAcpSession(agentKey(session.selected), localSessionId);
}

async function newSession(): Promise<void> {
  if (!session.store) return;
  if (session.turn?.sessionId !== session.sessionId) dropAcpSession(session.sessionId);
  session.sessionId = await session.store.createSession();
  session.messages = [];
  await session.refreshSessions();
  session.emitState();
}

async function switchSession(id: string): Promise<void> {
  if (!session.store) return;
  const active = await session.store.switchToSession(id);
  session.sessionId = active.sessionId;
  session.messages = session.turn?.sessionId === id ? session.turn.messages : active.transcript as PanelMessage[];
  await session.refreshSessions();
  session.emitState();
  await syncSessions();
}

async function withDriver<T>(localSessionId: string | undefined, fn: (cfg: DriverConfig) => Promise<T>): Promise<T | undefined> {
  const selected = session.selected;
  if (!selected || !session.store) return undefined;
  const credential = await findCredential(selected.serverUrl);
  if (!credential) return undefined;
  try {
    return await fn(driverConfig(selected, credential, localSessionId));
  } catch (err) {
    debug(`agent session sync failed: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}

/** Adopts the agent's own sessions into the picker. The agent is the source of
 *  truth; what is on disk here is a cache of it. */
async function syncSessions(justFinishedId?: string): Promise<void> {
  const outcome = await withDriver(session.sessionId, (cfg) =>
    syncRemoteSessions(cfg, session.store!, { busyId: session.turn?.sessionId, justFinishedId }));
  if (!outcome) return;
  if (outcome.changed) {
    await session.refreshSessions();
    session.emitState();
  }
  const active = session.sessionId;
  if (active) await replayIfStale(active, session.messages.length, outcome.stamps[active]);
}

async function replayIfStale(id: string, cachedCount: number, syncedAt?: string): Promise<void> {
  if (session.turn?.sessionId === id) return;
  const messages = await withDriver(id, (cfg) => refreshFromAgent(cfg, session.store!, id, cachedCount, syncedAt));
  if (!messages || session.sessionId !== id || session.turn?.sessionId === id) return;
  session.messages = messages;
  await session.refreshSessions();
  session.emitState();
}

async function deleteSession(id: string): Promise<void> {
  if (!session.store) return;
  if (session.turn?.sessionId === id) session.turn.abort.abort();
  dropAcpSession(id);
  await session.store.deleteSession(id);
  if (session.sessionId === id) {
    const active = await session.store.ensureActiveSession();
    session.sessionId = active.sessionId;
    session.messages = active.transcript as PanelMessage[];
  }
  await session.refreshSessions();
  session.emitState();
}

function acpTransport(): TransportPreference {
  const v = vscode.workspace.getConfiguration('patapscoRemote').get<string>('chat.acpTransport', 'auto');
  return v === 'websocket' || v === 'http' ? v : 'auto';
}

function acpMaxProtocolVersion(): AcpVersion | undefined {
  const v = vscode.workspace.getConfiguration('patapscoRemote').get<string>('chat.acpProtocolVersion', 'auto');
  return v === '1' ? 1 : undefined;
}

function acpPermissionPolicy(): PermissionPolicy {
  const v = vscode.workspace.getConfiguration('patapscoRemote').get<string>('chat.acpPermissionPolicy', 'allow_once');
  return v === 'ask' || v === 'deny' ? v : 'allow_once';
}

function driverConfig(selected: ResolvedAgent, credential: Credential, localSessionId: string | undefined): DriverConfig {
  const policy = acpPermissionPolicy();
  const cfg = vscode.workspace.getConfiguration('patapscoRemote');
  return {
    serverUrl: selected.serverUrl,
    credential,
    namespace: selected.agent.namespace,
    name: selected.agent.name,
    agentKey: agentKey(selected),
    localSessionId: localSessionId ?? 'unsaved',
    declaredAcp: declaredAcp(selected.agent),
    acpUrl: cfg.get<string>('chat.acpUrl') || undefined,
    acpTransport: acpTransport(),
    acpMaxProtocolVersion: acpMaxProtocolVersion(),
    acpPermissionPolicy: policy,
    acpCwd: cfg.get<string>('chat.acpCwd') || localRoots()[0] || undefined,
    localAccess: buildLocalAccess(agentKey(selected), `${selected.agent.namespace}/${selected.agent.name}`, {
      sessionId: selected.agent.session_id,
      workspaceName: selected.agent.workspace_name,
      serverHost: selected.serverHost,
    }, () => session.sessionId),
    onPermissionRequest: policy === 'ask' ? askPermission : undefined,
  };
}

async function askPermission(title: string, options: Array<{ optionId: string; name: string }>): Promise<string | null> {
  if (!options.length) return null;
  const picked = await vscode.window.showQuickPick(
    options.map((o) => ({ label: o.name, optionId: o.optionId })),
    { title: `Agent wants to run: ${title}`, placeHolder: 'Choose how to respond' },
  );
  return picked ? picked.optionId : null;
}

function noteOnMessage(m: PanelMessage, note: string): void {
  (m.hostNotes ??= []).push({ at: m.content.length, length: note.length });
  m.content += note;
}

async function runChatTurn(userText: string, attachments: Attachment[]): Promise<void> {
  const selected = session.selected!;
  const userMsg: PanelMessage = { id: cryptoId(), role: 'user', content: userText, attachments: attachments.length ? attachments : undefined };
  const asstMsg: PanelMessage = { id: cryptoId(), role: 'assistant', content: '', _streaming: true };
  session.messages.push(userMsg, asstMsg);
  // Claimed before the first snapshot: `streaming` derives from it, and
  // assigning it later published a state saying the turn was already over.
  const turn = { sessionId: session.sessionId, messages: session.messages, abort: new AbortController() };
  session.turn = turn;
  session.emitState();
  const patch = (): void => session.emitPatch(asstMsg, turn.sessionId);

  const credential = await findCredential(selected.serverUrl);
  if (!credential) {
    noteOnMessage(asstMsg, '_No credential found for the platform — add one in the Patapsco Remote settings panel._');
    asstMsg.error = true; asstMsg._streaming = false;
    session.turn = undefined;
    session.emitState();
    return;
  }

  try {
    const result = await runAgentTurn(
      driverConfig(selected, credential, session.sessionId),
      userText, attachments, {
      onContentDelta: (t) => { asstMsg.content += t; patch(); },
      onToolCalls: (calls) => { asstMsg.tool_calls = calls; patch(); },
      onTrail: (field, kind, entries, label) => {
        asstMsg.trails = asstMsg.trails || {};
        const group = asstMsg.trails[field] || (asstMsg.trails[field] = { kind, label, entries: [] });
        for (const e of entries) {
          const i = group.entries.findIndex(x => x.id === e.id);
          if (i >= 0) group.entries[i] = mergeTrailEntry(group.entries[i], e); else group.entries.push(e);
        }
        patch();
      },
      onReset: () => { asstMsg.content = ''; asstMsg.hostNotes = undefined; },
      onQuiet: (seconds) => { session.quietSeconds = seconds; session.emitState(); },
      onNotice: (text) => { noteOnMessage(asstMsg, `\n\n_${text}_\n\n`); patch(); },
    }, turn.abort.signal);
    session.protocol = result.protocol;
    if (result.agentSessionId && session.store && turn.sessionId) {
      await session.store.bindAgentSession(turn.sessionId, result.agentSessionId);
    }
    if (turn.abort.signal.aborted) noteOnMessage(asstMsg, '\n\n_(stopped)_');
    debug(`chat turn via ${result.protocol}${result.stopReason ? ` (${result.stopReason})` : ''}`);
  } catch (err) {
    if ((err as Error).name === 'AbortError') noteOnMessage(asstMsg, '\n\n_(stopped)_');
    else if (err instanceof AcpUnreachable && isTerminalCapable(selected)) {
      noteOnMessage(asstMsg, `\n\n_${selected.agent.name} does not answer over ACP. Opening its terminal instead — ${(err as Error).message}_`);
      await routeTerminal(selected.serverUrl, selected.serverHost, selected.agent.namespace, selected.agent.name);
    }
    else {
      const m = err instanceof Error ? err.message : String(err);
      noteOnMessage(asstMsg, `\n\n_Error: ${m}_`); asstMsg.error = true;
      logError(`chat turn failed for ${selected.agent.name}`, err);
    }
  } finally {
    session.turn = undefined;
    session.quietSeconds = null;
    asstMsg._streaming = false;
    session.emitState();
    if (session.store && turn.sessionId && session.sessions.some((x) => x.id === turn.sessionId)) {
      const finished = turn.sessionId;
      session.store.saveTranscript(finished, turn.messages.map(serializeForStorage))
        // One listing stamps syncedAt for our own turn, or the next sync replays over it.
        .then(() => syncSessions(finished))
        .catch((e) => logError('saveTranscript failed', e));
    }
  }
}

function postState(webview: vscode.Webview, panel?: vscode.WebviewPanel): void {
  webview.postMessage({
    type: 'state',
    state: {
      selected: session.selected?.agent.name ?? null,
      selectedKey: session.selected ? agentKey(session.selected) : null,
      sub: session.selected?.agent.namespace ?? '',
      status: session.status,
      protocol: session.protocol ?? null,
      commands: session.commands,
      inWorkspace: inAgentWorkspace(),
      agents: session.candidates.map(c => ({
        key: agentKey(c), name: c.agent.name, namespace: c.agent.namespace, serverHost: c.serverHost,
        chat: canChat(c), terminal: isTerminalCapable(c), phase: c.agent.phase || c.agent.status || '',
        workspaceName: c.agent.workspace_name ?? null, sessionId: c.agent.session_id ?? null,
      })),
      sessions: session.sessions,
      sessionId: session.sessionId ?? null,
      workspaceCwds: localRoots(),
      localAccess: !!session.selected && servesLocalAccess({
        sessionId: session.selected.agent.session_id,
        workspaceName: session.selected.agent.workspace_name,
        serverHost: session.selected.serverHost,
      }),
      bypass: bypassState(),
      messages: session.messages,
      streaming: !!session.turn,
      stopping: !!session.turn?.abort.signal.aborted,
      streamingSessionId: session.turn?.sessionId ?? null,
      quietSeconds: session.quietSeconds,
      terminals: session.terminals.map(t => ({ id: t.id, label: t.label, name: t.name, namespace: t.namespace })),
      terminalScrollback: vscode.workspace.getConfiguration('patapscoRemote').get<number>('terminalScrollback', 1000),
    },
  });
  if (panel) panel.title = session.selected ? `Agent: ${session.selected.agent.name}` : 'Agent Chat';
}

function chatHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const uri = (...p: string[]): vscode.Uri => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, ...p));
  const css = uri('assets', 'chat', 'chat.css');
  const js = uri('assets', 'chat', 'chat.js');
  const marked = uri('assets', 'marked.min.js');
  const v = (f: string): vscode.Uri => uri('assets', 'chat', 'vendor', f);
  const cs = webview.cspSource;
  return `<!doctype html><html><head><meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${cs} data: blob:; media-src ${cs} data: blob:; font-src ${cs}; style-src ${cs} 'unsafe-inline'; script-src ${cs};" />
<link rel="stylesheet" href="${v('xterm.css')}" />
<link rel="stylesheet" href="${css}" />
<link rel="stylesheet" href="${v('highlight-github-dark.css')}" />
</head>
<body>
<div id="root"></div>
<script src="${marked}"></script>
<script src="${v('highlight.min.js')}"></script>
<script src="${v('hljs-dockerfile.min.js')}"></script>
<script src="${v('hljs-hcl.min.js')}"></script>
<script src="${v('hljs-properties.min.js')}"></script>
<script src="${v('xterm.js')}"></script>
<script src="${v('xterm-addon-fit.js')}"></script>
<script src="${js}"></script>
</body></html>`;
}

function cryptoId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
