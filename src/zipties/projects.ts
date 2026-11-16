import * as vscode from 'vscode';
import { warn } from '../log.js';
import { getServerUrls } from '../credentials.js';
import { reachZipTies } from './resolve.js';
import type { ZtProject, ZtProjectEntry } from './api.js';
import { entryStat } from '../core/zipties/projectEntry.js';

export const PROJECT_SCHEME = 'zt-project';

function projectUri(serverUrl: string, slug: string, repo: string, branch: string, path: string): vscode.Uri {
  return vscode.Uri.from({
    scheme: PROJECT_SCHEME,
    path: `/${slug}/${repo}/${path}`.replace(/\/+/g, '/'),
    query: new URLSearchParams({ server: serverUrl, ref: branch }).toString(),
  });
}

function parts(uri: vscode.Uri): { server: string; branch: string; slug: string; repo: string; path: string } | undefined {
  const q = new URLSearchParams(uri.query);
  const server = q.get('server');
  const branch = q.get('ref') || 'main';
  const segs = uri.path.split('/').filter(Boolean);
  if (!server || segs.length < 2) return undefined;
  return { server, branch, slug: decodeURIComponent(segs[0]), repo: decodeURIComponent(segs[1]), path: segs.slice(2).map(decodeURIComponent).join('/') };
}

/** Read-only view of a shared project's repositories (50): VS Code's own editor and explorer, nothing writable. */
export class ProjectFileSystemProvider implements vscode.FileSystemProvider {
  static readonly scheme = PROJECT_SCHEME;
  private readonly changes = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.changes.event;

  async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    const p = parts(uri);
    if (!p) throw vscode.FileSystemError.FileNotFound(uri);
    if (!p.path) return fileStat(vscode.FileType.Directory, 0);
    const api = await this.api(p.server);
    if (!api) throw vscode.FileSystemError.Unavailable(`zip-ties is not reachable for ${p.server}`);
    const slash = p.path.lastIndexOf('/');
    const parent = await api.projectTree(p.slug, p.repo, p.branch, slash < 0 ? '' : p.path.slice(0, slash));
    const found = entryStat(parent.entries, p.path.slice(slash + 1));
    if (!found) throw vscode.FileSystemError.FileNotFound(uri);
    return fileStat(found.dir ? vscode.FileType.Directory : vscode.FileType.File, found.size);
  }

  async readDirectory(uri: vscode.Uri): Promise<[string, vscode.FileType][]> {
    const p = parts(uri);
    if (!p) return [];
    const api = await this.api(p.server);
    if (!api) throw vscode.FileSystemError.Unavailable(`zip-ties is not reachable for ${p.server}`);
    const tree = await api.projectTree(p.slug, p.repo, p.branch, p.path);
    return tree.entries.map((e) => [e.name, e.type === 'dir' ? vscode.FileType.Directory : vscode.FileType.File]);
  }

  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    const p = parts(uri);
    if (!p || !p.path) throw vscode.FileSystemError.FileNotFound(uri);
    const api = await this.api(p.server);
    if (!api) throw vscode.FileSystemError.Unavailable(`zip-ties is not reachable for ${p.server}`);
    try {
      return await api.projectRaw(p.slug, p.repo, p.branch, p.path);
    } catch {
      throw vscode.FileSystemError.FileNotFound(uri);
    }
  }

  writeFile(): void { throw vscode.FileSystemError.NoPermissions('projects are read-only here'); }
  delete(): void { throw vscode.FileSystemError.NoPermissions('projects are read-only here'); }
  rename(): void { throw vscode.FileSystemError.NoPermissions('projects are read-only here'); }
  createDirectory(): void { throw vscode.FileSystemError.NoPermissions('projects are read-only here'); }
  watchFile(): vscode.Disposable { return new vscode.Disposable(() => undefined); }
  watchDirectory(): vscode.Disposable { return new vscode.Disposable(() => undefined); }
  watch(): vscode.Disposable { return new vscode.Disposable(() => undefined); }

  private async api(serverUrl: string) {
    const { client } = await reachZipTies(serverUrl);
    return client;
  }
}

function fileStat(type: vscode.FileType, size: number): vscode.FileStat {
  return { type, ctime: 0, mtime: 0, size };
}

// ── tree ───────────────────────────────────────────────────────────────

export type ProjectNode = ProjectItem | ProjectRepoItem | ProjectBranchItem | ProjectEntryItem;

export class ProjectsTreeProvider implements vscode.TreeDataProvider<ProjectNode> {
  private readonly changed = new vscode.EventEmitter<ProjectNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;

  refresh(): void {
    this.changed.fire(undefined);
  }

  dispose(): void {
    this.changed.dispose();
  }

  getTreeItem(element: ProjectNode): vscode.TreeItem { return element; }

  async getChildren(element?: ProjectNode): Promise<ProjectNode[]> {
    if (!element) return this.roots();
    if (element instanceof ProjectItem) {
      if (!element.project.repos.length) return [];
      return element.project.repos.map((r) => new ProjectRepoItem(element.serverUrl, element.project.slug, r));
    }
    if (element instanceof ProjectRepoItem) {
      return this.branches(element);
    }
    if (element instanceof ProjectBranchItem) {
      return this.entries(element, '');
    }
    if (element instanceof ProjectEntryItem && element.entry.type === 'dir') {
      return this.entries(element, element.entry.path);
    }
    return [];
  }

  private async roots(): Promise<ProjectNode[]> {
    const servers = await getServerUrls();
    const out: ProjectNode[] = [];
    for (const serverUrl of servers) {
      const { client } = await reachZipTies(serverUrl);
      if (!client) continue;
      try {
        const projects = await client.projects();
        for (const project of projects) {
          out.push(new ProjectItem(serverUrl, project));
        }
      } catch (err) {
        warn(`projects on ${client.host}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return out;
  }

  private async branches(item: ProjectRepoItem): Promise<ProjectNode[]> {
    const { client } = await reachZipTies(item.serverUrl);
    if (!client) return [];
    try {
      const branches = await client.projectBranches(item.slug, item.repo);
      return branches.map((b) => new ProjectBranchItem(item.serverUrl, item.slug, item.repo, b.name));
    } catch (err) {
      return [ProjectEntryItem.message(`could not list branches: ${err instanceof Error ? err.message : String(err)}`)];
    }
  }

  private async entries(item: ProjectBranchItem | ProjectEntryItem, path: string): Promise<ProjectNode[]> {
    const { client } = await reachZipTies(item.serverUrl);
    if (!client) return [];
    const slug = item.fragment.slug;
    const repo = item.fragment.repo;
    const branch = item.fragment.branch;
    try {
      const tree = await client.projectTree(slug, repo, branch, path);
      return tree.entries.map((e) => new ProjectEntryItem(item.serverUrl, slug, repo, branch, e));
    } catch (err) {
      return [ProjectEntryItem.message(`could not read ${path || '/'}: ${err instanceof Error ? err.message : String(err)}`)];
    }
  }
}

class ProjectItem extends vscode.TreeItem {
  constructor(readonly serverUrl: string, readonly project: ZtProject) {
    super(project.title || project.slug, project.repos.length ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'zt-project';
    this.description = `${project.slug}${project.shared ? ' · shared' : ''} · ${project.repos.length} repos`;
    this.tooltip = `${project.title || project.slug}\n${project.description || ''}`;
    this.iconPath = new vscode.ThemeIcon('repo');
  }
}

class ProjectRepoItem extends vscode.TreeItem {
  constructor(readonly serverUrl: string, readonly slug: string, readonly repo: string) {
    super(repo, vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = 'zt-project-repo';
    this.iconPath = new vscode.ThemeIcon('repo');
    this.description = slug;
  }
}

class ProjectBranchItem extends vscode.TreeItem {
  constructor(readonly serverUrl: string, readonly slug: string, readonly repo: string, readonly branch: string) {
    super(branch, vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = 'zt-project-branch';
    this.iconPath = new vscode.ThemeIcon('git-branch');
  }
  get fragment() { return { slug: this.slug, repo: this.repo, branch: this.branch }; }
}

class ProjectEntryItem extends vscode.TreeItem {
  constructor(
    readonly serverUrl: string,
    readonly slug: string,
    readonly repo: string,
    readonly branch: string,
    readonly entry: ZtProjectEntry,
  ) {
    super(entry.name, entry.type === 'dir' ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    this.contextValue = entry.type === 'dir' ? 'zt-project-dir' : 'zt-project-file';
    this.iconPath = new vscode.ThemeIcon(entry.type === 'dir' ? 'folder' : 'file');
    if (entry.size != null && entry.type !== 'dir') this.description = `${entry.size} B${entry.lfs ? ' · LFS' : ''}`;
    if (entry.type !== 'dir') {
      this.command = {
        command: 'vscode.open',
        title: 'Open file',
        arguments: [projectUri(serverUrl, slug, repo, branch, entry.path)],
      };
    }
  }

  get fragment() { return { slug: this.slug, repo: this.repo, branch: this.branch }; }

  static message(text: string): ProjectEntryItem {
    const item = new ProjectEntryItem('', '', '', '', { name: text, path: '', type: 'file' });
    item.contextValue = undefined;
    item.iconPath = new vscode.ThemeIcon('info');
    item.description = undefined;
    delete item.command;
    return item;
  }
}

/** The read-only document a `zt-project:` URI resolves to. */
export function projectDocumentProvider(): vscode.Disposable {
  const provider = new ProjectFileSystemProvider();
  return vscode.Disposable.from(vscode.workspace.registerFileSystemProvider(PROJECT_SCHEME, provider, { isCaseSensitive: true, isReadonly: true }));
}
