/**
 * VS Code remote-authority encoding/decoding for the `patapsco-remote` scheme.
 *
 * Pure string logic — no host dependencies — so it can be unit-tested and
 * reused by the resolver, the tree, and the CLI harness alike.
 *
 * Format A (dev pod):   <podName>.<namespace>.<serverHost>
 * Format B (workspace): ws~<sessionID>~<name>.<serverHost>
 *
 * `ws~` is the marker; tilde is not a legal k8s name char so it can't collide
 * with a real pod name. Multi-pod cluster workers are still a Format-A
 * authority — they go through the dev-pod path.
 */

export type RemoteTarget =
  | { kind: 'devpod'; podName: string; namespace: string; serverHost?: string }
  | { kind: 'workspace'; sessionID: string; name: string; serverHost?: string };

export function parseAuthority(authority: string): RemoteTarget {
  // VS Code passes the full authority including the scheme prefix
  // (e.g. "patapsco-remote+my-pod.default.host"). Strip it.
  const raw = authority.includes('+') ? authority.slice(authority.indexOf('+') + 1) : authority;

  // Workspace shape: `ws~<sid>~<name>.<serverHost>`
  if (raw.startsWith('ws~')) {
    const dot = raw.indexOf('.');
    const head = dot < 0 ? raw : raw.slice(0, dot);
    const serverHost = dot < 0 ? undefined : raw.slice(dot + 1);
    const parts = head.split('~');
    // parts = ['ws', sid, name]
    if (parts.length >= 3 && parts[1] && parts[2]) {
      return { kind: 'workspace', sessionID: parts[1], name: parts.slice(2).join('~'), serverHost };
    }
  }

  const firstDot = raw.indexOf('.');
  if (firstDot < 0) {
    return { kind: 'devpod', podName: raw, namespace: 'default' };
  }
  const podName = raw.slice(0, firstDot);
  const rest = raw.slice(firstDot + 1);
  const secondDot = rest.indexOf('.');
  if (secondDot < 0) {
    return { kind: 'devpod', podName, namespace: rest };
  }
  return {
    kind: 'devpod',
    podName,
    namespace: rest.slice(0, secondDot),
    serverHost: rest.slice(secondDot + 1),
  };
}

/** Authority builders — keep call sites in sync with parseAuthority. */
export function devPodAuthority(podName: string, namespace: string, serverHost: string): string {
  return `${podName}.${namespace}.${serverHost}`;
}
export function workspaceAuthority(sessionID: string, name: string, serverHost: string): string {
  return `ws~${sessionID}~${name}.${serverHost}`;
}

/**
 * True when this window is attached to the very workspace the agent runs in.
 * Bridging the editor back into it would hand the agent a slower path to files
 * it already has; every other remote session is a legitimate thing to explore.
 */
export function isAgentOwnWorkspace(
  authority: string | undefined,
  agent: { sessionId?: string | null; workspaceName?: string | null; serverHost?: string },
): boolean {
  if (!authority) return false;
  const target = parseAuthority(authority);
  if (target.kind !== 'workspace') return false;
  if (target.serverHost && agent.serverHost && target.serverHost !== agent.serverHost) return false;
  if (agent.sessionId) return target.sessionID === agent.sessionId;
  return !!agent.workspaceName && target.name === agent.workspaceName;
}
