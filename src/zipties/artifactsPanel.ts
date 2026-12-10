import * as vscode from 'vscode';
import { warn } from '../log.js';
import type { ZipTiesClient, ZtArtifact } from './api.js';

const panels = new Map<string, { panel: vscode.WebviewPanel; view: ArtifactsView }>();
const MAX_PREVIEW_BYTES = 24 * 1024 * 1024;
const TEXT_KINDS = new Set(['text', 'code', 'json', 'markdown']);
const IMAGE_KINDS = new Set(['image', 'svg']);

interface ArtifactView {
  id: string;
  title: string;
  filename: string;
  kind: string;
  mime: string;
  size: number;
  rev: number;
  created_at?: string;
}

function view(a: ZtArtifact): ArtifactView {
  return {
    id: a.id,
    title: a.title || a.filename,
    filename: a.filename,
    kind: a.kind,
    mime: a.mime,
    size: a.size,
    rev: a.rev,
    created_at: a.created_at,
  };
}

/** One conversation's artifacts: a list, and a preview that is safe for agent-written HTML (21 §4). */
export async function showArtifacts(
  extensionUri: vscode.Uri,
  api: ZipTiesClient,
  sessionId: string,
  title?: string,
  selectId?: string,
): Promise<void> {
  const key = `${api.host}/artifacts/${sessionId}`;
  const existing = panels.get(key);
  if (existing) {
    existing.panel.reveal();
    if (selectId) await existing.view.show(selectId);
    return;
  }
  const panel = vscode.window.createWebviewPanel(
    'patapscoRemote.artifacts',
    title ? `Artifacts: ${title}` : 'Artifacts',
    vscode.ViewColumn.Active,
    { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [extensionUri] },
  );
  const view_ = new ArtifactsView(api, sessionId, panel);
  panels.set(key, { panel, view: view_ });
  panel.onDidDispose(() => { panels.delete(key); view_.dispose(); });
  view_.start(selectId);
}

/** One artifact a room's Files row points at, without a session-scoped listing. */
export function showArtifact(extensionUri: vscode.Uri, api: ZipTiesClient, artifact: ZtArtifact): void {
  const key = `${api.host}/artifact/${artifact.id}`;
  const existing = panels.get(key);
  if (existing) { existing.panel.reveal(); return; }
  const panel = vscode.window.createWebviewPanel(
    'patapscoRemote.artifacts',
    `Artifact: ${artifact.title || artifact.filename}`,
    vscode.ViewColumn.Active,
    { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [extensionUri] },
  );
  const view_ = new ArtifactsView(api, undefined, panel, artifact);
  panels.set(key, { panel, view: view_ });
  panel.onDidDispose(() => { panels.delete(key); view_.dispose(); });
  view_.start();
}

class ArtifactsView {
  private items: ZtArtifact[] = [];
  private selected?: string;
  private last: Record<string, unknown> = {};
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly api: ZipTiesClient,
    private readonly sessionId: string | undefined,
    private readonly panel: vscode.WebviewPanel,
    private readonly seed?: ZtArtifact,
  ) {}

  start(selectId?: string): void {
    this.panel.webview.html = artifactsHtml(nonce());
    this.disposables.push(this.panel.webview.onDidReceiveMessage((msg: { type: string; id?: string }) => {
      if (msg.type === 'ready') { void this.post(this.last); return; }
      if (msg.type === 'refresh') { void this.load(this.selected); return; }
      if (msg.type === 'select' && msg.id) { void this.select(msg.id); return; }
      if (msg.type === 'save' && msg.id) { void this.save(msg.id); return; }
      if (msg.type === 'delete' && msg.id) { void this.remove(msg.id); return; }
    }));
    void this.load(selectId);
  }

  /** Selects `id` (an artifact a chat's card opened), listing again when it is newer than the list. */
  async show(id: string): Promise<void> {
    if (this.items.some((a) => a.id === id)) await this.select(id);
    else await this.load(id);
  }

  private async load(selectId?: string): Promise<void> {
    try {
      if (this.seed) {
        this.items = [await this.api.artifact(this.seed.id)];
        this.selected = this.seed.id;
        await this.preview(this.seed.id);
        return;
      }
      if (!this.sessionId) return;
      this.items = await this.api.artifacts(this.sessionId);
      const id = selectId && this.items.some((a) => a.id === selectId) ? selectId : this.items[0]?.id;
      this.selected = id;
      await this.preview(id);
    } catch (err) {
      warn(`artifacts for ${this.sessionId}: ${err instanceof Error ? err.message : String(err)}`);
      await this.post({ error: err instanceof Error ? err.message : String(err) });
    }
  }

  private async select(id: string): Promise<void> {
    this.selected = id;
    await this.preview(id);
  }

  private async preview(id: string | undefined): Promise<void> {
    const rec = this.items.find((a) => a.id === id);
    if (!rec) { await this.post({ items: this.items.map(view), selected: null, preview: null }); return; }
    await this.post({ items: this.items.map(view), selected: view(rec), error: null, preview: previewable(rec) ? { kind: 'loading' } : { kind: 'none' } });
    try {
      if (!previewable(rec)) {
        await this.post({ items: this.items.map(view), selected: view(rec), preview: { kind: 'none' } });
        return;
      }
      const content = await this.api.artifactContent(rec.id);
      if (this.selected !== rec.id) return;
      const preview = renderable(rec, content.mime, content.bytes);
      await this.post({ items: this.items.map(view), selected: view(rec), preview });
    } catch (err) {
      warn(`artifact ${rec.id} preview: ${err instanceof Error ? err.message : String(err)}`);
      if (this.selected !== rec.id) return;
      await this.post({ items: this.items.map(view), selected: view(rec), preview: { kind: 'error', text: err instanceof Error ? err.message : String(err) } });
    }
  }

  private async save(id: string): Promise<void> {
    const rec = this.items.find((a) => a.id === id);
    if (!rec) return;
    const target = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(rec.filename), saveLabel: 'Save artifact' });
    if (!target) return;
    try {
      const content = await this.api.artifactContent(id);
      await vscode.workspace.fs.writeFile(target, content.bytes);
    } catch (err) {
      void vscode.window.showErrorMessage(`Could not save ${rec.filename}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async remove(id: string): Promise<void> {
    const rec = this.items.find((a) => a.id === id);
    if (!rec) return;
    const yes = 'Delete';
    const choice = await vscode.window.showWarningMessage(`Delete "${rec.title || rec.filename}"?`, { modal: true }, yes);
    if (choice !== yes) return;
    try {
      await this.api.deleteArtifact(id);
      await this.load();
    } catch (err) {
      void vscode.window.showErrorMessage(`Delete failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private post(payload: Record<string, unknown>): Thenable<boolean> {
    this.last = { ...this.last, ...payload };
    return this.panel.webview.postMessage({ type: 'artifacts', ...payload });
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
  }
}

function previewable(a: ZtArtifact): boolean {
  return (TEXT_KINDS.has(a.kind) && a.size <= MAX_PREVIEW_BYTES)
    || (IMAGE_KINDS.has(a.kind) && a.size <= MAX_PREVIEW_BYTES)
    || (a.kind === 'audio' && a.size <= MAX_PREVIEW_BYTES)
    || (a.kind === 'video' && a.size <= MAX_PREVIEW_BYTES)
    || (a.kind === 'html' && a.size <= MAX_PREVIEW_BYTES);
}

function renderable(rec: ZtArtifact, mime: string, bytes: Uint8Array): Record<string, unknown> {
  if (rec.kind === 'html') return { kind: 'html', text: new TextDecoder().decode(bytes) };
  if (rec.kind === 'svg' || IMAGE_KINDS.has(rec.kind)) return { kind: 'image', dataUrl: dataUrl(mime, bytes) };
  if (rec.kind === 'audio') return { kind: 'audio', dataUrl: dataUrl(mime, bytes) };
  if (rec.kind === 'video') return { kind: 'video', dataUrl: dataUrl(mime, bytes) };
  if (TEXT_KINDS.has(rec.kind) || mime.startsWith('text/')) return { kind: 'text', text: new TextDecoder().decode(bytes) };
  return { kind: 'none' };
}

function dataUrl(mime: string, bytes: Uint8Array): string {
  return `data:${mime || 'application/octet-stream'};base64,${Buffer.from(bytes).toString('base64')}`;
}

function nonce(): string {
  return Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
}

/** One template literal with an inline script: escapes inside it must be doubled (see settingsHtml). */
export function artifactsHtml(n: string): string {
  return /*html*/ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${n}'; script-src 'nonce-${n}'; img-src data: blob:; media-src data: blob:; frame-src blob:; font-src data:;">
<style nonce="${n}">
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); margin: 0; height: 100vh; display: flex; flex-direction: column; }
  header { display: flex; gap: 8px; align-items: center; padding: 8px 12px; border-bottom: 1px solid var(--vscode-widget-border, rgba(128,128,128,.3)); }
  header h1 { font-size: 1.05em; margin: 0; flex: 1; }
  button { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: none; border-radius: 2px; padding: 3px 10px; cursor: pointer; }
  button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  main { flex: 1; display: flex; min-height: 0; }
  nav { width: 260px; overflow-y: auto; border-right: 1px solid var(--vscode-widget-border, rgba(128,128,128,.3)); }
  .item { padding: 7px 12px; cursor: pointer; border-bottom: 1px solid var(--vscode-widget-border, rgba(128,128,128,.15)); }
  .item:hover { background: var(--vscode-list-hoverBackground); }
  .item.active { background: var(--vscode-list-activeSelectionBackground); color: var(--vscode-list-activeSelectionForeground); }
  .item .name { font-weight: 600; word-break: break-word; }
  .item .meta { font-size: .78em; opacity: .7; }
  section { flex: 1; min-width: 0; overflow: auto; padding: 10px 14px; }
  iframe { width: 100%; height: calc(100vh - 90px); border: 1px solid var(--vscode-widget-border, rgba(128,128,128,.3)); background: white; }
  img, video { max-width: 100%; max-height: calc(100vh - 110px); }
  audio { width: 100%; }
  pre { white-space: pre-wrap; word-break: break-word; background: var(--vscode-textCodeBlock-background); padding: 10px; border-radius: 3px; }
  .empty { color: var(--vscode-descriptionForeground); padding: 20px; }
  .error { color: var(--vscode-errorForeground); padding: 8px 12px; }
</style>
</head>
<body>
<header><h1 id="title">Artifacts</h1>
  <button id="refresh">Refresh</button>
  <button id="save" class="primary" disabled>Save…</button>
  <button id="delete" disabled>Delete</button>
</header>
<div id="error" class="error" hidden></div>
<main><nav id="list"><div class="empty">Loading…</div></nav><section id="preview"><div class="empty">Select an artifact.</div></section></main>
<script nonce="${n}">
  const vscode = acquireVsCodeApi();
  let state = { items: [], selected: null, preview: null };
  let objectUrl = null;
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function size(n) { if (n == null) return ''; const u = ['B','KB','MB','GB']; let i = 0; while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; } return n.toFixed(i ? 1 : 0) + ' ' + u[i]; }
  function render() {
    const err = document.getElementById('error');
    if (state.error) { err.hidden = false; err.textContent = state.error; } else { err.hidden = true; }
    const list = document.getElementById('list');
    list.innerHTML = state.items.length ? state.items.map((a) =>
      '<div class="item' + (a.id === state.selectedId ? ' active' : '') + '" data-id="' + esc(a.id) + '">' +
      '<div class="name">' + esc(a.title) + '</div>' +
      '<div class="meta">' + esc(a.kind) + ' · ' + esc(size(a.size)) + (a.rev > 1 ? ' · rev ' + a.rev : '') + '</div></div>'
    ).join('') : '<div class="empty">Nothing published in this conversation.</div>';
    const sel = state.selected;
    document.getElementById('title').textContent = sel ? sel.title : 'Artifacts';
    document.getElementById('save').disabled = !sel;
    document.getElementById('delete').disabled = !sel;
    if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = null; }
    const box = document.getElementById('preview');
    const p = state.preview || {};
    if (!sel) { box.innerHTML = '<div class="empty">Select an artifact.</div>'; return; }
    if (p.kind === 'loading') { box.innerHTML = '<div class="empty">Loading ' + esc(sel.filename) + ' (' + esc(size(sel.size)) + ')…</div>'; return; }
    if (p.kind === 'error') { box.innerHTML = '<div class="error">Could not load the preview: ' + esc(p.text) + '</div>'; return; }
    if (p.kind === 'html') {
      box.innerHTML = '<iframe id="frame" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>';
      const doc = '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \\'none\\'; img-src data: blob:; style-src \\'unsafe-inline\\' data:; script-src \\'unsafe-inline\\' data: blob:; media-src data: blob:; font-src data:; connect-src \\'none\\'">' + p.text;
      objectUrl = URL.createObjectURL(new Blob([doc], { type: 'text/html' }));
      document.getElementById('frame').src = objectUrl;
    } else if (p.kind === 'image') {
      box.innerHTML = '<img alt="" src="' + p.dataUrl + '">';
    } else if (p.kind === 'audio') {
      box.innerHTML = '<audio controls src="' + p.dataUrl + '"></audio>';
    } else if (p.kind === 'video') {
      box.innerHTML = '<video controls src="' + p.dataUrl + '"></video>';
    } else if (p.kind === 'text') {
      box.innerHTML = '<pre>' + esc(p.text) + '</pre>';
    } else {
      box.innerHTML = '<div class="empty">' + esc(sel.mime) + ' · ' + esc(size(sel.size)) + ' — save it to open it.</div>';
    }
  }
  document.getElementById('list').addEventListener('click', (e) => {
    const row = e.target.closest('[data-id]');
    if (row) vscode.postMessage({ type: 'select', id: row.dataset.id });
  });
  document.getElementById('refresh').addEventListener('click', () => vscode.postMessage({ type: 'refresh' }));
  document.getElementById('save').addEventListener('click', () => { if (state.selected) vscode.postMessage({ type: 'save', id: state.selected.id }); });
  document.getElementById('delete').addEventListener('click', () => { if (state.selected) vscode.postMessage({ type: 'delete', id: state.selected.id }); });
  window.addEventListener('message', (ev) => {
    const msg = ev.data;
    if (msg && msg.type === 'artifacts') {
      state = { ...state, ...msg, items: msg.items || state.items, selectedId: msg.selected ? msg.selected.id : state.selectedId };
      if (msg.preview !== undefined) state.preview = msg.preview;
      if (msg.error !== undefined) state.error = msg.error;
      render();
    }
  });
  vscode.postMessage({ type: 'ready' });
</script>
</body>
</html>`;
}
