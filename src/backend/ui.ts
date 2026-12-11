import * as path from 'node:path';
import * as vscode from 'vscode';
import type { HostClient } from '../core/backend/hostClient.js';
import type { ConsentAnswer, ConsentRequest } from '../core/consent.js';
import { consentPolicy, setBypass, setWorkspaceShared, WorkspaceConsent, type BypassScope } from '../vscode/adapters/localConsent.js';
import { localRoots } from '../vscode/adapters/localAccess.js';
import { openZtArtifacts, openZtTerminal } from '../chatPanel.js';
import { reachable } from '../zipties/reachable.js';
import { saveWindowState } from './host.js';

interface PermissionOption {
  optionId: string;
  name: string;
  kind?: string;
}

interface PermissionAsk {
  agent?: string;
  title?: string;
  options?: PermissionOption[];
  delegation?: { role?: string; worker?: string; tools?: string[] };
}

async function askPermission(ask: PermissionAsk): Promise<string | null> {
  const options = ask.options ?? [];
  const title = ask.title || 'a tool call';
  if (!ask.delegation) {
    if (!options.length) return null;
    const picked = await vscode.window.showQuickPick(
      options.map((o) => ({ label: o.name, optionId: o.optionId })),
      { title: `Agent wants to run: ${title}`, placeHolder: 'Choose how to respond' },
    );
    return picked ? picked.optionId : null;
  }
  const d = ask.delegation;
  const allow = options.find((o) => o.kind === 'allow_once' || o.kind === 'allow_always') ?? options[0];
  const reject = options.find((o) => o.kind?.startsWith('reject'));
  if (!allow) return null;
  const choice = await vscode.window.showWarningMessage(
    title,
    {
      modal: true,
      detail: `A sub-agent of ${ask.agent || 'the agent'}${d.role ? ` (${d.role})` : ''} asks to use this editor's tools: ${(d.tools || []).join(', ') || 'files and terminals'}.\n\n`
        + 'While allowed, its reads, writes and commands arrive here exactly like the agent\'s own and are gated by the same prompts. Revoke at any time from the banner in the chat.',
    },
    allow.name,
    ...(reject ? [reject.name] : []),
  );
  if (choice === allow.name) return allow.optionId;
  return reject && choice === reject.name ? reject.optionId : null;
}

interface ConsentAsk {
  agentKey: string;
  agent?: string;
  sessionId?: string;
  request: ConsentRequest;
}

interface Open {
  surface: 'artifacts' | 'terminal';
  server: string;
  host?: string;
  sessionId: string;
  title?: string;
  /** artifacts: the one a chat's artifact card opened */
  artifactId?: string;
}

function hostOf(serverUrl: string): string {
  try { return new URL(serverUrl).host; } catch { return serverUrl; }
}

let waiting = 0;
let bell: vscode.StatusBarItem | undefined;

function showBell(): void {
  if (!bell) return;
  bell.text = `$(bell) ${waiting > 1 ? `${waiting} questions` : 'an agent is'} waiting for you`;
  if (waiting > 0) bell.show(); else bell.hide();
}

async function whileWaiting<T>(answer: () => Promise<T>): Promise<T> {
  waiting++;
  showBell();
  try {
    return await answer();
  } finally {
    waiting--;
    showBell();
  }
}

/** The host's `ui/*` requests: what only this window can show or decide (docs/zip-ties-client-backend.md). */
export function registerUiHandlers(host: HostClient, ctx: vscode.ExtensionContext, hooks: { pushPolicy(): Promise<void> }): void {
  if (!bell) {
    bell = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 1000);
    bell.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    ctx.subscriptions.push(bell);
  }
  host.handle('ui/permission', (p) => whileWaiting(async () => ({ optionId: await askPermission(p as PermissionAsk) })));

  host.handle('ui/consent', (p) => whileWaiting(async () => {
    const ask = p as ConsentAsk;
    const label = ask.agent || ask.agentKey.split('/').pop() || 'the agent';
    const allowed = await new WorkspaceConsent(ask.agentKey, label, localRoots(), () => ask.sessionId).ask(ask.request);
    void hooks.pushPolicy().catch(() => undefined);
    return { allowed, policy: consentPolicy() } satisfies ConsentAnswer;
  }));

  host.handle('ui/confirm', async (p) => {
    const { message, action, detail } = p as { message: string; action: string; detail?: string };
    const choice = await vscode.window.showWarningMessage(message, { modal: true, detail }, action);
    return { ok: choice === action };
  });

  host.handle('ui/openText', async (p) => {
    const { content, language } = p as { content: string; language?: string };
    const doc = await vscode.workspace.openTextDocument({ content, language: language || 'log' });
    await vscode.window.showTextDocument(doc, { preview: true });
    return {};
  });

  host.handle('ui/open', async (p) => {
    const o = p as Open;
    const serverHost = o.host || hostOf(o.server);
    if (o.surface === 'artifacts') await openZtArtifacts(ctx.extensionUri, o.server, serverHost, o.sessionId, o.title, o.artifactId);
    else if (o.surface === 'terminal') await openZtTerminal(o.server, serverHost, o.sessionId, o.title || 'agent');
    return {};
  });

  host.handle('ui/openExternal', async (p) => {
    const { url } = p as { url: string };
    if (/^http:\/\/127\.0\.0\.1:\d+\//.test(url)) await vscode.env.openExternal(await reachable(url));
    return {};
  });

  host.handle('ui/workspace', async (p) => {
    if ((p as { action?: string }).action === 'reload') await vscode.commands.executeCommand('workbench.action.reloadWindow');
    return {};
  });

  host.handle('ui/notify', (p) => {
    const { level, message } = p as { level?: string; message: string };
    if (level === 'error') void vscode.window.showErrorMessage(message);
    else if (level === 'warning') void vscode.window.showWarningMessage(message);
    else void vscode.window.showInformationMessage(message);
    return {};
  });

  host.handle('ui/reveal', async () => {
    await vscode.commands.executeCommand('patapscoRemote.chatDock.focus');
    return {};
  });

  host.handle('ui/state', async (p) => {
    await saveWindowState(p);
    return {};
  });

  host.handle('ui/readOpen', (p) => {
    const want = path.resolve((p as { path: string }).path);
    const doc = vscode.workspace.textDocuments.find((d) => (d.uri.scheme === 'file' ? d.uri.fsPath : d.uri.path) === want);
    return { text: doc ? doc.getText() : null };
  });

  host.handle('ui/setBypass', async (p) => {
    const { scope, id, on } = p as { scope: BypassScope; id: string; on: boolean };
    await setBypass(scope, id, on);
    await hooks.pushPolicy();
    return {};
  });

  host.handle('ui/setShared', async (p) => {
    const { agentKey, on } = p as { agentKey: string; on: boolean };
    await setWorkspaceShared(agentKey, on);
    await hooks.pushPolicy();
    return {};
  });
}
