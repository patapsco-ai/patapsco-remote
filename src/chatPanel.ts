import * as vscode from 'vscode';
import type { ZtDeployment } from './zipties/api.js';
import { showArtifacts } from './zipties/artifactsPanel.js';
import { reachZipTies } from './zipties/resolve.js';
import { hostProblem } from './zipties/hostTransport.js';
import { openAgentTerminal } from './zipties/terminal.js';
import { warn } from './log.js';
import { activeHost, hostReady, onHostReady, retryBackend } from './backend/host.js';

let chatExtensionUri: vscode.Uri | undefined;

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

/** The tree's chat actions, run by the zip-ties-client host when it serves this window. */
async function hostCommand(op: string, serverUrl: string, dep: ZtDeployment, sessionId?: string): Promise<void> {
  revealChat();
  const host = await hostReady();
  if (!host) { void vscode.window.showErrorMessage(`${dep.name}: zip-ties-client is not running${hostProblem() ? ` (${hostProblem()})` : ''}.`); return; }
  await host.request('chat/command', { op, server: serverUrl, deployment: dep.id, ...(sessionId ? { sessionId } : {}) })
    .catch((err: unknown) => void vscode.window.showErrorMessage(`${dep.name}: ${err instanceof Error ? err.message : String(err)}`));
}

export function openZtThread(serverUrl: string, dep: ZtDeployment): Promise<void> {
  return hostCommand('open-thread', serverUrl, dep);
}

export function newZtChat(serverUrl: string, dep: ZtDeployment): Promise<void> {
  return hostCommand('new-chat', serverUrl, dep);
}

export function openZtChat(serverUrl: string, dep: ZtDeployment, sessionId: string): Promise<void> {
  return hostCommand('open-chat', serverUrl, dep, sessionId);
}

export async function openZtArtifacts(
  extensionUri: vscode.Uri,
  serverUrl: string,
  serverHost: string,
  sessionId: string,
  title?: string,
  artifactId?: string,
): Promise<void> {
  const { client, reason } = await reachZipTies(serverUrl);
  if (!client) {
    void vscode.window.showWarningMessage(`zip-ties is not reachable on ${serverHost}${reason ? `: ${reason}` : ''}.`);
    return;
  }
  await showArtifacts(extensionUri, client, sessionId, title, artifactId);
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
    'Agent Chat',
    vscode.ViewColumn.Active,
    { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [extensionUri] },
  );
  panel.webview.html = chatHtml(panel.webview, extensionUri);
  const cleanup = bindWebview(panel.webview, panel);
  panel.onDidDispose(cleanup);
}

let panels = 0;

function stoppedState(why: string): Record<string, unknown> {
  return {
    selected: null, selectedKey: null, sub: '', status: { kind: 'unreachable', detail: `zip-ties-client is not running: ${why}` },
    protocol: 'acp', commands: [], agents: [], sessions: [], sessionId: null, workspaceCwds: [], localAvailable: false,
    localAttached: false, workspaceOffer: null, tabs: [], localFolder: '', bypass: {}, messages: [], moreBefore: false,
    loadingEarlier: false, streaming: false, stopping: false, streamingSessionId: null, readOnly: true, reconnecting: false,
    banner: null, clients: [], clientId: null, capabilities: null, me: null, groupWork: true, agentInfo: null, usage: null,
    queue: [], asks: [], surfaces: { artifacts: false, terminal: false }, quietSeconds: null,
  };
}

/** docs/zip-ties-client-backend.md "Chat": the panel's messages go to the host verbatim, and what it sends back to the panel. */
function bindWebview(webview: vscode.Webview, panel?: vscode.WebviewPanel): () => void {
  const id = `${process.pid}-${++panels}-${Date.now().toString(36)}`;
  const stops: Array<() => void> = [];
  const heard = new WeakSet<object>();
  let disposed = false;
  // every (re)connection: the host forgot this panel, and the panel asks for a full state again
  stops.push(onHostReady((host) => {
    if (disposed) return;
    if (!heard.has(host)) {
      heard.add(host);
      stops.push(host.on('chat/out', (p) => {
        const { panel: to, out } = (p ?? {}) as { panel?: string; out?: { type?: string; state?: { selected?: string | null } } };
        if (to !== id || !out) return;
        if (panel && out.type === 'state') panel.title = out.state?.selected ? `Agent: ${out.state.selected}` : 'Agent Chat';
        void webview.postMessage(out);
      }));
    }
    void host.request('chat/attach', { panel: id })
      .then(() => host.request('chat/message', { panel: id, msg: { type: 'resync' } }))
      .catch((err: unknown) => warn(`chat/attach: ${err instanceof Error ? err.message : String(err)}`));
  }));
  const sub = webview.onDidReceiveMessage(async (msg: { type?: string }) => {
    if (disposed) return;
    const host = await hostReady();
    if (host) {
      await host.request('chat/message', { panel: id, msg }).catch((err: unknown) => warn(`chat message: ${err instanceof Error ? err.message : String(err)}`));
      return;
    }
    if (msg?.type === 'refreshAgents' || msg?.type === 'switchAgent') void retryBackend();
    void webview.postMessage({ type: 'state', state: stoppedState(hostProblem() ?? 'it did not start') });
  });
  return () => {
    disposed = true;
    sub.dispose();
    for (const stop of stops) stop();
    void activeHost()?.request('chat/detach', { panel: id }).catch(() => undefined);
  };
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
<script src="${uri('assets', 'chat', 'wire.js')}"></script>
<script src="${js}"></script>
</body></html>`;
}
