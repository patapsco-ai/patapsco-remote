import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { WS, type Pong } from '../core/workspaceServe.js';
import { info, setLogSink } from '../log.js';
import { registerHostCommand } from './host.js';

function roots(): string[] {
  return (vscode.workspace.workspaceFolders ?? []).map((f) => (f.uri.scheme === 'file' ? f.uri.fsPath : f.uri.path));
}

export function activate(context: vscode.ExtensionContext): void {
  const channel = vscode.window.createOutputChannel('Patapsco Remote Workspace');
  setLogSink(channel);
  const version = String((context.extension.packageJSON as { version?: string }).version ?? '');
  let build: string | undefined;
  try { build = createHash('sha256').update(readFileSync(path.join(context.extensionPath, 'out', 'extension.js'))).digest('hex').slice(0, 12); } catch { /* run from source */ }
  context.subscriptions.push(
    channel,
    vscode.commands.registerCommand(WS.ping, (): Pong => ({ version, build, remote: vscode.env.remoteName ?? 'local', hostname: os.hostname(), roots: roots() })),
    registerHostCommand(context),
  );
  info(`Patapsco Remote Workspace ${version} on ${vscode.env.remoteName ?? 'local'} (${os.hostname()})`);
}

export function deactivate(): void {}
