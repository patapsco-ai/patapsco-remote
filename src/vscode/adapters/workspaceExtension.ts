import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import * as vscode from 'vscode';
import { WS, type Pong } from '../../core/workspaceServe.js';
import { debug, info, warn } from '../../log.js';

const PROBE_WAITS_MS = [0, 1000, 3000, 10_000];
const AFTER_INSTALL_WAITS_MS = [500, 1000, 2000, 4000, 8000];
const WORKSPACE_ID = 'PatapscoAI.patapsco-remote-workspace';

let ctx: vscode.ExtensionContext | undefined;
let pong: Pong | undefined;

export function initWorkspaceExtension(context: vscode.ExtensionContext): void {
  ctx = context;
}

async function probe(waits: number[]): Promise<Pong | undefined> {
  for (const wait of waits) {
    await new Promise((r) => setTimeout(r, wait));
    try {
      pong = await vscode.commands.executeCommand<Pong>(WS.ping);
    } catch (err) {
      debug(`workspace extension: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (pong) return pong;
  }
  return undefined;
}

function outdated(p: Pong): boolean {
  const file = ctx && vscode.Uri.joinPath(ctx.extensionUri, 'out', 'remote-workspace.build').fsPath;
  const shipped = file && existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
  return !!shipped && p.build !== shipped;
}

function bundledVsix(): vscode.Uri | undefined {
  const uri = ctx && vscode.Uri.joinPath(ctx.extensionUri, 'out', 'remote-workspace.vsix');
  return uri && existsSync(uri.fsPath) ? uri : undefined;
}

/** A remote installs a VSIX it can read itself; an unguessable directory of its own keeps it from being swapped. */
async function vsixForInstall(local: vscode.Uri): Promise<{ uri: vscode.Uri; done(): Promise<void> }> {
  const authority = vscode.env.remoteAuthority;
  if (!authority) return { uri: local, done: async () => {} };
  const at = `/tmp/patapsco-remote-${randomBytes(16).toString('hex')}`;
  const dir = vscode.Uri.from({ scheme: 'vscode-remote', authority, path: at });
  const there = vscode.Uri.from({ scheme: 'vscode-remote', authority, path: `${at}/remote-workspace.vsix` });
  await vscode.workspace.fs.createDirectory(dir);
  await vscode.workspace.fs.writeFile(there, await readFile(local.fsPath));
  return { uri: there, done: () => Promise.resolve(vscode.workspace.fs.delete(dir, { recursive: true })).catch(() => undefined) };
}

async function install(): Promise<void> {
  let copy: { uri: vscode.Uri; done(): Promise<void> } | undefined;
  try {
    const local = bundledVsix();
    copy = local ? await vsixForInstall(local) : undefined;
    const source = copy?.uri ?? WORKSPACE_ID;
    info(`installing ${WORKSPACE_ID} on ${vscode.env.remoteName} from ${typeof source === 'string' ? 'the Marketplace' : source.toString()}`);
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Installing Patapsco Remote on ${vscode.env.remoteName}…` },
      () => Promise.resolve(vscode.commands.executeCommand('workbench.extensions.installExtension', source)),
    );
  } finally {
    await copy?.done();
  }
}

export async function ensureWorkspaceExtension(): Promise<Pong> {
  const have = pong ?? (vscode.extensions.getExtension(WORKSPACE_ID) ? await probe(PROBE_WAITS_MS) : undefined);
  if (have && !outdated(have)) return have;
  await install();
  if (have) {
    void vscode.window.showInformationMessage('Patapsco Remote was updated on this remote. Reload the window to use the new version.', 'Reload Window')
      .then((choice) => { if (choice) void vscode.commands.executeCommand('workbench.action.reloadWindow'); });
    return have;
  }
  const after = await probe(AFTER_INSTALL_WAITS_MS);
  if (after) return after;
  warn(`${WORKSPACE_ID} was installed on ${vscode.env.remoteName} but does not answer yet`);
  throw new Error(`the Patapsco Remote workspace extension does not answer on ${vscode.env.remoteName}; reload the window`);
}
