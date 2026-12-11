import * as vscode from 'vscode';
import { PatapscoRemoteResolver, prefetchServerBundleForCurrentCommit, devPodAuthority, workspaceAuthority } from './resolver.js';
import {
  PatapscoRemoteTreeProvider,
  ServerItem,
  CategoryItem,
  DevPodItem,
  ChildPodItem,
  AgentWorkspaceItem,
  ZtAgentItem,
  ZtChatItem,
  ZtCollabItem,
  ZtGroupItem,
  type TreeNode,
} from './tree.js';
import { openGroupPanel } from './zipties/groupPanel.js';
import { registerSharedApps } from './zipties/sharedApps.js';
import { sessionTitle } from './zipties/api.js';
import { getServerUrls, initCredentialStore, findCredential, findCredentialByHost } from './credentials.js';
import { DevPodClient, WorkspaceClient } from './api.js';
import { SettingsViewProvider } from './settingsView.js';
import { info, warn, debug } from './log.js';
import { initLog } from './vscode/adapters/outputChannelLog.js';
import { initLocalConsent, resetAgentPermissions } from './vscode/adapters/localConsent.js';
import { initWorkspaceExtension } from './vscode/adapters/workspaceExtension.js';
import { applyResolverPlan, resolverPlan, showDiagnostics } from './proposedApi.js';
import { AgentChatViewProvider, newZtChat, openAgentChatTab, openZtAgentTerminal, openZtArtifacts, openZtChat, openZtTerminal, openZtThread } from './chatPanel.js';
import { ProjectsTreeProvider, projectDocumentProvider } from './zipties/projects.js';
import { activeHost, retryBackend, startBackend } from './backend/host.js';

let statusBarItem: vscode.StatusBarItem;

export function activate(context: vscode.ExtensionContext): void {
  initLocalConsent(context.workspaceState);
  const logChannel = initLog();
  context.subscriptions.push(logChannel);
  initWorkspaceExtension(context);
  info('Activating Patapsco Remote extension');

  initCredentialStore(context);
  startBackend(context);

  const plan = resolverPlan();
  if (plan === 'register') {
    try {
      const resolver = new PatapscoRemoteResolver(context);
      context.subscriptions.push(
        vscode.workspace.registerRemoteAuthorityResolver('patapsco-remote', resolver)
      );
      info('Remote authority resolver registered');
      void prefetchServerBundleForCurrentCommit().catch((err: unknown) => {
        warn(`Server bundle prefetch failed: ${err instanceof Error ? err.message : String(err)}`);
      });
    } catch (err) {
      info(`Resolver registration rejected: ${err instanceof Error ? err.message : err}`);
      void applyResolverPlan(resolverPlan({ resolverUsable: false }));
    }
  } else {
    void applyResolverPlan(plan);
  }

  const treeProvider = new PatapscoRemoteTreeProvider();
  context.subscriptions.push(treeProvider);
  void registerTreeViewWhenReady(context, treeProvider);
  registerSharedApps(context, () => treeProvider.refresh());

  const projectsProvider = new ProjectsTreeProvider();
  context.subscriptions.push(projectsProvider, projectDocumentProvider());
  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('patapscoRemote.projects', projectsProvider),
    vscode.commands.registerCommand('patapscoRemote.projects.refresh', () => projectsProvider.refresh()),
  );

  const settingsProvider = new SettingsViewProvider(context.extensionUri, treeProvider, vscode.Uri.joinPath(context.globalStorageUri, 'certs').fsPath);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      SettingsViewProvider.viewType,
      settingsProvider,
      { webviewOptions: { retainContextWhenHidden: true } },
    )
  );
  debug('Settings webview registered');

  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBarItem.command = 'patapscoRemote.connect';
  void updateStatusBar();
  context.subscriptions.push(statusBarItem);

  context.subscriptions.push(
    vscode.commands.registerCommand('patapscoRemote.resetAgentPermissions', async () => {
      const cleared = await resetAgentPermissions();
      void vscode.window.showInformationMessage(cleared
        ? `Cleared ${cleared} remembered local-access decision${cleared === 1 ? '' : 's'}, bypasses included. Agents will ask again.`
        : 'No remembered local-access decisions. Agents will ask on their next request.');
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('patapscoRemote.diagnostics', () => showDiagnostics())
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('patapscoRemote.refresh', () => {
      info('Refreshing resource list');
      treeProvider.refresh();
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('patapscoRemote.setServer', async () => {
      const current = vscode.workspace.getConfiguration('patapscoRemote').get<string>('serverUrl') || '';
      const url = await vscode.window.showInputBox({
        prompt: 'Enter the Patapsco AI Platform server URL',
        placeHolder: 'https://platform.example.com',
        value: current,
      });
      if (url !== undefined) {
        await vscode.workspace
          .getConfiguration('patapscoRemote')
          .update('serverUrl', url, vscode.ConfigurationTarget.Global);
        info(`Default server URL set to ${url}`);
        treeProvider.refresh();
        void updateStatusBar();
      }
    })
  );

  const connectImpl = async (item: TreeNode | undefined, forceNewWindow: boolean) => {
    if (!item || item instanceof ServerItem || item instanceof CategoryItem) {
      await promptAndConnect(treeProvider, forceNewWindow);
      return;
    }
    if (item instanceof DevPodItem || item instanceof ChildPodItem) {
      if (!item.podName || !item.namespace || !item.serverHost) return;
      const authority = devPodAuthority(item.podName, item.namespace, item.serverHost);
      info(`Connecting to dev pod ${item.podName} in ${item.namespace} on ${item.serverHost}`);
      const folder = await pickRemoteFolder(item.serverUrl, item.serverHost, (cred) => new DevPodClient(item.serverUrl, cred, item.podName, item.namespace));
      const uri = vscode.Uri.parse(`vscode-remote://patapsco-remote+${authority}${folder}`);
      await vscode.commands.executeCommand('vscode.openFolder', uri, { forceNewWindow });
      return;
    }
    if (item instanceof AgentWorkspaceItem) {
      const authority = workspaceAuthority(item.sessionID, item.workspaceName, item.serverHost);
      info(`Connecting to agent workspace ${item.sessionID}:${item.workspaceName} on ${item.serverHost}`);
      const folder = await pickRemoteFolder(item.serverUrl, item.serverHost, (cred) => new WorkspaceClient(item.serverUrl, cred, item.sessionID, item.workspaceName));
      const uri = vscode.Uri.parse(`vscode-remote://patapsco-remote+${authority}${folder}`);
      await vscode.commands.executeCommand('vscode.openFolder', uri, { forceNewWindow });
      return;
    }
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('patapscoRemote.connect', (item?: TreeNode) => connectImpl(item, false))
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('patapscoRemote.connectNewWindow', (item?: TreeNode) => connectImpl(item, true))
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('patapscoRemote.create', async (serverItem?: ServerItem | CategoryItem) => {
      const serverUrl = (serverItem instanceof ServerItem || serverItem instanceof CategoryItem)
        ? serverItem.serverUrl
        : await pickServer();
      if (!serverUrl) {
        vscode.window.showErrorMessage('Configure a server credential first.');
        return;
      }
      const createUrl = serverUrl.replace(/\/+$/, '') + '/#devpods-list/create-dev-pod';
      info(`Opening create form: ${createUrl}`);
      vscode.env.openExternal(vscode.Uri.parse(createUrl));
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('patapscoRemote.manage', async (serverItem?: ServerItem) => {
      const serverUrl = serverItem instanceof ServerItem ? serverItem.serverUrl : await pickServer();
      if (!serverUrl) {
        vscode.window.showErrorMessage('Configure a server credential first.');
        return;
      }
      const manageUrl = serverUrl.replace(/\/+$/, '') + '/#devpods-list';
      info(`Opening manage page: ${manageUrl}`);
      vscode.env.openExternal(vscode.Uri.parse(manageUrl));
    })
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('patapscoRemote')) {
        debug('Configuration changed, refreshing');
        treeProvider.refresh();
        void updateStatusBar();
      }
    })
  );

  const chatProvider = new AgentChatViewProvider(context.extensionUri);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(AgentChatViewProvider.dockViewType, chatProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    })
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('patapscoRemote.openAgentChat', () => openAgentChatTab(context.extensionUri))
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('patapscoRemote.refreshAgentChat', () => (activeHost() ? treeProvider.refresh() : retryBackend()))
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('patapscoRemote.zt.openThread', (item?: ZtAgentItem) => {
      if (item instanceof ZtAgentItem) return openZtThread(item.serverUrl, item.agent);
    }),
    vscode.commands.registerCommand('patapscoRemote.zt.newChat', (item?: ZtAgentItem) => {
      if (item instanceof ZtAgentItem) return newZtChat(item.serverUrl, item.agent);
    }),
    vscode.commands.registerCommand('patapscoRemote.zt.openChat', (item?: ZtChatItem) => {
      if (!(item instanceof ZtChatItem)) return;
      const dep = item.agent ?? { id: item.chat.target?.deployment_id || '', name: item.chat.target?.agent || 'agent', entry_id: '', status: 'gone' };
      return openZtChat(item.serverUrl, dep, item.chat.id);
    }),
    vscode.commands.registerCommand('patapscoRemote.zt.openGroup', (item?: ZtGroupItem | ZtCollabItem) => {
      if (item instanceof ZtGroupItem) {
        const g = item.group;
        return g.parent_id
          ? openGroupPanel(context.extensionUri, item.serverUrl, item.serverHost, g.parent_id, undefined, g.id)
          : openGroupPanel(context.extensionUri, item.serverUrl, item.serverHost, g.id, g.name);
      }
      if (item instanceof ZtCollabItem && item.roomId) return openGroupPanel(context.extensionUri, item.serverUrl, item.serverHost, item.roomId, item.collab.name || undefined);
    }),
    vscode.commands.registerCommand('patapscoRemote.zt.artifacts', (item?: ZtChatItem) => {
      if (item instanceof ZtChatItem) return openZtArtifacts(context.extensionUri, item.serverUrl, item.serverHost, item.chat.id, sessionTitle(item.chat));
    }),
    vscode.commands.registerCommand('patapscoRemote.zt.terminal', (item?: ZtChatItem) => {
      if (item instanceof ZtChatItem) return openZtTerminal(item.serverUrl, item.serverHost, item.chat.id, item.agent?.name || item.chat.target?.agent || 'agent');
    }),
    vscode.commands.registerCommand('patapscoRemote.zt.agentTerminal', (item?: ZtAgentItem) => {
      if (item instanceof ZtAgentItem) return openZtAgentTerminal(item.serverUrl, item.serverHost, item.agent);
    }),
  );

  const pollSeconds = vscode.workspace.getConfiguration('patapscoRemote').get<number>('statusPollSeconds', 10);
  if (pollSeconds && pollSeconds > 0) {
    const timer = setInterval(() => {
      void treeProvider.poll();
    }, pollSeconds * 1000);
    context.subscriptions.push({ dispose: () => clearInterval(timer) });
    debug(`Status polling every ${pollSeconds}s`);
  }

  info('Patapsco Remote extension activated');
}

const FOLDER_CANDIDATES = ['/workspace', '/workspaces', '/work', '/code', '/src', '$HOME'];
async function registerTreeViewWhenReady(
  context: vscode.ExtensionContext,
  treeProvider: PatapscoRemoteTreeProvider,
): Promise<void> {
  const viewId = 'patapscoRemote.list';
  const focusCommand = `${viewId}.focus`;
  for (let attempt = 0; attempt < 100; attempt++) {
    const commands = await vscode.commands.getCommands(true);
    if (commands.includes(focusCommand)) {
      context.subscriptions.push(vscode.window.registerTreeDataProvider(viewId, treeProvider));
      debug(`Tree view registered (after ${attempt} poll${attempt === 1 ? '' : 's'})`);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  warn(`View ${viewId} never registered; skipping tree data provider binding`);
}

async function pickRemoteFolder(
  serverUrl: string,
  serverHost: string,
  makeClient: (cred: import('./credentials.js').Credential) => DevPodClient | WorkspaceClient,
): Promise<string> {
  const FALLBACK = '/workspace';
  try {
    const cred = (await findCredentialByHost(serverHost)) ?? (await findCredential(serverUrl));
    if (!cred) return FALLBACK;
    const outcome = await makeClient(cred).probeWritable(FOLDER_CANDIDATES);
    if (!outcome) return FALLBACK;
    for (const cand of FOLDER_CANDIDATES) {
      const r = outcome.results.find((x) => x.path === cand && x.writable && x.exists !== false);
      if (!r) continue;
      if (cand === '$HOME') { if (r.resolved) return r.resolved; continue; }
      return r.resolved || cand;
    }
    return FALLBACK;
  } catch (err) {
    debug(`pickRemoteFolder failed, using ${FALLBACK}: ${err instanceof Error ? err.message : String(err)}`);
    return FALLBACK;
  }
}

async function promptAndConnect(treeProvider: PatapscoRemoteTreeProvider, forceNewWindow: boolean): Promise<void> {
  const items: Array<{ label: string; description: string; pick: () => Promise<void> }> = [];

  for (const { pod, serverUrl, serverHost } of treeProvider.getAllDevPods()) {
    if ((pod.phase || '').toLowerCase() !== 'running') continue;
    items.push({
      label: `$(vm) ${pod.name}`,
      description: `Dev Pod · ${pod.namespace} @ ${serverHost}`,
      pick: async () => {
        const authority = devPodAuthority(pod.name, pod.namespace, serverHost);
        const uri = vscode.Uri.parse(`vscode-remote://patapsco-remote+${authority}/workspace`);
        void serverUrl; // serverHost is what's load-bearing for the authority
        await vscode.commands.executeCommand('vscode.openFolder', uri, { forceNewWindow });
      },
    });
  }
  for (const { workspace, serverUrl, serverHost } of treeProvider.getAllWorkspaces()) {
    const phase = (workspace.phase || workspace.status || '').toLowerCase();
    if (phase && phase !== 'running') continue;
    items.push({
      label: `$(window) ${workspace.name}`,
      description: `Workspace · ${workspace.session_id} @ ${serverHost}`,
      pick: async () => {
        const authority = workspaceAuthority(workspace.session_id, workspace.name, serverHost);
        const uri = vscode.Uri.parse(`vscode-remote://patapsco-remote+${authority}/workspace`);
        void serverUrl;
        await vscode.commands.executeCommand('vscode.openFolder', uri, { forceNewWindow });
      },
    });
  }

  if (items.length === 0) {
    vscode.window.showWarningMessage('No running dev pods or agent workspaces found.');
    return;
  }
  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: 'Select a resource to connect to',
    matchOnDescription: true,
  });
  if (picked) await picked.pick();
}

async function pickServer(): Promise<string | undefined> {
  const servers = await getServerUrls();
  if (servers.length === 0) return undefined;
  if (servers.length === 1) return servers[0];
  const picked = await vscode.window.showQuickPick(
    servers.map((s) => ({ label: new URL(s).host, description: s, url: s })),
    { placeHolder: 'Select a server' }
  );
  return picked?.url;
}

async function updateStatusBar(): Promise<void> {
  const servers = await getServerUrls();
  if (servers.length === 1) {
    const host = new URL(servers[0]).host;
    statusBarItem.text = `$(remote) ${host}`;
    statusBarItem.tooltip = `Patapsco Remote: ${servers[0]}`;
    statusBarItem.show();
  } else if (servers.length > 1) {
    statusBarItem.text = `$(remote) ${servers.length} servers`;
    statusBarItem.tooltip = servers.map((s) => new URL(s).host).join('\n');
    statusBarItem.show();
  } else {
    statusBarItem.hide();
  }
}

export function deactivate(): void {
  info('Patapsco Remote extension deactivated');
}
