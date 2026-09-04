import * as vscode from 'vscode';
import {
  AgentDeploymentClient,
  AgentDeploymentListClient,
  DevPodClient,
  DevPodListClient,
  WorkspaceClient,
  WorkspaceListClient,
  type AgentDeployment,
  type AgentWorkspace,
  type ChildPod,
  type DevPod,
} from './api.js';
import { findCredential, getServerUrls, type Credential } from './credentials.js';
import { isConnectablePhase } from './core/phase.js';
import { describeError } from './http.js';
import { error as logError, debug, info } from './log.js';

/**
 * Three-category tree:
 *
 *   Server
 *     ├─ Dev Pods         (zipspace-backed; multi-node clusters expand to child pods)
 *     ├─ Agent Workspaces (zipspace-backed; VS Code Remote)
 *     └─ Agent Deployments (terminal-only via pty-bridge)
 *
 * Each leaf carries the context needed to drive its connect action.
 * `contextValue` decides which command icons appear inline (see
 * package.json `view/item/context` rules).
 */

export type ResourceCategory = 'devpods' | 'workspaces' | 'agents';

export interface ServerCachedData {
  url: string;
  devpods: DevPod[];
  devpodsError?: string;
  workspaces: AgentWorkspace[];
  workspacesError?: string;
  agents: AgentDeployment[];
  agentsError?: string;
}

export type TreeNode =
  | ServerItem
  | CategoryItem
  | DevPodItem
  | ChildPodItem
  | AgentWorkspaceItem
  | AgentDeploymentItem;

export class PatapscoRemoteTreeProvider implements vscode.TreeDataProvider<TreeNode> {
  private _onDidChange = new vscode.EventEmitter<TreeNode | undefined>();
  readonly onDidChangeTreeData = this._onDidChange.event;

  /** server host → cached fetch result */
  private byServer = new Map<string, ServerCachedData>();

  refresh(): void {
    this._onDidChange.fire(undefined);
  }

  getTreeItem(element: TreeNode): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: TreeNode): Promise<TreeNode[]> {
    // ── Leaf nodes (no children) ─────────────────────────────────────
    if (element instanceof ChildPodItem) return [];
    if (element instanceof AgentWorkspaceItem) return [];
    if (element instanceof AgentDeploymentItem) return [];

    // ── DevPodItem: cluster → child pods; single-pod → leaf ──────────
    if (element instanceof DevPodItem) {
      if (!element.isCluster) return [];
      const children = element.childPods;
      if (children.length === 0) {
        return [DevPodItem.placeholder('No child pods yet', element.serverUrl, element.serverHost)];
      }
      return children.map(
        (child) => new ChildPodItem(child, element.namespace, element.serverUrl, element.serverHost)
      );
    }

    // ── CategoryItem: list the category's resources for that server ─
    if (element instanceof CategoryItem) {
      const cached = this.byServer.get(element.serverHost);
      if (!cached) return [];
      return this.renderCategory(element.category, cached, element.serverUrl, element.serverHost);
    }

    // ── ServerItem: three category folders ───────────────────────────
    if (element instanceof ServerItem) {
      const cached = this.byServer.get(element.serverHost);
      // Agent deployments are no longer listed here — they live in the Agents
      // panel (the chat dock). This view covers dev pods + agent workspaces.
      return [
        new CategoryItem('devpods', 'Dev Pods', element.serverUrl, element.serverHost, cached?.devpods.length ?? 0, cached?.devpodsError),
        new CategoryItem('workspaces', 'Agent Workspaces', element.serverUrl, element.serverHost, cached?.workspaces.length ?? 0, cached?.workspacesError),
      ];
    }

    // ── Root: fetch all three categories for every server in parallel ─
    const serverUrls = await getServerUrls();
    if (serverUrls.length === 0) {
      return [DevPodItem.placeholder('Add a server credential to get started', '', '')];
    }

    const results = await Promise.allSettled(
      serverUrls.map(async (url) => this.loadServer(url))
    );

    const serverItems: ServerItem[] = [];
    for (const r of results) {
      if (r.status === 'fulfilled') {
        const cached = r.value;
        const host = new URL(cached.url).host;
        this.byServer.set(host, cached);
        const total = cached.devpods.length + cached.workspaces.length;
        const anyError = cached.devpodsError || cached.workspacesError || cached.agentsError;
        serverItems.push(new ServerItem(cached.url, host, total, anyError));
      }
    }

    info(`Loaded ${serverItems.length} server(s), ${[...this.byServer.values()].reduce(
      (n, s) => n + s.devpods.length + s.workspaces.length + s.agents.length, 0,
    )} total resources`);
    return serverItems;
  }

  private renderCategory(
    category: ResourceCategory,
    cached: ServerCachedData,
    serverUrl: string,
    serverHost: string,
  ): TreeNode[] {
    if (category === 'devpods') {
      if (cached.devpodsError) {
        return [DevPodItem.placeholder(`Error: ${cached.devpodsError}`, serverUrl, serverHost)];
      }
      if (cached.devpods.length === 0) {
        return [DevPodItem.placeholder('No dev pods', serverUrl, serverHost)];
      }
      return cached.devpods.map((pod) => new DevPodItem(pod, serverUrl, serverHost));
    }
    if (category === 'workspaces') {
      if (cached.workspacesError) {
        return [DevPodItem.placeholder(`Error: ${cached.workspacesError}`, serverUrl, serverHost)];
      }
      if (cached.workspaces.length === 0) {
        return [DevPodItem.placeholder('No agent workspaces', serverUrl, serverHost)];
      }
      return cached.workspaces.map((w) => new AgentWorkspaceItem(w, serverUrl, serverHost));
    }
    if (cached.agentsError) {
      return [DevPodItem.placeholder(`Error: ${cached.agentsError}`, serverUrl, serverHost)];
    }
    if (cached.agents.length === 0) {
      return [DevPodItem.placeholder('No agent deployments', serverUrl, serverHost)];
    }
    return cached.agents.map((d) => new AgentDeploymentItem(d, serverUrl, serverHost));
  }

  private async loadServer(url: string): Promise<ServerCachedData> {
    const cred = await findCredential(url);
    const host = new URL(url).host;
    if (!cred) {
      debug(`No valid credential for ${host}; rendering empty categories`);
      return {
        url,
        devpods: [], devpodsError: 'No credential',
        workspaces: [], workspacesError: 'No credential',
        agents: [], agentsError: 'No credential',
      };
    }

    const ns = vscode.workspace.getConfiguration('patapscoRemote').get<string>('defaultNamespace') || undefined;
    debug(`Fetching resources from ${host} (ns=${ns ?? '(all)'})`);

    const devpodList = new DevPodListClient(url, cred);
    const workspaceList = new WorkspaceListClient(url, cred);
    const agentList = new AgentDeploymentListClient(url, cred);

    const [devpodsR, workspacesR, agentsR] = await Promise.allSettled([
      devpodList.list(ns),
      workspaceList.list(),
      agentList.list(),
    ]);

    const out: ServerCachedData = { url, devpods: [], workspaces: [], agents: [] };
    if (devpodsR.status === 'fulfilled') {
      out.devpods = devpodsR.value;
    } else {
      const err = describeError(devpodsR.reason);
      logError(`Failed to fetch dev pods from ${host}`, devpodsR.reason);
      out.devpodsError = err;
    }
    if (workspacesR.status === 'fulfilled') {
      out.workspaces = workspacesR.value;
    } else {
      const err = describeError(workspacesR.reason);
      logError(`Failed to fetch agent workspaces from ${host}`, workspacesR.reason);
      out.workspacesError = err;
    }
    if (agentsR.status === 'fulfilled') {
      out.agents = agentsR.value;
    } else {
      const err = describeError(agentsR.reason);
      logError(`Failed to fetch agent deployments from ${host}`, agentsR.reason);
      out.agentsError = err;
    }
    return out;
  }

  // ── Cross-server helpers used by command palette pickers ──────────

  getAllDevPods(): { pod: DevPod; serverUrl: string; serverHost: string }[] {
    const out: { pod: DevPod; serverUrl: string; serverHost: string }[] = [];
    for (const [host, cached] of this.byServer) {
      for (const pod of cached.devpods) {
        out.push({ pod, serverUrl: cached.url, serverHost: host });
      }
    }
    return out;
  }

  getAllWorkspaces(): { workspace: AgentWorkspace; serverUrl: string; serverHost: string }[] {
    const out: { workspace: AgentWorkspace; serverUrl: string; serverHost: string }[] = [];
    for (const [host, cached] of this.byServer) {
      for (const ws of cached.workspaces) {
        out.push({ workspace: ws, serverUrl: cached.url, serverHost: host });
      }
    }
    return out;
  }

  getAllAgents(): { agent: AgentDeployment; serverUrl: string; serverHost: string }[] {
    const out: { agent: AgentDeployment; serverUrl: string; serverHost: string }[] = [];
    for (const [host, cached] of this.byServer) {
      for (const ag of cached.agents) {
        out.push({ agent: ag, serverUrl: cached.url, serverHost: host });
      }
    }
    return out;
  }

  async getDevPodClient(serverUrl: string, podName: string, namespace: string): Promise<DevPodClient | undefined> {
    const cred = await findCredential(serverUrl);
    return cred ? new DevPodClient(serverUrl, cred, podName, namespace) : undefined;
  }

  async getWorkspaceClient(serverUrl: string, sessionID: string, name: string): Promise<WorkspaceClient | undefined> {
    const cred = await findCredential(serverUrl);
    return cred ? new WorkspaceClient(serverUrl, cred, sessionID, name) : undefined;
  }

  async getAgentClient(serverUrl: string, namespace: string, name: string): Promise<AgentDeploymentClient | undefined> {
    const cred = await findCredential(serverUrl);
    return cred ? new AgentDeploymentClient(serverUrl, cred, namespace, name) : undefined;
  }

  /** For backwards compatibility with extension.ts wiring that takes raw credentials. */
  async getCredential(serverUrl: string): Promise<Credential | undefined> {
    return findCredential(serverUrl);
  }
}

// ──────────────────────────────────────────────────────────────────────
// Tree item classes
// ──────────────────────────────────────────────────────────────────────

export class ServerItem extends vscode.TreeItem {
  constructor(
    public readonly serverUrl: string,
    public readonly serverHost: string,
    total: number,
    error?: string,
  ) {
    super(serverHost, vscode.TreeItemCollapsibleState.Expanded);
    this.contextValue = 'server';
    this.description = error ? `error: ${error}` : `${total} resource${total === 1 ? '' : 's'}`;
    this.iconPath = new vscode.ThemeIcon(error ? 'server' : 'server-environment');
    if (error) {
      this.tooltip = `${serverHost}\n${error}`;
    }
  }
}

export class CategoryItem extends vscode.TreeItem {
  constructor(
    public readonly category: ResourceCategory,
    label: string,
    public readonly serverUrl: string,
    public readonly serverHost: string,
    count: number,
    error?: string,
  ) {
    super(label, vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = `category-${category}`;
    if (error) {
      this.description = `error: ${error}`;
    } else {
      this.description = `${count} item${count === 1 ? '' : 's'}`;
    }
    this.iconPath = new vscode.ThemeIcon(categoryIcon(category));
  }
}

function categoryIcon(category: ResourceCategory): string {
  switch (category) {
    case 'devpods':
      return 'vm';
    case 'workspaces':
      return 'window';
    case 'agents':
      return 'hubot';
  }
}

export class DevPodItem extends vscode.TreeItem {
  public readonly isCluster: boolean;
  public readonly childPods: ChildPod[];
  public readonly podName: string;
  public readonly namespace: string;
  public readonly phase: string;

  constructor(
    pod: DevPod,
    public readonly serverUrl: string,
    public readonly serverHost: string,
  ) {
    // Cluster = multi-node OR explicit dev-gpu-cluster mode AND has actual
    // child pods. Single-pod zipspaces (the upcoming non-LWS shape) carry
    // node_count=1 and an empty child_pods list — they render as leaves.
    const hasChildren = (pod.child_pods || []).length > 0;
    const isCluster = hasChildren;
    super(
      pod.name,
      hasChildren ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None
    );

    this.isCluster = isCluster;
    this.childPods = pod.child_pods || [];
    this.podName = pod.name;
    this.namespace = pod.namespace;
    this.phase = pod.phase || 'unknown';

    const lowerPhase = this.phase.toLowerCase();
    this.contextValue = `devpod-${phaseContextSuffix(lowerPhase)}`;

    if (isCluster) {
      const childCount = this.childPods.length;
      const scaleInfo = pod.node_count ? `${pod.node_count}N×${pod.gpus_per_node ?? 0}G` : '';
      this.description = `${pod.namespace} - ${this.phase}${scaleInfo ? ` (${scaleInfo})` : ''}${childCount > 0 ? ` · ${childCount} pods` : ''}`;
      this.iconPath = new vscode.ThemeIcon('server-process', phaseColor(lowerPhase));
      this.tooltip = buildDevPodTooltip(pod, 'GPU Cluster');
    } else {
      this.description = `${pod.namespace} - ${this.phase}`;
      this.tooltip = buildDevPodTooltip(pod);
      this.iconPath = leafIcon(lowerPhase);
    }
  }

  static placeholder(message: string, serverUrl: string, serverHost: string): DevPodItem {
    const fakePod: DevPod = { name: message, namespace: '', phase: 'none' };
    const item = new DevPodItem(fakePod, serverUrl, serverHost);
    item.contextValue = undefined;
    item.iconPath = new vscode.ThemeIcon('info');
    item.description = undefined;
    return item;
  }
}

function buildDevPodTooltip(pod: DevPod, label?: string): vscode.MarkdownString {
  const lines: string[] = [];
  lines.push(`**${label || 'Dev Pod'}:** ${pod.name}`);
  lines.push(`- **Status:** ${pod.phase}`);
  lines.push(`- **Namespace:** ${pod.namespace}`);
  if (pod.pod_ip) lines.push(`- **Pod IP:** ${pod.pod_ip}`);
  if (pod.owner) lines.push(`- **Owner:** ${pod.owner}`);
  if (pod.runtime_mode) lines.push(`- **Mode:** ${pod.runtime_mode}`);
  if (pod.node_count) lines.push(`- **Scale:** ${pod.node_count}N × ${pod.gpus_per_node ?? 0}G`);
  if (pod.phase && isConnectablePhase(pod.phase)) {
    lines.push('\n_Click to connect_');
  }
  const md = new vscode.MarkdownString(lines.join('\n'));
  md.supportThemeIcons = true;
  return md;
}

/** A child pod inside a GPU cluster — connects to that specific worker. */
export class ChildPodItem extends vscode.TreeItem {
  public readonly podName: string;
  public readonly namespace: string;
  public readonly phase: string;
  public readonly serverUrl: string;
  public readonly serverHost: string;

  constructor(
    child: ChildPod,
    namespace: string,
    serverUrl: string,
    serverHost: string,
  ) {
    super(child.name, vscode.TreeItemCollapsibleState.None);
    this.podName = child.name;
    this.namespace = namespace;
    this.phase = child.phase;
    this.serverUrl = serverUrl;
    this.serverHost = serverHost;

    const lowerPhase = child.phase.toLowerCase();
    const isLeader = child.role === 'leader';
    this.contextValue = `devpod-${phaseContextSuffix(lowerPhase)}`;
    this.description = `${child.phase}${isLeader ? ' · leader' : ''}`;

    const tooltipLines: string[] = [];
    tooltipLines.push(`**${isLeader ? 'Leader' : 'Worker'}:** ${child.name}`);
    tooltipLines.push(`- **Status:** ${child.phase}`);
    if (child.pod_ip) tooltipLines.push(`- **Pod IP:** ${child.pod_ip}`);
    if (child.role) tooltipLines.push(`- **Role:** ${child.role}`);

    if (isConnectablePhase(lowerPhase)) {
      this.iconPath = new vscode.ThemeIcon(
        isLeader ? 'star-full' : 'circle-filled',
        new vscode.ThemeColor('testing.iconPassed')
      );
      tooltipLines.push('\n_Click to connect_');
    } else {
      this.iconPath = leafIcon(lowerPhase);
    }

    const md = new vscode.MarkdownString(tooltipLines.join('\n'));
    md.supportThemeIcons = true;
    this.tooltip = md;
  }
}

export class AgentWorkspaceItem extends vscode.TreeItem {
  public readonly sessionID: string;
  public readonly workspaceName: string;
  public readonly namespace: string;
  public readonly phase: string;

  constructor(
    ws: AgentWorkspace,
    public readonly serverUrl: string,
    public readonly serverHost: string,
  ) {
    super(ws.name, vscode.TreeItemCollapsibleState.None);
    this.sessionID = ws.session_id;
    this.workspaceName = ws.name;
    this.namespace = ws.namespace || 'default';
    this.phase = ws.phase || ws.status || 'unknown';

    const lowerPhase = this.phase.toLowerCase();
    this.contextValue = `workspace-${phaseContextSuffix(lowerPhase)}`;
    this.description = `${ws.session_id} - ${this.phase}`;

    this.iconPath = leafIcon(lowerPhase);

    const lines: string[] = [];
    lines.push(`**Agent Workspace:** ${ws.name}`);
    lines.push(`- **Session:** ${ws.session_id}`);
    lines.push(`- **Status:** ${this.phase}`);
    if (ws.namespace) lines.push(`- **Namespace:** ${ws.namespace}`);
    if (ws.image) lines.push(`- **Image:** ${ws.image}`);
    if (ws.createdByDisplayName || ws.createdBy) lines.push(`- **Owner:** ${ws.createdByDisplayName || ws.createdBy}`);
    if (isConnectablePhase(lowerPhase)) lines.push('\n_Click to connect (VS Code Remote)_');
    const md = new vscode.MarkdownString(lines.join('\n'));
    md.supportThemeIcons = true;
    this.tooltip = md;
  }
}

export class AgentDeploymentItem extends vscode.TreeItem {
  public readonly deploymentName: string;
  public readonly namespace: string;
  public readonly phase: string;
  public readonly terminalEnabled: boolean;
  public readonly terminalDisabledReason?: string;
  /** Chat-capable iff the deployment declares ACP, the only protocol this client chats. */
  public readonly chatEnabled: boolean;

  constructor(
    public readonly agent: AgentDeployment,
    public readonly serverUrl: string,
    public readonly serverHost: string,
  ) {
    super(agent.name, vscode.TreeItemCollapsibleState.None);
    this.deploymentName = agent.name;
    this.namespace = agent.namespace;
    this.phase = agent.phase || agent.status || 'unknown';
    this.chatEnabled = !!agent.acp;
    // A chat agent's pty is a shell on a pod whose only intended surface is the
    // protocol, so it is never offered. See docs/acp.md.
    this.terminalEnabled = !this.chatEnabled && agent.terminal_enabled !== false;
    this.terminalDisabledReason = agent.terminal_disabled_reason;

    const lowerPhase = this.phase.toLowerCase();
    // package.json's `when` regexes match these suffixes to show each action.
    this.contextValue = `agent-${phaseContextSuffix(lowerPhase)}`
      + (this.chatEnabled ? '-chat' : '')
      + (this.terminalEnabled ? '-terminal' : '');
    this.description = `${agent.namespace} - ${this.phase}`;

    this.iconPath = leafIcon(lowerPhase);

    const lines: string[] = [];
    lines.push(`**Agent Deployment:** ${agent.name}`);
    lines.push(`- **Status:** ${this.phase}`);
    lines.push(`- **Namespace:** ${agent.namespace}`);
    if (agent.runtime) lines.push(`- **Runtime:** ${agent.runtime}`);
    if (agent.createdByDisplayName || agent.createdBy) {
      lines.push(`- **Owner:** ${agent.createdByDisplayName || agent.createdBy}`);
    }
    if (this.chatEnabled && isConnectablePhase(lowerPhase)) {
      lines.push('\n_Open Agent Chat (ACP)_');
    } else if (this.terminalEnabled && isConnectablePhase(lowerPhase)) {
      lines.push('\n_Open Terminal (pty-bridge)_');
    } else if (!this.terminalEnabled) {
      lines.push(`\n_Terminal disabled${this.terminalDisabledReason ? `: ${this.terminalDisabledReason}` : ''}_`);
    }
    const md = new vscode.MarkdownString(lines.join('\n'));
    md.supportThemeIcons = true;
    this.tooltip = md;
  }
}

// ──────────────────────────────────────────────────────────────────────
// Icon helpers
// ──────────────────────────────────────────────────────────────────────

/**
 * FIXME(operator): temporary paper-over. The agents operator currently leaves
 * some deployments stuck reporting `Creating` (and occasionally never advances
 * workspaces past an intermediate phase). Because the package.json
 * `view/item/context` menus gate the Connect / Open Terminal buttons on the
 * `*-running` contextValue token, a stuck phase hides those actions entirely —
 * even though the resource is often actually reachable.
 *
 * While that's true we force every item to the connectable token so the action
 * buttons are always available. The status text and icon still reflect the real
 * phase (see `leafIcon` / the description), so a not-yet-ready resource is still
 * visibly not-ready — connecting to it may just fail until it settles.
 *
 * Revert by flipping this flag to `false` once the operator reports phases
 * reliably; the `else` branch below is the correct long-term behavior.
 */
const ALWAYS_SHOW_CONNECT: boolean = true;

/** Map a raw phase to its contextValue suffix, collapsing connectable phases to `running`. */
function phaseContextSuffix(lowerPhase: string): string {
  if (ALWAYS_SHOW_CONNECT) {
    return 'running';
  }
  return isConnectablePhase(lowerPhase) ? 'running' : lowerPhase;
}

function phaseColor(phase: string): vscode.ThemeColor | undefined {
  switch (phase) {
    case 'running':
    case 'ready':
      return new vscode.ThemeColor('testing.iconPassed');
    case 'pending':
    case 'creating':
    case 'deploying':
      return new vscode.ThemeColor('testing.iconQueued');
    default:
      return new vscode.ThemeColor('testing.iconFailed');
  }
}

function leafIcon(phase: string): vscode.ThemeIcon {
  if (isConnectablePhase(phase)) {
    return new vscode.ThemeIcon('circle-filled', new vscode.ThemeColor('testing.iconPassed'));
  }
  switch (phase) {
    case 'pending':
    case 'creating':
    case 'deploying':
      return new vscode.ThemeIcon('loading~spin');
    default:
      return new vscode.ThemeIcon('circle-filled', new vscode.ThemeColor('testing.iconFailed'));
  }
}
