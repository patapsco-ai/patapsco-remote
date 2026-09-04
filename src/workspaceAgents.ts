import * as vscode from 'vscode';
import { AgentDeploymentListClient, type AgentDeployment } from './api.js';
import { findCredential, findCredentialByHost } from './credentials.js';
import { parseAuthority } from './core/authority.js';
import { debug, error as logError, info } from './log.js';

/**
 * Workspace → agent-deployment resolver.
 *
 * Ports the lookup from the agent-workspaces UI (which displays
 * attached agents alongside the workspace card) into the extension.
 * The BFF surfaces this filter via the `?workspace=<ns>/<name>` query
 * param on `/api/v1/remote-dev/agents/deployments` — see
 * `modules/agents-manager/list.go:handleDeploymentsList`. Attachment
 * is annotation-driven: deployments carry
 * `patapsco.ai/agent-workspace-name` + `…/agent-workspace-namespace`
 * stamped at deploy time by the agents-manager.
 *
 * We list ALL attached agents (zero, one, or many) and let the caller
 * route by capability: an `acp` declaration → chat-capable; otherwise the
 * pty terminal (if `terminal_enabled`). Don't filter here — surfacing a
 * terminal-only agent in the menu is intentional.
 */

export interface ResolvedAgent {
  agent: AgentDeployment;
  serverUrl: string;
  serverHost: string;
}

/** True iff the agent declares an ACP endpoint, which is the only way this client chats. */
export function isChatCapable(a: ResolvedAgent): boolean {
  return !!a.agent.acp;
}

/** True iff the agent has an interactive pty-bridge terminal. */
export function isTerminalCapable(a: ResolvedAgent): boolean {
  return a.agent.terminal_enabled !== false;
}

/**
 * Returns the chat-capable agents attached to the workspace named by
 * the given remote authority. Returns `[]` when the authority is not a
 * workspace shape, when no credential matches the host, or when no
 * agents are attached.
 */
export async function listAgentsForWorkspaceAuthority(authority: string): Promise<ResolvedAgent[]> {
  const target = parseAuthority(authority);
  if (target.kind !== 'workspace' || !target.serverHost) {
    return [];
  }

  const credential = await findCredentialByHost(target.serverHost);
  const serverUrl = credential
    ? `${credential.scheme}://${credential.server}`
    : `https://${target.serverHost}`;
  const cred = credential ?? await findCredential(serverUrl);
  if (!cred) {
    debug(`workspaceAgents: no credential for ${target.serverHost}`);
    return [];
  }

  // The workspace's namespace isn't directly encoded in the authority
  // (only `sessionID`/`name` are), but the BFF accepts a bare name in
  // the workspace filter and matches on annotation regardless of which
  // k8s namespace the deployment lives in. If the workspace's actual
  // namespace becomes load-bearing for disambiguation (two workspaces
  // with the same name in different namespaces) we'll have to surface
  // it on the authority — see the handoff doc.
  const client = new AgentDeploymentListClient(serverUrl, cred);
  try {
    const agents = await client.list({ workspaceName: target.name });
    const resolved = agents.map(agent => ({ agent, serverUrl, serverHost: target.serverHost! }));
    const chatCount = resolved.filter(isChatCapable).length;
    info(`workspaceAgents: ${resolved.length} attached (${chatCount} chat-capable) on workspace ${target.sessionID}:${target.name}`);
    return resolved;
  } catch (err) {
    logError(`workspaceAgents: failed to list agents for workspace ${target.name}`, err);
    return [];
  }
}

/**
 * Show a QuickPick of attached agents, each tagged with its capability
 * (chat vs terminal). Always prompts when more than one is attached;
 * auto-returns the sole agent; `undefined` when none are attached or the
 * user cancels. The caller routes the choice (chat vs terminal) — this
 * just picks.
 */
export async function pickAgent(agents: ResolvedAgent[]): Promise<ResolvedAgent | undefined> {
  if (agents.length === 0) return undefined;
  if (agents.length === 1) return agents[0];
  const picked = await vscode.window.showQuickPick(
    agents.map(a => {
      const caps = [isChatCapable(a) && '$(comment-discussion) chat', isTerminalCapable(a) && '$(terminal) terminal']
        .filter(Boolean).join('  ') || 'no tunnel';
      return {
        label: a.agent.name,
        description: `${a.agent.runtime || 'agent'} · ${caps}`,
        detail: a.agent.session_name ? `Session: ${a.agent.session_name}` : undefined,
        agent: a,
      };
    }),
    { placeHolder: 'Pick an attached agent', matchOnDescription: true, matchOnDetail: true }
  );
  return picked?.agent;
}
