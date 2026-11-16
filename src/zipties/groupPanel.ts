import * as vscode from 'vscode';
import { error as logError, warn } from '../log.js';
import type { ZipTiesClient, ZtArtifact, ZtGroup, ZtGroupFile, ZtGroupMessage } from './api.js';
import { showArtifact } from './artifactsPanel.js';
import { feedFor } from './feed.js';
import { groupHtml } from './groupHtml.js';
import { reachZipTies } from './resolve.js';
import { RoomEditorLink, type RoomEditorEntry } from './roomEditor.js';
import { buildLocalAccess, localRoots, servesLocalAccess } from '../vscode/adapters/localAccess.js';
import { bypassState, isWorkspaceShared, onBypassChanged, setBypass, setWorkspaceShared } from '../vscode/adapters/localConsent.js';

const panels = new Map<string, { panel: vscode.WebviewPanel; view: GroupView }>();

/** A room's messages via REST, then live from the `group.<id>` feed topic; posts go through REST. */
/** `threadId`: one of the huddle's threads to show first (the tree's nested rows). */
export async function openGroupPanel(extensionUri: vscode.Uri, serverUrl: string, serverHost: string, groupId: string, title?: string, threadId?: string): Promise<void> {
  const key = `${serverHost}/${groupId}`;
  const existing = panels.get(key);
  if (existing) {
    existing.panel.reveal();
    if (threadId) await existing.view.switchTo(threadId);
    return;
  }
  const { client: api, reason } = await reachZipTies(serverUrl);
  if (!api) {
    void vscode.window.showWarningMessage(`zip-ties is not reachable on ${serverHost}${reason ? `: ${reason}` : ''}.`);
    return;
  }
  const panel = vscode.window.createWebviewPanel(
    'patapscoRemote.ztGroup',
    title ? `Huddle: ${title}` : 'Huddle',
    vscode.ViewColumn.Active,
    { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [extensionUri] },
  );
  const view = new GroupView(api, groupId, panel, extensionUri, serverHost);
  panels.set(key, { panel, view });
  panel.onDidDispose(() => { panels.delete(key); view.dispose(); });
  await view.start();
  if (threadId) await view.switchTo(threadId);
}

interface Outbound {
  type: 'room';
  group: ZtGroup | null;
  threads: ZtGroup[];
  root: string;
  current: string;
  rows: ZtGroupMessage[];
  files: ZtGroupFile[];
  error?: string;
  me?: string;
  editors: Array<RoomEditorEntry & { mine?: boolean }>;
  local: { available: boolean; shared: boolean; folder: string; ask: 'ask' | 'room' };
}

interface Inbound {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  key?: string;
  handle?: string;
  optionId?: string;
  cancel?: boolean;
  action?: 'accept' | 'decline' | 'cancel';
  content?: Record<string, unknown>;
  artifact?: ZtArtifact;
  files?: Array<{ name: string; mime: string; b64: string }>;
  on?: boolean;
  mode?: string;
}

class GroupView {
  private group: ZtGroup | null = null;
  private threads: ZtGroup[] = [];
  private current: string;
  private rows: ZtGroupMessage[] = [];
  private files: ZtGroupFile[] = [];
  private me?: string;
  private unsubscribes: Array<() => void> = [];
  private readonly disposables: vscode.Disposable[] = [];
  private readonly link: RoomEditorLink;

  constructor(
    private readonly api: ZipTiesClient,
    private readonly rootId: string,
    private readonly panel: vscode.WebviewPanel,
    private readonly extensionUri: vscode.Uri,
    private readonly serverHost: string,
  ) {
    this.current = rootId;
    this.link = new RoomEditorLink(api, rootId, () => ({
      cwd: localRoots()[0] || '/workspace',
      windowId: vscode.env.sessionId,
      localAccess: this.lends()
        ? buildLocalAccess(this.key, `the huddle ${this.group?.name ?? ''}`.trim(), { serverHost }, () => undefined)
        : undefined,
    }), () => void this.push());
  }

  private get key(): string {
    return `room:${this.serverHost}/${this.rootId}`;
  }

  private available(): boolean {
    return this.link?.supported !== false && servesLocalAccess({ serverHost: this.serverHost });
  }

  private lends(): boolean {
    return this.available() && isWorkspaceShared(this.key);
  }

  async start(): Promise<void> {
    this.panel.webview.html = groupHtml(
      this.panel.webview.cspSource,
      this.panel.webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'assets', 'marked.min.js')).toString(),
    );
    this.disposables.push(this.panel.webview.onDidReceiveMessage((msg: Inbound) => {
      if (msg.type === 'ready') { void this.push(); return; }
      if (msg.type === 'post' && (msg.text?.trim() || msg.files?.length)) { void this.post((msg.text || '').trim(), msg.files || []); return; }
      if (msg.type === 'switch' && msg.id) { void this.switchTo(msg.id); return; }
      if (msg.type === 'refresh') { void this.load(); return; }
      if (msg.type === 'answerPermission' && msg.key) { void this.answer(msg.key, msg.optionId, msg.cancel === true); return; }
      if (msg.type === 'answerElicitation' && msg.key) { void this.answer(msg.key, undefined, false, msg.action, msg.content); return; }
      if (msg.type === 'newThread') { void this.newThread(msg.name || ''); return; }
      if (msg.type === 'stop') { void this.stop(msg.handle); return; }
      if (msg.type === 'release') { void this.release(); return; }
      if (msg.type === 'openArtifact' && msg.artifact) { showArtifact(this.extensionUri, this.api, msg.artifact); return; }
      if (msg.type === 'shareWorkspace') { void setWorkspaceShared(this.key, msg.on === true).then(() => { this.link.restart(); void this.push(); }); return; }
      if (msg.type === 'setAsk') { void setBypass('agent', this.key, msg.mode === 'room'); return; }
    }));
    const off = onBypassChanged(() => void this.push());
    this.disposables.push({ dispose: () => { off(); } });
    this.link.start();
    void this.api.whoami().then((p) => { this.me = p.id; }).catch(() => undefined);
    await this.load();
    this.follow();
  }

  private async load(): Promise<void> {
    try {
      const [group, threads, rows, files] = await Promise.all([
        this.api.group(this.current),
        this.current === this.rootId ? this.api.groupThreads(this.rootId) : Promise.resolve(this.threads),
        this.api.groupMessages(this.current),
        this.api.groupFiles(this.current).catch(() => []),
      ]);
      this.group = group;
      this.threads = threads;
      this.rows = rows;
      this.files = files;
      this.panel.title = `Huddle: ${group.name}`;
      await this.push();
    } catch (err) {
      logError(`group ${this.current} on ${this.api.host}`, err);
      await this.push(err instanceof Error ? err.message : String(err));
    }
  }

  private follow(): void {
    for (const u of this.unsubscribes) u();
    const feed = feedFor(this.api);
    this.unsubscribes = [
      feed.subscribe(`group.${this.current}`, (items) => {
        this.rows = (items as ZtGroupMessage[]).slice().sort((a, b) => a.seq - b.seq);
        void this.push();
      }),
      feed.subscribe(`group.${this.current}.files`, (items) => {
        this.files = items as ZtGroupFile[];
        void this.push();
      }),
    ];
  }

  async switchTo(id: string): Promise<void> {
    if (id !== this.rootId && !this.threads.some((t) => t.id === id)) return;
    this.current = id;
    this.rows = [];
    await this.load();
    this.follow();
  }

  private async post(text: string, files: Array<{ name: string; mime: string; b64: string }>): Promise<void> {
    try {
      const ids: string[] = [];
      for (const f of files) ids.push((await this.api.uploadGroupAttachment(this.current, f.name, f.mime, Buffer.from(f.b64, 'base64'))).id);
      await this.api.postGroupMessage(this.current, text, ids);
    } catch (err) {
      warn(`post to group ${this.current}: ${err instanceof Error ? err.message : String(err)}`);
      void vscode.window.showErrorMessage(`Could not post: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async answer(
    key: string,
    optionId?: string,
    cancel = false,
    action?: 'accept' | 'decline' | 'cancel',
    content?: Record<string, unknown>,
  ): Promise<void> {
    try {
      const body = action
        ? { answer: { action, ...(action === 'accept' ? { content: content ?? {} } : {}) } }
        : { option_id: cancel ? null : (optionId ?? null) };
      await this.api.answerGroupPermission(this.current, key, body);
      await this.load();
    } catch (err) {
      void vscode.window.showErrorMessage(`Could not answer: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async newThread(name: string): Promise<void> {
    if (!name.trim()) {
      const typed = await vscode.window.showInputBox({ prompt: 'Name the new thread', placeHolder: 'Thread' });
      if (typed === undefined) return;
      name = typed;
    }
    try {
      const thread = await this.api.newGroupThread(this.rootId, name.trim() || 'Thread');
      this.threads = [...this.threads, thread];
      await this.switchTo(thread.id);
    } catch (err) {
      void vscode.window.showErrorMessage(`Could not start a thread: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async stop(handle?: string): Promise<void> {
    try {
      await this.api.stopGroup(this.current, handle);
    } catch (err) {
      void vscode.window.showErrorMessage(`Could not stop: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async release(): Promise<void> {
    try {
      await this.api.releaseGroup(this.current);
    } catch (err) {
      void vscode.window.showErrorMessage(`Could not release: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private push(error?: string): Thenable<boolean> {
    const roots = localRoots();
    const editors = this.link.clients.map((c) => ({ ...c, mine: c.person?.id === this.me && !!c.workspace && roots.includes(c.workspace) && this.lends() }));
    const folder = roots.length > 1 ? `${roots.length} folders` : roots[0]?.split(/[\\/]/).filter(Boolean).pop() ?? '';
    const local = { available: this.available(), shared: this.lends(), folder, ask: bypassState()[`agent:${this.key}`] ? 'room' as const : 'ask' as const };
    const out: Outbound = { type: 'room', group: this.group, threads: this.threads, root: this.rootId, current: this.current, rows: this.rows, files: this.files, error, me: this.me, editors, local };
    return this.panel.webview.postMessage(out);
  }

  dispose(): void {
    this.link.dispose();
    for (const u of this.unsubscribes) u();
    for (const d of this.disposables) d.dispose();
  }
}
