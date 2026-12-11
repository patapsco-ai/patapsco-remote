import * as vscode from 'vscode';
import {
  DevPodClient,
  DevPodListClient,
  WorkspaceClient,
  WorkspaceListClient,
  type AgentWorkspace,
  type ChildPod,
  type DevPod,
} from './api.js';
import { findCredential, getServerUrls, type Credential } from './credentials.js';
import { isConnectablePhase } from './core/phase.js';
import { describeError } from './http.js';
import { error as logError, debug, info } from './log.js';
import { byActivity, isListedChat, sessionTitle, windowLabel, type ZipTiesClient, type ZtCollab, type ZtDeployment, type ZtGroup, type ZtSession } from './zipties/api.js';
import { feedFor } from './zipties/feed.js';
import { reachZipTies } from './zipties/resolve.js';
import { sharedAppChildren, ZtPortItem, ZtPortNote, ZtSharedAppsItem } from './zipties/sharedApps.js';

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

export type ResourceCategory = 'devpods' | 'workspaces' | 'zt-agents' | 'zt-groups';

export interface ServerCachedData {
  url: string;
  /** A gateway of its own: no platform dev pods or workspaces, only zip-ties. */
  zipTiesOnly: boolean;
  devpods: DevPod[];
  devpodsError?: string;
  workspaces: AgentWorkspace[];
  workspacesError?: string;
  zt?: ZipTiesCachedData;
}

export interface ZipTiesCachedData {
  agents: ZtDeployment[];
  agentsError?: string;
  chats: ZtSession[];
  chatsError?: string;
  groups: ZtGroup[];
  groupsError?: string;
  collabs: ZtCollab[];
  collabsError?: string;
  /** Who is signed in, and whether the server lets them open terminals. */
  me?: string;
  terminal?: boolean;
}

export type TreeNode =
  | ServerItem
  | CategoryItem
  | DevPodItem
  | ChildPodItem
  | AgentWorkspaceItem
  | ZtAgentItem
  | ZtChatItem
  | ZtGroupItem
  | ZtCollabItem
  | ZtSharedAppsItem
  | ZtPortItem
  | ZtPortNote;


const ZT_TOPICS = ['deployments', 'sessions', 'groups', 'collabs'];

export class PatapscoRemoteTreeProvider implements vscode.TreeDataProvider<TreeNode> {
  private _onDidChange = new vscode.EventEmitter<TreeNode | undefined>();
  readonly onDidChangeTreeData = this._onDidChange.event;

  /** server host → cached fetch result */
  private byServer = new Map<string, ServerCachedData>();
  private ztFeeds = new Map<string, { key: string; stop: () => void }>();
  /** A feed frame already updated the cache; the next root read must not refetch every server. */
  private fromFeed = false;

  /** The periodic check: loads off-screen and repaints only on a change, so the view neither flickers nor shows progress. */
  async poll(): Promise<void> {
    const urls = await getServerUrls();
    if (urls.some((u) => !this.byServer.has(new URL(u).host))) return this.refresh();
    const before = JSON.stringify([...this.byServer.entries()]);
    const due = urls.filter((u) => { const host = new URL(u).host; return !(this.byServer.get(host)?.zipTiesOnly && this.ztFeedLive(host)); });
    const results = await Promise.allSettled(due.map((u) => this.loadServer(u, true)));
    results.forEach((r, i) => { if (r.status === 'fulfilled') this.byServer.set(new URL(due[i]).host, r.value); });
    if (JSON.stringify([...this.byServer.entries()]) === before) return;
    this.fromFeed = true;
    this._onDidChange.fire(undefined);
  }

  refresh(): void {
    this.forced = true;
    this._onDidChange.fire(undefined);
  }

  getTreeItem(element: TreeNode): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: TreeNode): Promise<TreeNode[]> {
    // ── Leaf nodes (no children) ─────────────────────────────────────
    if (element instanceof ChildPodItem) return [];
    if (element instanceof AgentWorkspaceItem) return [];
    if (element instanceof ZtChatItem || element instanceof ZtCollabItem) return [];
    if (element instanceof ZtPortItem || element instanceof ZtPortNote) return [];
    if (element instanceof ZtSharedAppsItem) return sharedAppChildren(element);
    if (element instanceof ZtGroupItem) {
      const threads = element.threads.map((t) => new ZtGroupItem(t, [], element.serverUrl, element.serverHost));
      return element.group.parent_id ? threads : [...threads, new ZtSharedAppsItem({ groupId: element.group.id }, element.serverUrl, element.serverHost)];
    }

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

    if (element instanceof ZtAgentItem) {
      return [
        ...element.chats.map((c) => new ZtChatItem(c, element.agent, element.serverUrl, element.serverHost)),
        new ZtSharedAppsItem({ deploymentId: element.agent.id }, element.serverUrl, element.serverHost),
      ];
    }

    // ── CategoryItem: list the category's resources for that server ─
    if (element instanceof CategoryItem) {
      const cached = this.byServer.get(element.serverHost);
      if (!cached) return [];
      return this.renderCategory(element.category, cached, element.serverUrl, element.serverHost);
    }

    // ── ServerItem: its category folders ─────────────────────────────
    if (element instanceof ServerItem) {
      const cached = this.byServer.get(element.serverHost);
      const zt = cached?.zt;
      const ztCategories = (): CategoryItem[] => [
        new CategoryItem('zt-agents', 'Agents', element.serverUrl, element.serverHost, zt?.agents.length ?? 0, zt?.agentsError || zt?.chatsError),
        new CategoryItem('zt-groups', 'Huddles', element.serverUrl, element.serverHost, zt ? zt.groups.filter((g) => !g.parent_id).length + pendingCollabs(zt).length : 0, zt?.groupsError || zt?.collabsError),
      ];
      if (cached?.zipTiesOnly) return ztCategories();
      return [
        new CategoryItem('devpods', 'Dev Pods', element.serverUrl, element.serverHost, cached?.devpods.length ?? 0, cached?.devpodsError),
        ...(zt ? ztCategories() : []),
      ];
    }

    // ── Root: load every server in parallel ───────────────────────────
    const serverUrls = await getServerUrls();
    if (serverUrls.length === 0) {
      return [DevPodItem.placeholder('Add a server credential to get started', '', '')];
    }
    if (this.fromFeed) {
      this.fromFeed = false;
      const cachedAll = serverUrls.map((url) => this.byServer.get(new URL(url).host));
      if (cachedAll.every((c) => c !== undefined)) return cachedAll.map((c) => this.serverItem(c!));
    }

    // one load at a time, reused briefly: a burst of tree events reloaded every server fifteen times in half a second
    const key = serverUrls.join('\n');
    const last = this.loading;
    if (last && last.key === key && (!last.done || (!this.forced && Date.now() - last.at < 2000))) return last.promise;
    this.forced = false;
    const entry = { key, at: Date.now(), done: false, promise: this.loadAll(serverUrls) };
    this.loading = entry;
    void entry.promise.finally(() => { entry.done = true; entry.at = Date.now(); });
    return entry.promise;
  }

  private loading?: { key: string; at: number; done: boolean; promise: Promise<ServerItem[]> };
  private forced = false;

  private async loadAll(serverUrls: string[]): Promise<ServerItem[]> {
    const started = Date.now();
    const results = await Promise.allSettled(serverUrls.map(async (url) => this.loadServer(url)));

    // a server that failed to reload keeps its last data: dropped for one refresh, it came back collapsed
    const serverItems: ServerItem[] = [];
    results.forEach((r, i) => {
      const host = new URL(serverUrls[i]).host;
      if (r.status === 'fulfilled') this.byServer.set(host, r.value);
      else logError(`Failed to load ${host}`, r.reason);
      const cached = this.byServer.get(host);
      if (cached) serverItems.push(this.serverItem(cached));
    });

    info(`Loaded ${serverItems.length} server(s) in ${Date.now() - started} ms`);
    return serverItems;
  }

  private serverItem(cached: ServerCachedData): ServerItem {
    const host = new URL(cached.url).host;
    const zt = cached.zt;
    const ztTotal = zt ? zt.agents.length + zt.chats.length + zt.groups.length : 0;
    if (cached.zipTiesOnly) return new ServerItem(cached.url, host, ztTotal, zt?.agentsError || zt?.chatsError, true);
    const total = cached.devpods.length + ztTotal;
    const anyError = cached.devpodsError;
    return new ServerItem(cached.url, host, total, anyError, false, !!zt);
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
    return this.renderZipTies(category, cached, serverUrl, serverHost);
  }

  private renderZipTies(category: ResourceCategory, cached: ServerCachedData, serverUrl: string, serverHost: string): TreeNode[] {
    const zt = cached.zt;
    if (!zt) return [];
    const placeholder = (m: string): DevPodItem => DevPodItem.placeholder(m, serverUrl, serverHost);
    if (category === 'zt-agents') {
      if (zt.agentsError) return [placeholder(`Error: ${zt.agentsError}`)];
      if (!zt.agents.length) return [placeholder('No agents')];
      return zt.agents.map((d) => {
        const terminal = !!zt.terminal && (!d.owner?.id || d.owner.id === zt.me);
        return new ZtAgentItem(d, zt.chats.filter((c) => c.target?.deployment_id === d.id).sort(byActivity), serverUrl, serverHost, terminal);
      });
    }
    if (zt.groupsError) return [placeholder(`Error: ${zt.groupsError}`)];
    const rooms = zt.groups.filter((g) => !g.parent_id).map((g) => new ZtGroupItem(g, zt.groups.filter((t) => t.parent_id === g.id), serverUrl, serverHost));
    const requests = pendingCollabs(zt).map((c) => new ZtCollabItem(c, serverUrl, serverHost));
    if (!rooms.length && !requests.length) return [placeholder('No huddles')];
    return [...rooms, ...requests];
  }

  private ztFeedLive(host: string): boolean {
    const live = this.ztLive.get(host);
    return !!live && ZT_TOPICS.every((t) => live.has(t));
  }

  private async loadServer(url: string, periodic = false): Promise<ServerCachedData> {
    const cred = await findCredential(url);
    const host = new URL(url).host;
    if (!cred) {
      debug(`No valid credential for ${host}; rendering empty categories`);
      return {
        url,
        zipTiesOnly: false,
        devpods: [], devpodsError: 'No credential',
        workspaces: [], workspacesError: 'No credential',
      };
    }
    const live = periodic && this.ztFeedLive(host);
    const reach = await reachZipTies(url, cred, { fresh: !live });
    if (reach.state === 'direct' && reach.client) {
      return { url, zipTiesOnly: true, devpods: [], workspaces: [], zt: await this.loadZipTies(reach.client) };
    }
    const previous = this.byServer.get(host);
    if (previous?.zipTiesOnly) {
      // a Zip Ties server whose check failed once is not a platform: it flashed a failed Dev Pods section
      debug(`zip-ties at ${host}: ${reach.state}${reach.reason ? ` (${reach.reason})` : ''}; keeping what it showed`);
      return previous;
    }

    if (!reach.client) {
      this.ztFeeds.get(host)?.stop();
      this.ztFeeds.delete(host);
    }
    const ns = vscode.workspace.getConfiguration('patapscoRemote').get<string>('defaultNamespace') || undefined;
    debug(`Fetching resources from ${host} (ns=${ns ?? '(all)'})`);

    const devpodList = new DevPodListClient(url, cred);
    const workspaceList = new WorkspaceListClient(url, cred);

    const [devpodsR, workspacesR, ztR] = await Promise.allSettled([
      devpodList.list(ns),
      workspaceList.list(),
      reach.client ? this.loadZipTies(reach.client, reach.reason, live) : Promise.resolve(undefined),
    ]);

    const out: ServerCachedData = { url, zipTiesOnly: false, devpods: [], workspaces: [] };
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
    if (ztR.status === 'fulfilled') out.zt = ztR.value;
    return out;
  }

  private async loadZipTies(client: ZipTiesClient, broken?: string, live = false): Promise<ZipTiesCachedData> {
    const host = client.host;
    const previous = this.byServer.get(host)?.zt;
    // Once the feed streams a topic, its snapshot is the truth; a poll's copy would only flicker it.
    const streamed = this.ztLive.get(host) ?? new Set<string>();
    const fetch = async <T>(topic: string, get: () => Promise<T[]>, prior: T[] | undefined): Promise<{ items: T[]; error?: string }> => {
      if (streamed.has(topic) && prior) return { items: prior };
      try { return { items: await get() }; }
      catch (err) {
        logError(`Failed to fetch ${topic} from ${client.baseUrl}`, err);
        return { items: prior ?? [], error: broken || describeError(err) };
      }
    };
    const who = live && previous?.me ? undefined : await client.whoami().catch(() => undefined);
    const [agents, chats, groups, collabs] = await Promise.all([
      fetch('deployments', () => client.deployments(), previous?.agents),
      fetch('sessions', () => client.sessions(), previous?.chats),
      fetch('groups', () => client.groups(), previous?.groups),
      fetch('collabs', () => client.collabs(), previous?.collabs),
    ]);
    const zt: ZipTiesCachedData = {
      agents: agents.items, agentsError: agents.error,
      chats: chats.items.filter(isListedChat), chatsError: chats.error,
      groups: groups.items, groupsError: groups.error,
      collabs: collabs.items, collabsError: collabs.error,
      me: who?.id ?? previous?.me,
      terminal: who ? (who as { features?: Record<string, boolean> }).features?.terminal === true : previous?.terminal,
    };
    this.watchZipTies(host, client);
    info(`zip-ties ${client.baseUrl}: ${zt.agents.length} agents, ${zt.chats.length} chats, ${zt.groups.length} groups, ${zt.collabs.length} collab requests`);
    return zt;
  }

  private ztLive = new Map<string, Set<string>>();

  private watchZipTies(host: string, client: ZipTiesClient): void {
    const current = this.ztFeeds.get(host);
    if (current?.key === client.key) return;
    current?.stop();
    const feed = feedFor(client);
    const live = new Set<string>();
    this.ztLive.set(host, live);
    const apply = (topic: string, patch: (zt: ZipTiesCachedData, items: unknown[]) => void) => feed.subscribe(topic, (items) => {
      const cached = this.byServer.get(host)?.zt;
      if (!cached) return;
      live.add(topic);
      patch(cached, items);
      this.fromFeed = true;
      this._onDidChange.fire(undefined);
    });
    const unsubscribes = [
      apply('deployments', (zt, items) => { zt.agents = items as ZtDeployment[]; zt.agentsError = undefined; }),
      apply('sessions', (zt, items) => { zt.chats = (items as ZtSession[]).filter(isListedChat); zt.chatsError = undefined; }),
      apply('groups', (zt, items) => { zt.groups = items as ZtGroup[]; zt.groupsError = undefined; }),
      apply('collabs', (zt, items) => { zt.collabs = items as ZtCollab[]; zt.collabsError = undefined; }),
      apply('features', (zt, items) => { zt.terminal = (items as Array<{ id?: string; on?: boolean }>).some((f) => f.id === 'terminal' && f.on === true); }),
      feed.onState((open) => { if (!open) live.clear(); }),
    ];
    this.ztFeeds.set(host, { key: client.key, stop: () => { for (const u of unsubscribes) u(); } });
  }

  dispose(): void {
    for (const { stop } of this.ztFeeds.values()) stop();
    this.ztFeeds.clear();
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

  async getDevPodClient(serverUrl: string, podName: string, namespace: string): Promise<DevPodClient | undefined> {
    const cred = await findCredential(serverUrl);
    return cred ? new DevPodClient(serverUrl, cred, podName, namespace) : undefined;
  }

  async getWorkspaceClient(serverUrl: string, sessionID: string, name: string): Promise<WorkspaceClient | undefined> {
    const cred = await findCredential(serverUrl);
    return cred ? new WorkspaceClient(serverUrl, cred, sessionID, name) : undefined;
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
    zipTiesOnly = false,
    embedsZipTies = false,
  ) {
    super(serverHost, vscode.TreeItemCollapsibleState.Expanded);
    this.id = `server:${serverHost}`;
    this.contextValue = zipTiesOnly ? 'server-zipties' : 'server';
    const what = zipTiesOnly ? 'item' : 'resource';
    this.description = error ? `error: ${error}` : `${total} ${what}${total === 1 ? '' : 's'}${zipTiesOnly || embedsZipTies ? ' · zip-ties' : ''}`;
    this.iconPath = new vscode.ThemeIcon(error ? 'server' : zipTiesOnly ? 'hubot' : 'server-environment');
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
    this.id = `category:${serverHost}:${category}`;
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
    case 'zt-agents':
      return 'hubot';
    case 'zt-groups':
      return 'organization';
  }
}

// ──────────────────────────────────────────────────────────────────────
// zip-ties items
// ──────────────────────────────────────────────────────────────────────

function ztStatusIcon(status: string): vscode.ThemeIcon {
  switch (status) {
    case 'ready': return new vscode.ThemeIcon('circle-filled', new vscode.ThemeColor('testing.iconPassed'));
    case 'starting': return new vscode.ThemeIcon('loading~spin');
    case 'degraded': return new vscode.ThemeIcon('circle-filled', new vscode.ThemeColor('testing.iconQueued'));
    default: return new vscode.ThemeIcon('circle-filled', new vscode.ThemeColor('testing.iconFailed'));
  }
}

export class ZtAgentItem extends vscode.TreeItem {
  constructor(
    public readonly agent: ZtDeployment,
    public readonly chats: ZtSession[],
    public readonly serverUrl: string,
    public readonly serverHost: string,
    public readonly terminal = false,
  ) {
    super(agent.name, vscode.TreeItemCollapsibleState.Collapsed);
    this.id = `zt-agent:${serverHost}:${agent.id}`;
    this.contextValue = (agent.status === 'ready' ? 'zt-agent-ready' : 'zt-agent') + (terminal ? '-terminal' : '');
    this.description = `${agent.entry_id} · ${agent.status}`;
    this.iconPath = ztStatusIcon(agent.status);
    const lines = [`**Agent:** ${agent.name}`, `- **Harness:** ${agent.entry_id}`, `- **Status:** ${agent.status}${agent.status_detail ? ` (${agent.status_detail})` : ''}${agent.live_sessions ? `, ${agent.live_sessions} live` : ''}`];
    if (agent.description) lines.push(`- ${agent.description}`);
    if (agent.owner?.id) lines.push(`- **Owner:** ${agent.owner.display_name || agent.owner.id}${agent.shared ? ' (shared)' : ''}`);
    lines.push('\n_Click to pick a chat or start one (nothing is created until you send); the menu opens the Main thread_');
    this.tooltip = new vscode.MarkdownString(lines.join('\n'));
    this.command = { command: 'patapscoRemote.zt.newChat', title: 'Chat with agent', arguments: [this] };
  }
}

export class ZtChatItem extends vscode.TreeItem {
  constructor(
    public readonly chat: ZtSession,
    public readonly agent: ZtDeployment | undefined,
    public readonly serverUrl: string,
    public readonly serverHost: string,
  ) {
    super(sessionTitle(chat), vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'zt-chat';
    const agentName = agent?.name || chat.target?.agent || chat.target?.deployment_id || '?';
    const windows = chat.meta?.clients ?? [];
    this.id = `zt-chat:${serverHost}:${chat.id}`;
    this.description = `${chat.state}${chat.meta?.unread ? ' · unread' : ''}${windows.length ? ` · ${windows.length === 1 ? windowLabel(windows[0]) : `${windows.length} windows`}` : ''}`;
    this.iconPath = new vscode.ThemeIcon(chat.state === 'live' ? (chat.attached ? 'comment-discussion' : 'comment') : 'archive');
    this.tooltip = `${sessionTitle(chat)}\n${agentName} · ${chat.purpose || 'chat'} · ${chat.state}${windows.length ? `\nOpen in: ${windows.map(windowLabel).join(', ')}` : ''}\n${chat.id}`;
    this.command = { command: 'patapscoRemote.zt.openChat', title: 'Open chat', arguments: [this] };
  }
}

export class ZtGroupItem extends vscode.TreeItem {
  constructor(
    public readonly group: ZtGroup,
    public readonly threads: ZtGroup[],
    public readonly serverUrl: string,
    public readonly serverHost: string,
  ) {
    super(group.name || group.id, threads.length || !group.parent_id ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    this.id = `zt-group:${serverHost}:${group.id}`;
    this.contextValue = 'zt-group';
    const handles = group.members.map((m) => `@${m.handle}`).join(' ');
    const people = (group.people ?? []).map((p) => p.display_name || (p.id || '').replace(/^user:/, ''));
    this.description = `${group.members.length} agent${group.members.length === 1 ? '' : 's'}${people.length ? ` · with ${people.join(', ')}` : ''}${group.paused ? ' · paused' : ''}`;
    this.iconPath = new vscode.ThemeIcon(group.parent_id ? 'comment-discussion' : group.collab ? 'person' : 'organization');
    this.tooltip = `${group.name}\n${handles}`;
    this.command = { command: 'patapscoRemote.zt.openGroup', title: 'Open huddle', arguments: [this] };
  }
}

export class ZtCollabItem extends vscode.TreeItem {
  constructor(
    public readonly collab: ZtCollab,
    public readonly serverUrl: string,
    public readonly serverHost: string,
  ) {
    super(collab.name || `${collab.requester.display_name || collab.requester.id} → ${collab.to_name || collab.to_user_id}`, vscode.TreeItemCollapsibleState.None);
    this.id = `zt-collab:${serverHost}:${collab.id}`;
    this.contextValue = `zt-collab-${collab.status}`;
    this.description = `request · ${collab.status}${collab.agent_name ? ` · ${collab.agent_name}` : ''}`;
    this.iconPath = new vscode.ThemeIcon(collab.status === 'pending' ? 'mail' : collab.status === 'approved' ? 'check' : 'close');
    this.tooltip = [`${collab.requester.display_name || collab.requester.id} asked ${collab.to_name || collab.to_user_id}`,
      collab.message ? `“${collab.message}”` : '', collab.reply ? `reply: ${collab.reply}` : ''].filter(Boolean).join('\n');
    if (this.roomId) this.command = { command: 'patapscoRemote.zt.openGroup', title: 'Open huddle', arguments: [this] };
  }

  /** The room this request led to, or was an invitation into. */
  get roomId(): string | undefined {
    return this.collab.result_group_id || this.collab.group_id || undefined;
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
    this.id = `devpod:${serverHost}:${pod.namespace}/${pod.name}`;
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
    item.id = undefined;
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
    this.id = `child-pod:${serverHost}:${namespace}/${child.name}`;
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
    this.id = `workspace:${serverHost}:${ws.session_id || ws.name}`;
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

/** Requests not yet approved; an approved one is just a huddle (zip-ties' rail). */
function pendingCollabs(zt: ZipTiesCachedData): ZtCollab[] {
  return zt.collabs.filter((c) => c.status !== 'approved');
}
