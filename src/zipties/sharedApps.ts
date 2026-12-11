import * as vscode from 'vscode';
import { hostReady, onHostReady } from '../backend/host.js';
import { hostProblem } from './hostTransport.js';
import { reachable } from './reachable.js';

/** One of `ports/list`'s rows (zip-ties-client docs/shared-apps.md); `url` when it is forwarded here. */
export interface SharedAppRow {
  id: string;
  name?: string;
  port?: number;
  protocol?: string;
  url?: string;
}

type Scope = { deploymentId: string } | { groupId: string };

export class ZtSharedAppsItem extends vscode.TreeItem {
  constructor(
    public readonly scope: Scope,
    public readonly serverUrl: string,
    public readonly serverHost: string,
  ) {
    super('Shared apps', vscode.TreeItemCollapsibleState.Collapsed);
    this.id = `zt-ports:${serverHost}:${'deploymentId' in scope ? scope.deploymentId : scope.groupId}`;
    this.contextValue = 'zt-ports';
    this.iconPath = new vscode.ThemeIcon('globe');
    this.tooltip = 'Apps the agents shared with you: open one on this computer';
  }
}

export class ZtPortItem extends vscode.TreeItem {
  constructor(
    public readonly row: SharedAppRow,
    public readonly serverUrl: string,
    public readonly serverHost: string,
  ) {
    super(row.name || row.id, vscode.TreeItemCollapsibleState.None);
    this.id = `zt-port:${serverHost}:${row.id}`;
    this.contextValue = row.url ? 'zt-port-open' : 'zt-port';
    this.description = `${row.port ? `port ${row.port} · ` : ''}${row.url ? `open here at ${row.url}` : 'not open here'}`;
    this.iconPath = new vscode.ThemeIcon(row.url ? 'link-external' : 'globe', row.url ? new vscode.ThemeColor('testing.iconPassed') : undefined);
    this.tooltip = `${row.name || row.id}\n${row.id}${row.url ? `\n${row.url}` : ''}`;
    this.command = { command: 'patapscoRemote.zt.port.open', title: 'Open shared app', arguments: [this] };
  }
}

export class ZtPortNote extends vscode.TreeItem {
  constructor(label: string) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'zt-port-note';
  }
}

export async function sharedAppChildren(item: ZtSharedAppsItem): Promise<Array<ZtPortItem | ZtPortNote>> {
  const host = await hostReady();
  if (!host) return [new ZtPortNote(`zip-ties-client is not running${hostProblem() ? ` (${hostProblem()})` : ''}`)];
  try {
    const out = await host.request('ports/list', { server: item.serverUrl, ...item.scope }) as { ports?: SharedAppRow[] };
    const rows = out.ports ?? [];
    return rows.length ? rows.map((r) => new ZtPortItem(r, item.serverUrl, item.serverHost)) : [new ZtPortNote('No shared apps')];
  } catch (err) {
    return [new ZtPortNote(`Could not list them: ${err instanceof Error ? err.message : String(err)}`)];
  }
}

async function run(method: string, item: ZtPortItem, params: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
  const host = await hostReady();
  if (!host) { void vscode.window.showErrorMessage(`zip-ties-client is not running${hostProblem() ? ` (${hostProblem()})` : ''}.`); return undefined; }
  try {
    return await host.request(method, params) as Record<string, unknown>;
  } catch (err) {
    void vscode.window.showErrorMessage(`${item.row.name || item.row.id}: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}

export function registerSharedApps(context: vscode.ExtensionContext, refresh: () => void): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('patapscoRemote.zt.port.open', async (item?: ZtPortItem) => {
      if (!(item instanceof ZtPortItem)) return;
      const f = await run('ports/open', item, { server: item.serverUrl, pub_id: item.row.id });
      if (typeof f?.url === 'string') await vscode.env.openExternal(await reachable(f.url));
    }),
    vscode.commands.registerCommand('patapscoRemote.zt.port.copy', async (item?: ZtPortItem) => {
      if (!(item instanceof ZtPortItem)) return;
      const url = item.row.url ?? (await run('ports/open', item, { server: item.serverUrl, pub_id: item.row.id }))?.url;
      if (typeof url !== 'string') return;
      const here = (await reachable(url)).toString(true);
      await vscode.env.clipboard.writeText(here);
      void vscode.window.setStatusBarMessage(`Copied ${here}`, 3000);
    }),
    vscode.commands.registerCommand('patapscoRemote.zt.port.stop', async (item?: ZtPortItem) => {
      if (item instanceof ZtPortItem) await run('ports/close', item, { pub_id: item.row.id });
    }),
    vscode.commands.registerCommand('patapscoRemote.zt.port.unshare', async (item?: ZtPortItem) => {
      if (!(item instanceof ZtPortItem)) return;
      const ok = await vscode.window.showWarningMessage(`Stop sharing "${item.row.name || item.row.id}" for everyone?`, { modal: true }, 'Close share');
      if (ok !== 'Close share') return;
      await run('ports/unshare', item, { server: item.serverUrl, pub_id: item.row.id });
      refresh();
    }),
  );
  const heard = new WeakSet<object>();
  context.subscriptions.push({
    dispose: onHostReady((host) => {
      if (heard.has(host)) return;
      heard.add(host);
      host.on('ports/forwards', () => refresh());
    }),
  });
}
