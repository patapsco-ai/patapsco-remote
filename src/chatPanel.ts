import * as vscode from 'vscode';
import { isEditorDelegation, type PermissionPolicy } from './core/acp/client.js';
import type { RequestPermissionRequest } from './core/acp/protocol.js';
import type { AvailableCommand } from './core/acp/protocol.js';
import type { Attachment, PanelMessage } from './core/chat/types.js';
import type { ZtDeployment } from './zipties/api.js';
import { showArtifacts } from './zipties/artifactsPanel.js';
import { reachZipTies } from './zipties/resolve.js';
import { deploymentsOf } from './zipties/feed.js';
import { ZtChatController } from './zipties/controller.js';
import { openAgentTerminal } from './zipties/terminal.js';
import { listAgentsForWorkspaceAuthority, isChatCapable, resolveZtAgent, type ResolvedAgent } from './workspaceAgents.js';
import { findCredential, forgetAgent, getServerUrls } from './credentials.js';
import { AskQueue } from './zipties/asks.js';
import { buildLocalAccess, localRoots, servesLocalAccess } from './vscode/adapters/localAccess.js';
import { bypassState, isWorkspaceShared, setBypass, setWorkspaceShared } from './vscode/adapters/localConsent.js';
import { debug, info, warn, error as logError } from './log.js';

type ChatEvent =
  | { type: 'state' }
  | { type: 'patch'; sessionId?: string; message: PanelMessage };

class ChatSession {
  selected: ResolvedAgent | undefined;
  candidates: ResolvedAgent[] = [];
  commands: AvailableCommand[] = [];
  /** Drives the chat with the selected zip-ties agent. */
  zt: ZtChatController | undefined;
  private listeners = new Set<(e: ChatEvent) => void>();

  subscribe(fn: (e: ChatEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  emitState(): void { for (const fn of this.listeners) fn({ type: 'state' }); }
  emitPatch(message: PanelMessage, sessionId?: string): void { for (const fn of this.listeners) fn({ type: 'patch', sessionId, message }); }
}

const session = new ChatSession();
let chatExtensionUri: vscode.Uri | undefined;
// the conversation each agent showed last: switching back to an agent reopens it, across restarts too
let lastViewed: vscode.Memento | undefined;
const LAST_VIEWED = 'patapscoRemote.lastViewedChat';

export function rememberChatsIn(memento: vscode.Memento): void {
  lastViewed = memento;
}

function lastChat(key: string): string | undefined {
  return lastViewed?.get<Record<string, string>>(LAST_VIEWED, {})[key];
}

function noteChat(key: string, sessionId: string | null | undefined): void {
  if (!lastViewed || !sessionId || lastChat(key) === sessionId) return;
  void lastViewed.update(LAST_VIEWED, { ...lastViewed.get<Record<string, string>>(LAST_VIEWED, {}), [key]: sessionId });
}

function agentKey(a: ResolvedAgent): string {
  return `${a.serverHost}/zt/${a.dep.id}`;
}

function canChat(a: ResolvedAgent): boolean {
  return isChatCapable(a);
}

function acpPermissionPolicy(): PermissionPolicy {
  const v = vscode.workspace.getConfiguration('patapscoRemote').get<string>('chat.acpPermissionPolicy', 'allow_once');
  return v === 'ask' || v === 'deny' ? v : 'allow_once';
}

async function selectAgent(resolved: ResolvedAgent): Promise<void> {
  const dep = resolved.dep;
  if (session.zt && session.zt.agent.id === dep.id && session.zt.api.host === resolved.serverHost) {
    session.selected = resolved;
    session.zt.agent.status = dep.status;
    session.emitState();
    return;
  }
  const { client: api, reason } = await reachZipTies(resolved.serverUrl);
  if (!api) {
    void vscode.window.showWarningMessage(`zip-ties is not reachable on ${resolved.serverHost}${reason ? `: ${reason}` : ''}.`);
    return;
  }
  session.zt?.dispose();
  session.selected = resolved;
  session.commands = [];
  const key = agentKey(resolved);
  const controller = new ZtChatController(api, dep, () => ({
    cwd: vscode.workspace.getConfiguration('patapscoRemote').get<string>('chat.acpCwd') || localRoots()[0] || '/workspace',
    permissionPolicy: acpPermissionPolicy(),
    windowId: vscode.env.sessionId,
    localAccess: isWorkspaceShared(key)
      ? buildLocalAccess(key, dep.name, { serverHost: resolved.serverHost }, () => session.zt?.snapshot().sessionId ?? undefined)
      : undefined,
    askPermission: (req) => askZtPermission(dep.name, req),
    askElicitation: (req, _rid, gone) => { revealChat(); return asks.ask(dep.name, req, gone); },
  }), {
    onState: () => {
      if (session.zt !== controller) return;
      noteChat(key, controller.snapshot().sessionId);
      session.emitState();
    },
    onPatch: (sid, m) => { if (session.zt === controller) session.emitPatch(m, sid); },
    onCommands: (commands) => { if (session.zt === controller) { session.commands = commands; session.emitState(); } },
  });
  session.zt = controller;
  session.emitState();
  const last = lastChat(key);
  if (last) {
    await controller.refreshSessions();
    if (session.zt === controller && !controller.snapshot().sessionId && controller.sessions.some((x) => x.id === last)) {
      await controller.openSession(last);
    }
  }
}

/** Editor delegation is a human decision every time (16); anything else follows the permission policy. */
async function askZtPermission(agentName: string, req: RequestPermissionRequest): Promise<string | null> {
  const options = (req.options || []).map((o) => ({ optionId: o.optionId, name: o.name, kind: o.kind }));
  const title = req.toolCall?.title || req.toolCall?.toolCallId || 'a tool call';
  if (!isEditorDelegation(req)) return askPermission(title, options);
  const raw = (req.toolCall?.rawInput ?? {}) as { worker?: string; role?: string; tools?: string[] };
  const allow = options.find((o) => o.kind === 'allow_once' || o.kind === 'allow_always') ?? options[0];
  const reject = options.find((o) => o.kind?.startsWith('reject'));
  if (!allow) return null;
  const choice = await vscode.window.showWarningMessage(
    title,
    {
      modal: true,
      detail: `A sub-agent of ${agentName}${raw.role ? ` (${raw.role})` : ''} asks to use this editor's tools: ${(raw.tools || []).join(', ') || 'files and terminals'}.\n\n`
        + 'While allowed, its reads, writes and commands arrive here exactly like the agent\'s own and are gated by the same prompts. Revoke at any time from the banner in the chat.',
    },
    allow.name,
    ...(reject ? [reject.name] : []),
  );
  if (choice === allow.name) return allow.optionId;
  return reject && choice === reject.name ? reject.optionId : null;
}

async function askPermission(title: string, options: Array<{ optionId: string; name: string }>): Promise<string | null> {
  if (!options.length) return null;
  const picked = await vscode.window.showQuickPick(
    options.map((o) => ({ label: o.name, optionId: o.optionId })),
    { title: `Agent wants to run: ${title}`, placeHolder: 'Choose how to respond' },
  );
  return picked ? picked.optionId : null;
}

/** ACP form elicitation (`elicitation/create`): one prompt per field, VS Code's own inputs. */
/** Agents' questions are cards in the chat, answered there (the panel comes forward when one arrives). */
const asks = new AskQueue(() => session.emitState());

export function notifyChatState(): void {
  session.emitState();
}

let agentsTimer: ReturnType<typeof setTimeout> | undefined;
function agentsChanged(): void {
  clearTimeout(agentsTimer);
  agentsTimer = setTimeout(() => { void refreshAgents(); }, 200);
}

export async function refreshAgents(): Promise<void> {
  const remoteAuthority = vscode.env.remoteAuthority;
  const all = remoteAuthority && remoteAuthority.includes('ws~')
    ? await listAgentsForWorkspaceAuthority(remoteAuthority)
    : await listAllAgents();
  session.candidates = all;
  if (session.selected) {
    const k = agentKey(session.selected);
    session.selected = all.find((a) => agentKey(a) === k);
    if (session.selected) { session.emitState(); return; }
    session.zt?.dispose();
    session.zt = undefined;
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
    // a server restarting (the local gateway reconnecting) keeps the agents it had, as the tree does, until it answers
    const previous = session.candidates.filter((c) => c.serverHost === host);
    try {
      const zt = await reachZipTies(serverUrl, cred);
      if (!zt.client) {
        all.push(...previous);
        continue;
      }
      const deployments = await deploymentsOf(zt.client, agentsChanged);
      if (cred.agent && !deployments.some((d) => d.id === cred.agent && d.status !== 'gone')) {
        warn(`the remembered agent ${cred.agent} is not deployed on ${host}; forgetting it`);
        await forgetAgent(cred.server);
      }
      for (const dep of deployments) all.push(resolveZtAgent(dep, serverUrl, host));
    } catch (err) {
      warn(`listAllAgents: ${host}: ${err instanceof Error ? err.message : String(err)}; keeping its ${previous.length} agents`);
      all.push(...previous);
    }
  }
  return all;
}

export class AgentChatViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'patapscoRemote.chat';
  public static readonly dockViewType = 'patapscoRemote.chatDock';

  constructor(private readonly extensionUri: vscode.Uri) { chatExtensionUri = extensionUri; }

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

async function selectZt(serverUrl: string, serverHost: string, dep: ZtDeployment): Promise<ZtChatController | undefined> {
  const resolved = resolveZtAgent(dep, serverUrl, serverHost);
  const key = agentKey(resolved);
  if (!session.candidates.some((c) => agentKey(c) === key)) session.candidates = [resolved, ...session.candidates];
  await selectAgent(resolved);
  revealChat();
  return session.zt;
}

export async function openZtThread(serverUrl: string, serverHost: string, dep: ZtDeployment): Promise<void> {
  const zt = await selectZt(serverUrl, serverHost, dep);
  try { await zt?.openThread(); }
  catch (err) { void vscode.window.showErrorMessage(`Could not open the Main thread with ${dep.name}: ${err instanceof Error ? err.message : String(err)}`); }
}

export async function newZtChat(serverUrl: string, serverHost: string, dep: ZtDeployment): Promise<void> {
  const zt = await selectZt(serverUrl, serverHost, dep);
  zt?.startNew();
}

export async function openZtChat(serverUrl: string, serverHost: string, dep: ZtDeployment, sessionId: string): Promise<void> {
  const zt = await selectZt(serverUrl, serverHost, dep);
  await zt?.openSession(sessionId);
}

export async function openZtArtifacts(
  extensionUri: vscode.Uri,
  serverUrl: string,
  serverHost: string,
  sessionId: string,
  title?: string,
): Promise<void> {
  const { client, reason } = await reachZipTies(serverUrl);
  if (!client) {
    void vscode.window.showWarningMessage(`zip-ties is not reachable on ${serverHost}${reason ? `: ${reason}` : ''}.`);
    return;
  }
  await showArtifacts(extensionUri, client, sessionId, title);
}

export async function openZtTerminal(serverUrl: string, serverHost: string, sessionId: string, label: string): Promise<void> {
  const { client, reason } = await reachZipTies(serverUrl);
  if (!client) {
    void vscode.window.showWarningMessage(`zip-ties is not reachable on ${serverHost}${reason ? `: ${reason}` : ''}.`);
    return;
  }
  await openAgentTerminal(client, sessionId, label);
}

/** The agent's Main thread is the session a terminal opens on from the Agents list. */
export async function openZtAgentTerminal(serverUrl: string, serverHost: string, dep: ZtDeployment): Promise<void> {
  const { client, reason } = await reachZipTies(serverUrl);
  if (!client) {
    void vscode.window.showWarningMessage(`zip-ties is not reachable on ${serverHost}${reason ? `: ${reason}` : ''}.`);
    return;
  }
  try {
    const thread = await client.thread(dep.id);
    if (!thread.head_session_id) {
      void vscode.window.showWarningMessage(`${dep.name} has no live conversation yet.`);
      return;
    }
    await openAgentTerminal(client, thread.head_session_id, dep.name);
  } catch (err) {
    void vscode.window.showErrorMessage(`Could not open a terminal for ${dep.name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export function openAgentChatTab(extensionUri: vscode.Uri): void {
  chatExtensionUri = extensionUri;
  const panel = vscode.window.createWebviewPanel(
    'patapscoRemote.chatTab',
    session.selected ? `Agent: ${session.selected.dep.name}` : 'Agent Chat',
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
    else webview.postMessage({ type: 'patch', sessionId: e.sessionId, message: e.message });
  };
  const unsubscribe = session.subscribe(post);

  const disposable = webview.onDidReceiveMessage(async (msg: { type: string; text?: string; id?: string; title?: string; attachments?: Attachment[]; mode?: string; on?: boolean; answer?: { action?: string; content?: Record<string, unknown> } }) => {
    try {
      await handleMessage(msg);
    } catch (err) {
      warn(`chat message ${msg.type} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  return () => { unsubscribe(); disposable.dispose(); };
}

async function handleMessage(msg: { type: string; text?: string; id?: string; title?: string; attachments?: Attachment[]; mode?: string; on?: boolean; answer?: { action?: string; content?: Record<string, unknown> } }): Promise<void> {
  const zt = session.zt;
  switch (msg.type) {
    case 'ready':
      if (!session.candidates.length) await refreshAgents();
      else postStateToAll();
      return;
    case 'refreshAgents':
    case 'switchAgent':
      await refreshAgents();
      return;
    case 'chooseAgent': {
      const a = session.candidates.find((c) => agentKey(c) === msg.id);
      if (a) await selectAgent(a);
      return;
    }
    case 'newChat': zt?.startNew(); return;
    case 'switchSession': if (msg.id) await zt?.openSession(msg.id); return;
    case 'syncSessions': await zt?.refreshSessions(); return;
    case 'renameSession': if (msg.id) await zt?.rename(msg.id, (msg.title || '').trim()); return;
    case 'deleteSession': {
      if (!msg.id) return;
      const yes = 'Move to trash';
      const choice = await vscode.window.showWarningMessage('Move this chat to the zip-ties trash?', { modal: true }, yes);
      if (choice === yes) await zt?.trash(msg.id).catch((err: unknown) => void vscode.window.showErrorMessage(String(err instanceof Error ? err.message : err)));
      return;
    }
    case 'stop': zt?.stop(); return;
    case 'artifacts': {
      const sid = msg.id || zt?.snapshot().sessionId;
      const sel = session.selected;
      if (!sid || !sel || !chatExtensionUri) return;
      await openZtArtifacts(chatExtensionUri, sel.serverUrl, sel.serverHost, sid, sel.dep.name);
      return;
    }
    case 'terminal': {
      const sid = msg.id || zt?.snapshot().sessionId;
      const sel = session.selected;
      if (!sid || !sel) return;
      await openZtTerminal(sel.serverUrl, sel.serverHost, sid, sel.dep.name);
      return;
    }
    case 'revokeEditor':
      await zt?.revokeEditor().catch((err: unknown) => void vscode.window.showErrorMessage(`Revoke failed: ${err instanceof Error ? err.message : String(err)}`));
      return;
    case 'send': {
      const text = (msg.text || '').trim();
      if (!text && !(msg.attachments && msg.attachments.length)) return;
      await zt?.send(text, msg.attachments || []).catch((err: unknown) => warn(`zip-ties send: ${err instanceof Error ? err.message : String(err)}`));
      return;
    }
    case 'answerAsk': {
      asks.answer(msg.id, msg.answer);
      return;
    }
    case 'setAsk': {
      const key = session.selected ? agentKey(session.selected) : undefined;
      if (!key) return;
      const sid = zt?.snapshot().sessionId;
      await setBypass('agent', key, msg.mode === 'agent');
      if (sid) await setBypass('session', sid, msg.mode === 'session');
      notifyChatState();
      return;
    }
    case 'shareWorkspace': {
      if (!session.selected || !zt) return;
      await setWorkspaceShared(agentKey(session.selected), msg.on === true);
      notifyChatState();
      await zt.reconnect();
      return;
    }
    default:
      warn(`chatPanel: unknown message type ${msg.type}`);
  }
}

function folderLabel(roots: string[]): string {
  if (roots.length > 1) return `${roots.length} folders`;
  return roots[0]?.split(/[\\/]/).filter(Boolean).pop() ?? '';
}

function postStateToAll(): void {
  session.emitState();
}

function postState(webview: vscode.Webview, panel?: vscode.WebviewPanel): void {
  const zt = session.zt?.snapshot();
  webview.postMessage({
    type: 'state',
    state: {
      selected: session.selected?.dep.name ?? null,
      selectedKey: session.selected ? agentKey(session.selected) : null,
      sub: session.selected ? `${session.selected.dep.entry_id} @ ${session.selected.serverHost}` : '',
      status: zt?.status ?? { kind: session.selected ? 'pending' : 'probing' },
      protocol: 'acp',
      commands: zt?.commands ?? session.commands,
      agents: session.candidates.map((c) => ({
        key: agentKey(c), name: c.dep.name, namespace: c.dep.entry_id, serverHost: c.serverHost,
        chat: canChat(c), phase: c.dep.status,
      })),
      sessions: zt?.sessions ?? [],
      sessionId: zt?.sessionId ?? null,
      workspaceCwds: localRoots(),
      localAvailable: !!session.selected && servesLocalAccess({ serverHost: session.selected.serverHost }),
      localAttached: !!session.selected && isWorkspaceShared(agentKey(session.selected)),
      localFolder: folderLabel(localRoots()),
      bypass: bypassState(),
      messages: zt?.messages ?? [],
      streaming: zt?.streaming ?? false,
      stopping: zt?.stopping ?? false,
      streamingSessionId: zt?.streamingSessionId ?? null,
      readOnly: zt?.readOnly ?? false,
      reconnecting: zt?.reconnecting ?? false,
      banner: zt?.banner ?? null,
      clients: zt?.clients ?? [],
      clientId: zt?.clientId ?? null,
      capabilities: zt?.capabilities ?? null,
      me: zt?.me ?? null,
      groupWork: zt?.groupWork ?? true,
      agentInfo: zt?.agentInfo ?? null,
      usage: zt?.usage ?? null,
      asks: asks.list(),
      surfaces: { artifacts: true, terminal: zt?.terminal ?? false },
      quietSeconds: null,
    },
  });
  if (panel) panel.title = session.selected ? `Agent: ${session.selected.dep.name}` : 'Agent Chat';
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
<script src="${js}"></script>
</body></html>`;
}
