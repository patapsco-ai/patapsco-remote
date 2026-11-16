import * as vscode from 'vscode';
import { findCredential, findCredentialByHost } from './credentials.js';
import { parseAuthority } from './core/authority.js';
import { debug, error as logError } from './log.js';
import type { ZtDeployment } from './zipties/api.js';
import { reachZipTies } from './zipties/resolve.js';
import { deploymentsOf } from './zipties/feed.js';

export interface ResolvedAgent {
  dep: ZtDeployment;
  serverUrl: string;
  serverHost: string;
}

export function resolveZtAgent(dep: ZtDeployment, serverUrl: string, serverHost: string): ResolvedAgent {
  return { dep, serverUrl, serverHost };
}

/** True iff the deployment is running enough to take a chat. */
export function isChatCapable(a: ResolvedAgent): boolean {
  return a.dep.status === 'ready' || a.dep.status === 'degraded';
}

/**
 * The agents a workspace window can talk to. A zip-ties agent's own workspace is
 * where its files live, so the server's deployments are the answer for any window
 * opened on one.
 */
export async function listAgentsForWorkspaceAuthority(authority: string): Promise<ResolvedAgent[]> {
  const target = parseAuthority(authority);
  if (target.kind !== 'workspace' || !target.serverHost) return [];
  const credential = await findCredentialByHost(target.serverHost);
  const serverUrl = credential
    ? `${credential.scheme}://${credential.server}`
    : `https://${target.serverHost}`;
  const cred = credential ?? await findCredential(serverUrl);
  if (!cred) {
    debug(`workspaceAgents: no credential for ${target.serverHost}`);
    return [];
  }
  try {
    const reach = await reachZipTies(serverUrl, cred);
    if (!reach.client) return [];
    return (await deploymentsOf(reach.client)).map((dep) => resolveZtAgent(dep, serverUrl, target.serverHost!));
  } catch (err) {
    logError(`workspaceAgents: failed to list agents on ${target.serverHost}`, err);
    return [];
  }
}
