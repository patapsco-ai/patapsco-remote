import * as os from 'node:os';
import * as vscode from 'vscode';
import { isAgentOwnWorkspace } from '../../core/authority.js';
import type { LocalAccess } from '../../core/acp/localAccess.js';
import { debug } from '../../log.js';
import { WorkspaceConsent } from './localConsent.js';
import { shellSpawner } from './shellSpawner.js';
import { workspaceFiles } from './workspaceFiles.js';

export type EditorAccessMode = 'off' | 'read' | 'full';

export interface WorkspaceRoot {
  path: string;
  uri: vscode.Uri;
}

export function editorAccessMode(): EditorAccessMode {
  const v = vscode.workspace.getConfiguration('patapscoRemote').get<string>('chat.editorAccess', 'full');
  return v === 'off' || v === 'read' ? v : 'full';
}

export function workspaceRoots(): WorkspaceRoot[] {
  return (vscode.workspace.workspaceFolders ?? []).map((f) => ({
    path: f.uri.scheme === 'file' ? f.uri.fsPath : f.uri.path,
    uri: f.uri,
  }));
}

export function localRoots(): string[] {
  return workspaceRoots().map((r) => r.path);
}

let remoteHostname: string | undefined;
let askedHostname = false;

function hostInfo(roots: WorkspaceRoot[]): { remote: string; hostname?: string } {
  const remote = vscode.env.remoteName ?? 'local';
  if (remote === 'local') return { remote, hostname: os.hostname() };
  if (!askedHostname && roots[0]) {
    askedHostname = true;
    void Promise.resolve(vscode.workspace.fs.readFile(roots[0].uri.with({ path: '/etc/hostname' })))
      .then((b) => { remoteHostname = new TextDecoder().decode(b).trim() || undefined; }, () => undefined);
  }
  return { remote, ...(remoteHostname ? { hostname: remoteHostname } : {}) };
}

export interface AgentIdentity {
  sessionId?: string | null;
  workspaceName?: string | null;
  serverHost?: string;
}

/**
 * Whether this window bridges anything to the agent at all. When it does not,
 * the only tools in play are the agent's own, which its deployment config
 * governs and nothing here can gate.
 */
export function servesLocalAccess(agent: AgentIdentity): boolean {
  if (editorAccessMode() === 'off') return false;
  if (isAgentOwnWorkspace(vscode.env.remoteAuthority, agent)) return false;
  const roots = workspaceRoots();
  hostInfo(roots);
  return roots.length > 0;
}

export function buildLocalAccess(
  agentKey: string,
  agentLabel: string,
  agent: AgentIdentity,
  activeSessionId: () => string | undefined,
): LocalAccess | undefined {
  const mode = editorAccessMode();
  if (!servesLocalAccess(agent)) {
    if (isAgentOwnWorkspace(vscode.env.remoteAuthority, agent)) {
      debug(`this window is ${agentLabel}'s own workspace; it reaches these files directly`);
    }
    return undefined;
  }
  const roots = workspaceRoots();
  const paths = roots.map((r) => r.path);
  return {
    roots: paths,
    gate: new WorkspaceConsent(agentKey, agentLabel, paths, activeSessionId),
    files: workspaceFiles(roots),
    write: mode === 'full',
    spawner: mode === 'full' ? shellSpawner(agentLabel, roots) : undefined,
    host: hostInfo(roots),
  };
}
