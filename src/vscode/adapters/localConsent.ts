import * as path from 'node:path';
import * as vscode from 'vscode';
import type { ConsentGate, ConsentRequest, LocalCapability } from '../../core/acp/localAccess.js';

const ALWAYS_KEY = 'patapscoRemote.localAccess.always';
const BYPASS_KEY = 'patapscoRemote.localAccess.bypass';
const DETACHED_KEY = 'patapscoRemote.localAccess.detached';
const PROPOSED_SCHEME = 'patapsco-acp-proposed';

type Grants = Record<string, Partial<Record<LocalCapability, boolean>>>;

const forThisSession = new Set<string>();
const proposed = new Map<string, string>();
let providerRegistered = false;
let store: vscode.Memento | undefined;
const announcers = new Set<() => void>();

export function onBypassChanged(cb: () => void): () => void {
  announcers.add(cb);
  return () => announcers.delete(cb);
}

export function initLocalConsent(memento: vscode.Memento): void {
  store = memento;
}

function grants(): Grants {
  return store?.get<Grants>(ALWAYS_KEY, {}) ?? {};
}

export type BypassScope = 'agent' | 'session';

function bypasses(): Record<string, boolean> {
  return store?.get<Record<string, boolean>>(BYPASS_KEY, {}) ?? {};
}

function bypassSlot(scope: BypassScope, id: string): string {
  return `${scope}:${id}`;
}

/** An agent-wide bypass covers every chat; a session one covers only that chat. */
export function isBypassed(agentKey: string, sessionId?: string): boolean {
  const all = bypasses();
  return all[bypassSlot('agent', agentKey)] === true
    || (!!sessionId && all[bypassSlot('session', sessionId)] === true);
}

export function bypassState(): Record<string, boolean> {
  return bypasses();
}

export async function setBypass(scope: BypassScope, id: string, on: boolean): Promise<void> {
  const next = { ...bypasses() };
  if (on) next[bypassSlot(scope, id)] = true;
  else delete next[bypassSlot(scope, id)];
  await store?.update(BYPASS_KEY, next);
  for (const cb of announcers) cb();
}

export function isWorkspaceShared(agentKey: string): boolean {
  return !(store?.get<string[]>(DETACHED_KEY, []) ?? []).includes(agentKey);
}

export async function setWorkspaceShared(agentKey: string, shared: boolean): Promise<void> {
  const rest = (store?.get<string[]>(DETACHED_KEY, []) ?? []).filter((k) => k !== agentKey);
  await store?.update(DETACHED_KEY, shared ? rest : [...rest, agentKey]);
}

function registerProposedProvider(): void {
  if (providerRegistered) return;
  providerRegistered = true;
  vscode.workspace.registerTextDocumentContentProvider(PROPOSED_SCHEME, {
    provideTextDocumentContent: (uri) => proposed.get(uri.path) ?? '',
  });
}

function display(roots: string[], absolutePath: string): string {
  for (const root of roots) {
    if (absolutePath === root || absolutePath.startsWith(root + path.sep)) {
      return path.relative(root, absolutePath) || path.basename(root);
    }
  }
  return absolutePath;
}

const VERB: Record<LocalCapability, string> = { read: 'read', write: 'write', execute: 'run commands' };

// The grant is per capability, not per command/path — the label must say so.
const ALWAYS: Record<LocalCapability, string> = {
  read: 'Always allow this agent to read files',
  write: 'Always allow this agent to write files',
  execute: 'Always allow this agent to run any command',
};

function question(req: ConsentRequest, agentLabel: string, roots: string[]): string {
  const where = roots.length ? path.basename(roots[0]) : 'this window';
  if (req.capability === 'execute') return `Allow ${agentLabel} to run "${req.command}" on this machine?`;
  return `Allow ${agentLabel} to ${VERB[req.capability]} ${display(roots, req.path!)} in ${where}?`;
}

async function showDiff(absolutePath: string, content: string): Promise<void> {
  registerProposedProvider();
  proposed.set(absolutePath, content);
  const right = vscode.Uri.from({ scheme: PROPOSED_SCHEME, path: absolutePath });
  await vscode.commands.executeCommand(
    'vscode.diff',
    vscode.Uri.file(absolutePath),
    right,
    `${path.basename(absolutePath)} — proposed by the agent`,
    { preview: true, preserveFocus: false },
  );
}

/**
 * The gate for every local action: hermes sends no `session/request_permission`
 * for its editor tools, so nothing else asks.
 */
export class WorkspaceConsent implements ConsentGate {
  constructor(
    private readonly agentKey: string,
    private readonly agentLabel: string,
    private readonly roots: string[],
    // Resolved per call: one connection is shared by every chat with this agent.
    private readonly activeSessionId: () => string | undefined,
  ) {}

  async ask(req: ConsentRequest): Promise<boolean> {
    if (isBypassed(this.agentKey, this.activeSessionId())) return true;
    const slot = `${this.agentKey}::${req.capability}`;
    if (forThisSession.has(slot)) return true;
    if (grants()[this.agentKey]?.[req.capability]) return true;

    const canDiff = req.capability === 'write' && !!req.path;
    const chat = this.activeSessionId();
    for (;;) {
      const items = [
        'Allow once',
        'Allow this session',
        ALWAYS[req.capability],
        ...(chat ? ['Bypass permissions'] : []),
        ...(canDiff ? ['Show diff…'] : []),
      ];
      const choice = await vscode.window.showWarningMessage(
        question(req, this.agentLabel, this.roots),
        {
          modal: true,
          detail: `${req.capability === 'execute' ? `Working directory: ${req.cwd}\n\n` : ''}`
            + 'This agent runs on a remote pod. Only what it asks to do on this machine is gated here — '
            + 'its own pod-side tools run unprompted.\n\n'
            + '"Bypass permissions" stops asking in this chat. Change it in the chat\'s Ask list.',
        },
        ...items,
      );
      switch (choice) {
        case 'Allow once': return true;
        case 'Allow this session': forThisSession.add(slot); return true;
        case ALWAYS[req.capability]: await this.remember(req.capability); return true;
        case 'Bypass permissions': await setBypass('session', chat!, true); return true;
        case 'Show diff…': await showDiff(req.path!, req.content ?? ''); continue;
        default: return false;
      }
    }
  }

  private async remember(capability: LocalCapability): Promise<void> {
    const next = { ...grants() };
    next[this.agentKey] = { ...next[this.agentKey], [capability]: true };
    await store?.update(ALWAYS_KEY, next);
  }
}

export async function resetAgentPermissions(): Promise<number> {
  const remembered = Object.keys(grants()).length + Object.keys(bypasses()).length;
  forThisSession.clear();
  await store?.update(ALWAYS_KEY, undefined);
  await store?.update(BYPASS_KEY, undefined);
  return remembered;
}
