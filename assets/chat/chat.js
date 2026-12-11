(function () {
  const vscode = acquireVsCodeApi();
  const root = document.getElementById('root');

  let state = { selected: null, selectedKey: null, sub: '', status: { kind: 'probing' }, protocol: null, agents: [], sessions: [], sessionId: null, messages: [], streaming: false };
  let showClients = false;
  let showAsk = false;
  let showHistory = false;
  let sessionQuery = '';
  let sessionSearchFocused = false;
  let focusComposerNext = false;
  let allProjects = false;
  let agentsCollapsed = false;
  let attachments = [];
  let zoom = null;
  // One draft per conversation: text survives a reload (webview state), attachments only the window's life.
  const drafts = new Map(Object.entries((vscode.getState() || {}).drafts || {}).map(([k, text]) => [k, { text, attachments: [] }]));
  const draftKey = (st) => (st && st.selectedKey ? st.selectedKey + '/' + (st.sessionId || 'new') : null);
  function keepDrafts() {
    const text = {};
    for (const [k, d] of drafts) if (d.text) text[k] = d.text;
    vscode.setState(Object.assign({}, vscode.getState() || {}, { drafts: text }));
  }
  function stashDraft(key) {
    const input = elComposer.querySelector('#input');
    if (!key || !input) return;
    if (input.value || attachments.length) drafts.set(key, { text: input.value, attachments: attachments.slice() });
    else drafts.delete(key);
    keepDrafts();
  }
  function loadDraft(key) {
    const input = elComposer.querySelector('#input');
    if (!input) return;
    const d = (key && drafts.get(key)) || { text: '', attachments: [] };
    input.value = d.text;
    attachments = d.attachments.slice();
    input.style.height = 'auto'; if (d.text) input.style.height = Math.min(input.scrollHeight, 192) + 'px';
    renderChips();
  }
  /** The conversation on screen changed: its draft comes back. A new chat that just got its session keeps what is typed. */
  function switchDraft(prev, next) {
    const from = draftKey(prev); const to = draftKey(next);
    if (from === to) return;
    stashDraft(from);
    if (from && to && !prev.sessionId && prev.selectedKey === next.selectedKey && prev.streaming && !drafts.has(to)) {
      drafts.set(to, drafts.get(from) || { text: '', attachments: [] });
      drafts.delete(from);
      keepDrafts();
    }
    loadDraft(to);
  }

  const PATHS = {
    plus: '<path stroke-linecap="round" stroke-linejoin="round" d="M12 4.5v15m7.5-7.5h-15"/>',
    clock: '<path stroke-linecap="round" stroke-linejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z"/>',
    'check-circle': '<path stroke-linecap="round" stroke-linejoin="round" d="M9 12.75 11.25 15 15 9.75M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z"/>',
    'exclamation-triangle': '<path stroke-linecap="round" stroke-linejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.007v.008H12v-.008Z"/>',
    'arrow-left': '<path stroke-linecap="round" stroke-linejoin="round" d="M10.5 19.5 3 12m0 0 7.5-7.5M3 12h18"/>',
    'pencil-square': '<path stroke-linecap="round" stroke-linejoin="round" d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0 1 15.75 21H5.25A2.25 2.25 0 0 1 3 18.75V8.25A2.25 2.25 0 0 1 5.25 6H10"/>',
    trash: '<path stroke-linecap="round" stroke-linejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0"/>',
    'paper-airplane': '<path stroke-linecap="round" stroke-linejoin="round" d="M6 12 3.269 3.125A59.769 59.769 0 0 1 21.485 12 59.768 59.768 0 0 1 3.27 20.875L5.999 12Zm0 0h7.5"/>',
    stop: '<path stroke-linecap="round" stroke-linejoin="round" d="M5.25 7.5A2.25 2.25 0 0 1 7.5 5.25h9a2.25 2.25 0 0 1 2.25 2.25v9a2.25 2.25 0 0 1-2.25 2.25h-9a2.25 2.25 0 0 1-2.25-2.25v-9Z"/>',
    'arrow-up-tray': '<path stroke-linecap="round" stroke-linejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5m-13.5-9L12 3m0 0 4.5 4.5M12 3v13.5"/>',
    'arrow-path': '<path stroke-linecap="round" stroke-linejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99"/>',
    'command-line': '<path stroke-linecap="round" stroke-linejoin="round" d="M6.75 7.5l3 2.25-3 2.25m4.5 0h3m-9 8.25h13.5A2.25 2.25 0 0 0 21 18V6a2.25 2.25 0 0 0-2.25-2.25H5.25A2.25 2.25 0 0 0 3 6v12a2.25 2.25 0 0 0 2.25 2.25Z"/>',
    'arrow-right-on-rectangle': '<path stroke-linecap="round" stroke-linejoin="round" d="M15.75 9V5.25A2.25 2.25 0 0 0 13.5 3h-6a2.25 2.25 0 0 0-2.25 2.25v13.5A2.25 2.25 0 0 0 7.5 21h6a2.25 2.25 0 0 0 2.25-2.25V15M12 9l3 3m0 0-3 3m3-3H2.25"/>',
    files: '<path stroke-linecap="round" stroke-linejoin="round" d="M2.25 12.75V12A2.25 2.25 0 0 1 4.5 9.75h15A2.25 2.25 0 0 1 21.75 12v.75m-8.69-6.44-2.12-2.12a1.5 1.5 0 0 0-1.061-.44H4.5A2.25 2.25 0 0 0 2.25 6v12a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18V9a2.25 2.25 0 0 0-2.25-2.25h-5.379a1.5 1.5 0 0 1-1.06-.44Z"/>',
    link: '<path stroke-linecap="round" stroke-linejoin="round" d="M13.19 8.688a4.5 4.5 0 0 1 1.242 7.244l-4.5 4.5a4.5 4.5 0 0 1-6.364-6.364l1.757-1.757m13.35-.622 1.757-1.757a4.5 4.5 0 0 0-6.364-6.364l-4.5 4.5a4.5 4.5 0 0 0 1.242 7.244"/>',
    'shield-check': '<path stroke-linecap="round" stroke-linejoin="round" d="M9 12.75 11.25 15 15 9.75m-3-7.036A11.959 11.959 0 0 1 3.598 6 11.99 11.99 0 0 0 3 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285Z"/>',
    bolt: '<path stroke-linecap="round" stroke-linejoin="round" d="m3.75 13.5 10.5-11.25L12 10.5h8.25L9.75 21.75 12 13.5H3.75Z"/>',
    'arrow-up': '<path stroke-linecap="round" stroke-linejoin="round" d="M4.5 10.5 12 3m0 0 7.5 7.5M12 3v18"/>',
    'computer-desktop': '<path stroke-linecap="round" stroke-linejoin="round" d="M9 17.25v1.007a3 3 0 0 1-.879 2.122L7.5 21h9l-.621-.621A3 3 0 0 1 15 18.257V17.25m6-12V15a2.25 2.25 0 0 1-2.25 2.25H5.25A2.25 2.25 0 0 1 3 15V5.25m18 0A2.25 2.25 0 0 0 18.75 3H5.25A2.25 2.25 0 0 0 3 5.25m18 0V12a2.25 2.25 0 0 1-2.25 2.25H5.25A2.25 2.25 0 0 1 3 12V5.25"/>',
    terminal: '<path stroke-linecap="round" stroke-linejoin="round" d="M6.75 7.5l3 2.25-3 2.25m4.5 0h3m-9 8.25h13.5A2.25 2.25 0 0 0 21 18V6a2.25 2.25 0 0 0-2.25-2.25H5.25A2.25 2.25 0 0 0 3 6v12a2.25 2.25 0 0 0 2.25 2.25Z"/>',
  };
  function icon(name) {
    return '<svg class="agent-chat-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">' + (PATHS[name] || '') + '</svg>';
  }

  const TOOL_ICON = { running: 'arrow-path', error: 'exclamation-triangle', done: 'check-circle' };
  const KIND_ICON = { read: 'arrow-right-on-rectangle', edit: 'pencil-square', execute: 'command-line' };

  const CODICONS = {
    'comment-discussion': '<path d="M14.56 7.44C14.28 7.16 13.9 7 13.5 7H13V4c0-1.1-.9-2-2-2H3c-1.1 0-2 .9-2 2v5c0 1.1.9 2 2 2v1c0 .82.93 1.29 1.59.81L7 11.05v.45A1.499 1.499 0 0 0 8.5 13h1.79l1.86 1.85c.04.05.1.09.16.11.06.03.12.04.19.04s.13-.01.19-.04c.09-.04.17-.1.23-.18.05-.08.08-.18.08-.28V13h.5a1.499 1.499 0 0 0 1.5-1.5v-3c0-.4-.16-.78-.44-1.06ZM6.75 10 4 12v-2H3c-.55 0-1-.45-1-1V4c0-.55.45-1 1-1h8c.55 0 1 .45 1 1v3H8.5A1.499 1.499 0 0 0 7 8.5V10h-.25ZM14 11.5c0 .13-.05.26-.15.35a.47.47 0 0 1-.35.15h-1a.47.47 0 0 0-.35.15.47.47 0 0 0-.15.35v.79l-1.15-1.14a.355.355 0 0 0-.16-.11.406.406 0 0 0-.19-.04h-2a.47.47 0 0 1-.35-.15.47.47 0 0 1-.15-.35v-3c0-.13.05-.26.15-.35.09-.1.22-.15.35-.15h5c.13 0 .26.05.35.15.1.09.15.22.15.35v3Z"/>',
    'chevron-down': '<path d="m3.146 5.854 4.5 4.5a.5.5 0 0 0 .707 0l4.5-4.5a.5.5 0 0 0-.707-.707L8 9.293 3.854 5.147a.5.5 0 0 0-.708.707Z"/>',
    folder: '<path d="M2 4.5V6H5.58579C5.71839 6 5.84557 5.94732 5.93934 5.85355L7.29289 4.5L5.93934 3.14645C5.84557 3.05268 5.71839 3 5.58579 3H3.5C2.67157 3 2 3.67157 2 4.5ZM1 4.5C1 3.11929 2.11929 2 3.5 2H5.58579C5.98361 2 6.36514 2.15804 6.64645 2.43934L8.20711 4H12.5C13.8807 4 15 5.11929 15 6.5V11.5C15 12.8807 13.8807 14 12.5 14H3.5C2.11929 14 1 12.8807 1 11.5V4.5ZM2 7V11.5C2 12.3284 2.67157 13 3.5 13H12.5C13.3284 13 14 12.3284 14 11.5V6.5C14 5.67157 13.3284 5 12.5 5H8.20711L6.64645 6.56066C6.36514 6.84197 5.98361 7 5.58579 7H2Z"/>',
    copy: '<path d="M3 5V12.73C2.4 12.38 2 11.74 2 11V5C2 2.79 3.79 1 6 1H9C9.74 1 10.38 1.4 10.73 2H6C4.35 2 3 3.35 3 5ZM11 15H6C4.897 15 4 14.103 4 13V5C4 3.897 4.897 3 6 3H11C12.103 3 13 3.897 13 5V13C13 14.103 12.103 15 11 15ZM12 5C12 4.448 11.552 4 11 4H6C5.448 4 5 4.448 5 5V13C5 13.552 5.448 14 6 14H11C11.552 14 12 13.552 12 13V5Z"/>',
    check: '<path d="M13.657 3.136a.5.5 0 0 1 .686.728l-8.5 8a.5.5 0 0 1-.697-.01l-3.5-3.5a.5.5 0 0 1 .708-.708l3.156 3.157 8.147-7.667Z"/>',
    'chevron-right': '<path d=""M6.146 3.146a.5.5 0 0 0 0 .707l4.146 4.146-4.146 4.146a.5.5 0 0 0 .707.707l4.5-4.5a.5.5 0 0 0 0-.707l-4.5-4.5a.5.5 0 0 0-.707 0Z"/>',
  };
  function codicon(name) {
    return '<svg class="agent-chat-codicon" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">' + (CODICONS[name] || '') + '</svg>';
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function md(text) {
    try { return window.marked ? window.marked.parse(String(text || ''), { breaks: true }) : esc(text); }
    catch { return esc(text); }
  }
  function highlightIn(scope) {
    if (!scope) return;
    if (!window.hljs) { addCopyButtons(scope); return; }
    scope.querySelectorAll('pre code').forEach((el) => { try { hljs.highlightElement(el); } catch { /* unknown lang */ } });
    addCopyButtons(scope);
  }
  function addCopyButtons(scope) {
    scope.querySelectorAll('.agent-chat-msg-assistant pre').forEach((pre) => {
      if (pre.querySelector(':scope > .agent-chat-copy')) return;
      pre.insertAdjacentHTML('beforeend', '<button class="agent-chat-copy" title="Copy">' + codicon('copy') + '</button>');
    });
  }
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text);
    const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select();
    const ok = document.execCommand('copy'); t.remove();
    return ok ? Promise.resolve() : Promise.reject(new Error('copy refused'));
  }
  function parseLooseJSON(raw) {
    if (raw == null) return null;
    if (typeof raw !== 'string') return raw;
    const t = raw.trim();
    if (!t) return null;
    try { return JSON.parse(t); } catch { return t; }
  }
  function fmtTime(ts) {
    if (!ts) return '';
    const d = new Date(ts), now = new Date();
    const opt = { hour: '2-digit', minute: '2-digit' };
    if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(undefined, opt);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString(undefined, opt);
  }
  function mediaKind(mime) {
    if (typeof mime !== 'string') return 'other';
    if (mime.startsWith('image/')) return 'image';
    if (mime.startsWith('audio/')) return 'audio';
    if (mime.startsWith('video/')) return 'video';
    if (mime === 'application/pdf') return 'pdf';
    return 'other';
  }
  const MEDIA_KEYS = {
    image_png_b64: 'image/png', image_jpg_b64: 'image/jpeg', image_jpeg_b64: 'image/jpeg', image_webp_b64: 'image/webp',
    image_gif_b64: 'image/gif', image_svg_b64: 'image/svg+xml', audio_wav_b64: 'audio/wav', audio_mp3_b64: 'audio/mpeg',
    audio_ogg_b64: 'audio/ogg', video_mp4_b64: 'video/mp4', video_webm_b64: 'video/webm', pdf_b64: 'application/pdf',
  };
  function detectResultMedia(result) {
    if (!result || typeof result !== 'object' || Array.isArray(result)) return null;
    for (const k of Object.keys(result)) if (typeof result[k] === 'string' && result[k] && MEDIA_KEYS[k]) return { mime: MEDIA_KEYS[k], b64: result[k] };
    return null;
  }
  function stripMediaKeys(result) {
    if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
    const out = Object.assign({}, result);
    for (const k of Object.keys(out)) if (/^(image_|audio_|video_|pdf_)/.test(k) && typeof out[k] === 'string') delete out[k];
    return out;
  }
  function mediaHtml(src, kind, alt) {
    if (kind === 'image') return '<button type="button" class="agent-chat-message-attachment" data-zoom="' + esc(src) + '"><img src="' + esc(src) + '" alt="' + esc(alt) + '" loading="lazy"></button>';
    if (kind === 'video') return '<button type="button" class="agent-chat-message-attachment" data-zoom="' + esc(src) + '" data-zoomkind="video"><video src="' + esc(src) + '" muted playsinline preload="metadata"></video></button>';
    if (kind === 'audio') return '<audio class="agent-chat-message-audio" src="' + esc(src) + '" controls preload="metadata"></audio>';
    return '<a class="agent-chat-message-file" href="' + esc(src) + '" download="' + esc(alt) + '">' + (kind === 'pdf' ? '📄 ' : '📎 ') + esc(alt) + '</a>';
  }

  function oneLine(text) {
    const s = String(text || '');
    const nl = s.indexOf('\n');
    return (nl < 0 ? s : s.slice(0, nl)).slice(0, 200);
  }
  // What a tool published carries zt-artifact:<id> in its output (zip-ties 21): a card under the call, open or closed,
  // its details and an image's thumbnail fetched once by the host with this server's credential.
  const ART_REF = /zt-artifact:(art_[A-Za-z0-9]+)/g;
  const artifacts = new Map();  // id → { meta, thumb, error } once the host answered; {} while asked
  function artifactRefs(text) { return [...new Set([...String(text || '').matchAll(ART_REF)].map((m) => m[1]))]; }
  function artifactCard(id) {
    let a = artifacts.get(id);
    if (!a) { a = {}; artifacts.set(id, a); vscode.postMessage({ type: 'artifact', id }); }
    const m = a.meta || {};
    const name = m.title || m.filename || id;
    const meta = a.error ? a.error : a.meta ? [m.kind, m.size != null ? fmtBytes(m.size) : ''].filter(Boolean).join(' · ') : 'Loading…';
    const thumb = a.thumb ? '<button type="button" class="agent-chat-artifact-thumb" data-zoom="' + esc(a.thumb) + '" title="Expand"><img src="' + esc(a.thumb) + '" alt="' + esc(name) + '"></button>' : '';
    return '<div class="agent-chat-artifact">' + thumb +
      '<div class="agent-chat-artifact-bar"><span class="agent-chat-artifact-name">' + icon('files') + esc(name) + '</span>' +
      '<span class="agent-chat-artifact-meta' + (a.error ? ' agent-chat-artifact-meta--error' : '') + '">' + esc(meta) + '</span>' +
      '<button type="button" class="agent-chat-chip-btn" data-act="openArtifact" data-aid="' + esc(id) + '">Open</button></div></div>';
  }
  // An image or a sound a tool answered with (c.media: type and size): its bytes are asked of the host once, when the
  // card is first opened.
  const toolMedia = new Map();  // tid#i → data URL ('' while asked)
  function toolMediaHtml(c, m, i) {
    const key = c.id + '#' + i;
    if (!toolMedia.has(key)) { toolMedia.set(key, ''); vscode.postMessage({ type: 'toolMedia', tid: c.id, i }); }
    const url = toolMedia.get(key);
    return url ? mediaHtml(url, mediaKind(m.mime), c.name || 'tool')
      : '<div class="agent-chat-artifact-meta">Loading ' + esc(m.mime) + ' · ' + esc(fmtBytes(m.size || 0)) + '…</div>';
  }
  function fmtBytes(n) { const u = ['B', 'KB', 'MB', 'GB']; let i = 0; while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; } return n.toFixed(i ? 1 : 0) + ' ' + u[i]; }
  function renderToolCard(c) {
    const refs = c.status === 'error' ? [] : artifactRefs(c.result);
    const card = renderToolCardOnly(c);
    return refs.length ? card + refs.map(artifactCard).join('') : card;
  }
  function renderToolCardOnly(c) {
    const status = c.status || (c.result ? 'done' : 'running');
    const key = c.id ? 'tool:' + c.id : '';
    const open = foldOpen(key, status === 'running' || status === 'error');
    if (!open && key) return toolCardShell(c, status, key, false, closedSummary(c), '');
    const args = parseLooseJSON(c.arguments);
    const result = parseLooseJSON(c.result);
    const argsRaw = args && typeof args === 'object' ? JSON.stringify(args, null, 2) : (c.arguments || '');
    const argsText = argsRaw.trim() === '{}' ? '' : argsRaw;
    const media = detectResultMedia(result);
    const pruned = stripMediaKeys(result);
    const resultText = result == null ? (c.result || '') : (typeof result === 'string' ? result : JSON.stringify(pruned, null, 2));
    const summary = result && typeof result === 'object' && typeof result.summary === 'string' ? result.summary : (typeof result === 'string' ? oneLine(result) : '');
    let body = '';
    if (argsText) body += '<div class="agent-chat-toolcard-label">Input</div><pre class="agent-chat-toolcard-block">' + esc(argsText) + '</pre>';
    if (resultText) body += '<div class="agent-chat-toolcard-label">Output' + (c.resultSize ? ' · ' + c.resultSize.toLocaleString() + ' chars <button type="button" class="agent-chat-chip-btn" data-act="toolOutput" data-tid="' + esc(c.id) + '">Open full output</button>' : '') + '</div><pre class="agent-chat-toolcard-block">' + esc(resultText) + '</pre>';
    if (media) body += '<div class="agent-chat-toolcard-label">Media</div>' + mediaHtml('data:' + media.mime + ';base64,' + media.b64, mediaKind(media.mime), c.name || 'tool');
    if (c.media && c.media.length && c.id) body += '<div class="agent-chat-toolcard-label">Media</div>' + c.media.map((m, i) => toolMediaHtml(c, m, i)).join('');
    return toolCardShell(c, status, key, open, summary, body);
  }
  // zip-ties plan 91 §3: a tool call naming `zt-port:prt_…` shares an app; its card opens it on this computer.
  const portCards = new Map();
  function portIdsOf(c) {
    return [...new Set([...String(c.result || '').matchAll(/zt-port:(prt_[0-9a-z]+)/g)].map((m) => m[1]))];
  }
  function portCardHtml(id) {
    let p = portCards.get(id);
    if (!p) { p = { loading: true }; portCards.set(id, p); vscode.postMessage({ type: 'port', op: 'info', id }); }
    const btn = (op, label, title) => '<button type="button" class="agent-chat-chip-btn" data-act="port" data-op="' + op + '" data-id="' + esc(id) + '" title="' + esc(title) + '"' + (p.busy ? ' disabled' : '') + '>' + esc(label) + '</button>';
    const name = '"' + (p.name || id) + '"' + (p.port ? ' · port ' + p.port : '');
    let line = 'Shared app ' + esc(name), actions = '';
    if (p.loading) line = 'Shared app ' + esc(id) + ' …';
    else if (p.closed) line += ' · closed';
    else {
      if (p.url) line += ' · open here at ' + esc(p.url);
      actions = (p.url ? btn('open', 'Open', 'Open it in your browser') + btn('close', 'Stop here', 'Stop forwarding it to this computer')
        : btn('open', 'Open shared app', 'Forward it to this computer and open it')) + btn('unshare', 'Close share', 'Stop sharing it, for everyone');
    }
    return '<div class="agent-chat-portcard" data-port="' + esc(id) + '"><span class="agent-chat-portcard-line">' + line + '</span>' +
      (p.error ? '<span class="agent-chat-portcard-error">' + esc(p.error) + '</span>' : '') + (actions ? '<span class="agent-chat-portcard-actions">' + actions + '</span>' : '') + '</div>';
  }
  function closedSummary(c) {
    const r = String(c.result || '');
    if (r.charAt(0) === '{' && r.length < 4096) {
      const o = parseLooseJSON(r);
      if (o && typeof o === 'object' && typeof o.summary === 'string') return o.summary;
      return '';
    }
    return oneLine(r);
  }
  // A closed card's body is built when it is opened (data-lazy): a long turn redrawn each frame stays small.
  function toolCardShell(c, status, key, open, summary, body) {
    const badge = icon(TOOL_ICON[status] || 'clock');
    const where = (c.locations || []).map((l) => l.path + (l.line ? ':' + l.line : '')).join(', ');
    return '<details class="agent-chat-toolcard agent-chat-toolcard--' + status + '"' + (key ? ' data-fold="' + esc(key) + '"' : '') + (open ? ' open' : body ? '' : ' data-lazy') + '>' +
      '<summary><span class="agent-chat-toolcard-badge" aria-hidden="true">' + badge + '</span><span class="agent-chat-toolcard-name">' + esc(c.name || '(tool)') + '</span>' +
      (c.kind ? '<span class="agent-chat-toolcard-kind" title="ACP tool kind">' + (KIND_ICON[c.kind] ? icon(KIND_ICON[c.kind]) : '') + esc(c.kind) + '</span>' : '') +
      (where ? '<span class="agent-chat-toolcard-where" title="' + esc(where) + '">' + esc(where) + '</span>' : '') +
      (summary ? '<span class="agent-chat-toolcard-summary">' + esc(summary) + '</span>' : '') +
      '<span class="agent-chat-toolcard-status">' + esc(status) + '</span></summary>' +
      '<div class="agent-chat-toolcard-body">' + body + '</div></details>';
  }
  function bylineHtml(m) {
    const c = m.client;
    const client = c && c.name ? '[' + c.name + (c.workspace ? ' (' + baseName(c.workspace) + ')' : '') + ']' : '';
    const who = m.from && m.from.id && m.from.id !== state.me ? (m.from.name || m.from.id) : '';
    if (!client && !who) return '';
    return '<div class="agent-chat-byline">' + esc([client, who].filter(Boolean).join(' ')) + '</div>';
  }
  function toolPiece(c) {
    const st = c.status || (c.result ? 'done' : 'running');
    const live = /running|pending|in_progress/.test(st);
    const failed = /error|failed/.test(st);
    const args = parseLooseJSON(c.arguments);
    const meta = { title: 'Tool · ' + (c.name || 'tool'), started: c.startedAt, ended: c.endedAt, status: st,
      input: args && typeof args === 'object' ? Object.keys(args).join(', ') : '', output: c.resultSize || (c.result ? String(c.result).length : 0), id: c._trail ? '' : c.id };
    const ports = portIdsOf(c);
    return { kind: 'tool', live, failed, dot: live ? 'is-live' : failed ? 'is-bad' : 'is-ok', meta, ports, grouped: false,
      get html() { return '<div class="agent-chat-toolcalls">' + renderToolCard(c) + (this.grouped ? '' : ports.map(portCardHtml).join('')) + '</div>'; } };
  }
  function thinkPiece(t, m, n, live, open) {
    const key = 'think:' + m.id + ':' + n;
    const shown = foldOpen(key, live || open);
    return { kind: 'think', live, dot: 'is-msg' + (live ? ' is-live' : ''), meta: { title: 'Thinking', started: t.startedAt, ended: t.updatedAt, len: (t.text || '').length },
      html: '<details class="agent-chat-think" data-fold="' + esc(key) + '"' + (shown ? ' open' : ' data-lazy') + '><summary>' + (live ? 'Thinking…' : 'Thinking') + '</summary><div class="agent-chat-think-content">' + (shown ? esc((t.text || '').trim()) : '') + '</div></details>' };
  }
  function textPiece(text, m) {
    return { kind: 'text', dot: 'is-msg', meta: { title: 'Message', len: text.length },
      html: '<div class="agent-chat-msg agent-chat-msg-assistant' + (m.error ? ' agent-chat-msg-error' : '') + '">' + md(text.trim()) + '</div>' };
  }
  // web parity (zip-ties 34 §5): a dot beside every item, its timestamps and the rest on hover
  function rowHtml(p, key) {
    return '<div class="agent-chat-row"><span class="agent-chat-dot ' + p.dot + '" tabindex="-1" data-dot="' + esc(key) + '" data-meta="' + esc(JSON.stringify(p.meta || {})) + '"></span>' + p.html + '</div>';
  }
  /** Text has no times of its own: it runs from the item before it to the item after it. */
  function timeText(pieces, m) {
    pieces.forEach((p, i) => {
      if (p.kind !== 'text') return;
      const before = pieces[i - 1] && pieces[i - 1].meta;
      const after = pieces[i + 1] && pieces[i + 1].meta;
      p.meta.started = (before && (before.ended || before.started)) || m.startedAt;
      p.meta.ended = (after && after.started) || m.updatedAt;
    });
    const last = pieces[pieces.length - 1];
    if (last && last.kind === 'text' && m._streaming) last.dot = 'is-msg is-live';
    return pieces;
  }
  /** An assistant turn as ordered pieces: thinking, tool cards and the agent's words, in the order they came. */
  function assistantPieces(m) {
    const raw = m.content || '';
    const marks = [];
    const loose = [];
    (Array.isArray(m.tool_calls) ? m.tool_calls : []).forEach((c) => (typeof c.at === 'number' ? marks : loose).push({ at: c.at, order: c.order, call: c }));
    (Array.isArray(m.thoughts) ? m.thoughts : []).forEach((t, n) => marks.push({ at: t.at, order: t.order, thought: t, n }));
    const trails = m.trails && typeof m.trails === 'object' ? m.trails : {};
    for (const field of Object.keys(trails)) {
      for (const e of (trails[field].entries || [])) {
        const c = { name: e.name || field, arguments: e.args, result: e.result, status: e.status || (e.ok === false ? 'error' : 'done'), at: e.at, _trail: field };
        (typeof e.at === 'number' ? marks : loose).push({ at: e.at, call: c });
      }
    }
    const last = (x) => (typeof x === 'number' ? x : Number.MAX_SAFE_INTEGER);
    marks.forEach((k, i) => { k.at = Math.max(0, Math.min(k.at, raw.length)); k.i = i; });
    marks.sort((a, b) => a.at - b.at || last(a.order) - last(b.order) || a.i - b.i);
    const lastCall = marks.reduce((at, k, i) => (k.call ? i : at), -1);
    const pieces = [];
    let cursor = 0;
    marks.forEach((k, i) => {
      if (k.at > cursor && raw.slice(cursor, k.at).trim()) pieces.push(textPiece(raw.slice(cursor, k.at), m));
      cursor = Math.max(cursor, k.at);
      if (k.call) pieces.push(toolPiece(k.call));
      else {
        const latest = !!m._streaming && i > lastCall && k.n === m.thoughts.length - 1;
        pieces.push(thinkPiece(k.thought, m, k.n, latest && i === marks.length - 1 && !raw.slice(cursor).trim(), latest));
      }
    });
    if (raw.slice(cursor).trim()) pieces.push(textPiece(raw.slice(cursor), m));
    pieces.push(...loose.map((k) => toolPiece(k.call)));
    return timeText(pieces, m);
  }
  const workOpen = new Set();
  // Tool cards and thoughts the person opened or closed, or was reading when a redraw came: their state, not the default.
  const userOpen = new Map();
  function foldOpen(key, dflt) { return key && userOpen.has(key) ? userOpen.get(key) : dflt; }
  function noteViewed(root) {
    const sel = window.getSelection ? window.getSelection() : null;
    root.querySelectorAll('details[data-fold][open]').forEach((d) => {
      if (d.matches(':hover') || d.contains(document.activeElement) || (sel && !sel.isCollapsed && d.contains(sel.anchorNode))) userOpen.set(d.dataset.fold, true);
    });
  }
  function keepViewed(root) {
    const sel = window.getSelection ? window.getSelection() : null;
    const scrolls = [];
    root.querySelectorAll('details[data-fold][open]').forEach((d) => {
      const k = d.dataset.fold;
      if (userOpen.get(k)) d.querySelectorAll('pre').forEach((pre, i) => { if (pre.scrollTop) scrolls.push([k, i, pre.scrollTop]); });
    });
    const kept = sel && sel.rangeCount && !sel.isCollapsed && root.contains(sel.anchorNode) && root.contains(sel.focusNode)
      ? [textOffset(root, sel.anchorNode, sel.anchorOffset), textOffset(root, sel.focusNode, sel.focusOffset)] : null;
    return (after) => {
      scrolls.forEach(([k, i, top]) => {
        const d = after.querySelector('details[data-fold="' + (window.CSS && CSS.escape ? CSS.escape(k) : k) + '"]');
        const pre = d && d.querySelectorAll('pre')[i];
        if (pre) pre.scrollTop = top;
      });
      if (!kept) return;
      const from = pointAt(after, kept[0]); const to = pointAt(after, kept[1]);
      if (from && to) { try { sel.setBaseAndExtent(from[0], from[1], to[0], to[1]); } catch { /* the text moved */ } }
    };
  }
  function textOffset(root, node, off) {
    const r = document.createRange();
    r.setStart(root, 0);
    r.setEnd(node, off);
    return r.toString().length;
  }
  function pointAt(root, n) {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let seen = 0;
    for (let t = walk.nextNode(); t; t = walk.nextNode()) {
      const len = t.nodeValue.length;
      if (n <= seen + len) return [t, n - seen];
      seen += len;
    }
    return null;
  }
  function workHtml(run, m, key, atEnd) {
    const tools = run.filter((p) => p.kind === 'tool');
    tools.forEach((p) => { p.grouped = true; });
    // a shared app stays in sight when its tool call folds away
    const ports = [...new Set(tools.flatMap((p) => p.ports || []))];
    const portCards = ports.length ? '<div class="agent-chat-toolcalls">' + ports.map(portCardHtml).join('') + '</div>' : '';
    const failed = tools.filter((p) => p.failed).length;
    const live = !!m._streaming && (atEnd || run.some((p) => p.live));
    const what = tools.length ? tools.length + ' tool call' + (tools.length === 1 ? '' : 's') : run.length + ' thoughts';
    const ends = run.map((p) => p.meta && (p.meta.ended || p.meta.started)).filter(Boolean);
    const meta = { title: (live ? 'Working' : 'Worked') + ' · ' + what, started: run[0].meta && run[0].meta.started, ended: ends.length ? Math.max(...ends) : undefined, failed };
    return rowHtml({ dot: live ? 'is-live' : failed ? 'is-bad' : 'is-ok', meta, html: '<details class="agent-chat-work' + (live ? ' is-live' : '') + '" data-work="' + esc(key) + '"' + (workOpen.has(key) ? ' open' : ' data-lazy') + '>' +
      '<summary><span class="agent-chat-work-icon' + (live ? ' spin' : '') + '">' + icon(live ? 'arrow-path' : 'command-line') + '</span>' +
      '<b>' + (live ? 'Working' : 'Worked') + '</b><span class="sub"> · ' + what + (failed ? ' · ' + failed + ' failed' : '') + '</span></summary>' +
      '<div class="agent-chat-work-body">' + (workOpen.has(key) ? run.map((p, i) => rowHtml(p, key + '.' + i)).join('') : '') + '</div></details>' + portCards }, key);
  }
  /** zip-ties' work groups: two or more tool calls and thoughts in a row fold until the agent speaks to you. */
  function assistantHtml(m) {
    const pieces = assistantPieces(m);
    let k = 0;
    const row = (p) => rowHtml(p, m.id + '#' + k++);
    if (state.groupWork === false) return pieces.map(row).join('');
    let out = '';
    let run = [];
    let n = 0;
    const flush = (atEnd) => {
      if (run.filter((p) => p.kind !== 'text').length >= 2) out += workHtml(run, m, m.id + ':' + n++, atEnd);
      else out += run.map(row).join('');
      run = [];
    };
    for (const p of pieces) {
      if (p.kind === 'text') { flush(false); out += row(p); } else run.push(p);
    }
    flush(true);
    return out;
  }

  function agoText(t) {
    const s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return Math.floor(s / 60) + ' min ago';
    if (s < 86400) return Math.floor(s / 3600) + ' h ago';
    return Math.floor(s / 86400) + ' d ago';
  }
  function lastActivityHtml(m) {
    const t = m.updatedAt || m.startedAt;
    if (!t || m._streaming) return '';
    return '<div class="agent-chat-last" title="' + esc(new Date(t).toLocaleString()) + '">last activity · ' + esc(agoText(t)) + '</div>';
  }
  function renderMessage(m, last) {
    let inner = '';
    if (m.role === 'user') {
      const atts = Array.isArray(m.attachments) ? m.attachments : [];
      const cls = 'agent-chat-msg agent-chat-msg-user' + (m.injected ? ' agent-chat-msg-injected' : '');
      const tag = m.injected ? '<span class="agent-chat-injected-tag" title="Delivered into this chat by the gateway: another agent, a channel or a schedule">delivered</span>' : '';
      const notice = m.notice ? '<details class="agent-chat-notice"><summary>' + esc(m.notice) + '</summary></details>' : '';
      if (m.notice && !m.content && !atts.length) {
        inner = notice;
      } else if (atts.length) {
        inner = notice + bylineHtml(m) + '<div class="agent-chat-msg-userwrap">' + tag +
          (m.content ? '<div class="' + cls + '">' + esc(m.content) + '</div>' : '') +
          '<div class="agent-chat-msg-attachments">' + atts.map((a) => mediaHtml('data:' + (a.mime || 'application/octet-stream') + ';base64,' + a.b64, mediaKind(a.mime), a.name)).join('') + '</div></div>';
      } else {
        inner = notice + bylineHtml(m) + (tag ? '<div class="agent-chat-msg-userwrap">' + tag : '') + '<div class="' + cls + '">' + esc(m.content || '') + '</div>' + (tag ? '</div>' : '');
      }
      if (m.content || atts.length) {
        const who = m.from && m.from.id && m.from.id !== state.me ? (m.from.name || m.from.id) : 'You';
        inner = rowHtml({ dot: 'is-user', meta: { title: m.injected ? 'Delivered' : who, started: m.startedAt, text: m.content, via: m.client && m.client.name, files: atts.length }, html: inner }, m.id + '#u');
      }
    } else {
      let html = assistantHtml(m);
      if (m._streaming) html += busyHtml();
      inner = html;
    }
    if (last) inner += lastActivityHtml(m);
    return '<div class="agent-chat-turn agent-chat-turn-' + m.role + '" data-id="' + esc(m.id) + '">' + inner + '</div>';
  }

  // A patch re-renders the turn; the phase offset keeps the wave from restarting on every chunk.
  function busyHtml() {
    return '<div class="agent-chat-busy" role="status" aria-label="The agent is working" style="--lag:' + -(Date.now() % 1200) + 'ms">' +
      '<i></i><i></i><i></i></div>';
  }
  // An agent's question (ACP form elicitation), as the web's ask card: one button per option, a field per free value.
  function askFields(schema) {
    const props = schema && schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
    const req = new Set(Array.isArray(schema && schema.required) ? schema.required : []);
    const consts = (xs) => (Array.isArray(xs) && xs.every((o) => o && 'const' in o) ? xs.map((o) => ({ value: o.const, label: o.title != null ? o.title : String(o.const) })) : null);
    return Object.entries(props).map(([key, p]) => {
      const x = p || {};
      const opts = Array.isArray(x.enum) ? x.enum.map((v, i) => ({ value: v, label: x.enumNames && x.enumNames[i] != null ? x.enumNames[i] : String(v) })) : consts(x.oneOf) || consts(x.anyOf);
      const items = x.type === 'array' ? (x.items || {}) : null;
      const multi = items ? (Array.isArray(items.enum) ? items.enum.map((v) => ({ value: v, label: String(v) })) : consts(items.anyOf)) : null;
      const type = opts ? 'choice' : multi ? 'multi' : x.type === 'boolean' ? 'boolean' : x.type === 'number' || x.type === 'integer' ? 'number' : 'text';
      return type ? { key, type, unknown: !opts && !multi && !['boolean', 'number', 'integer', 'string'].includes(x.type), opts: opts || multi, title: x.title || '', description: x.description || '', required: req.has(key),
        integer: x.type === 'integer', def: x.default, long: x.format === 'textarea' || (x.maxLength || 0) > 200 } : null;
    }).filter(Boolean);
  }
  const askChosen = {};  // ask id → field key → the option picked (a choice whose answer still needs other fields)
  function askFieldHtml(a, f, n) {
    const label = f.title || (n > 1 ? f.key : '');
    const head = label || f.description ? '<div class="ask-label">' + (label ? '<b>' + esc(label) + '</b>' : '') + (f.required && n > 1 ? ' <span class="sub">*</span>' : '') +
      (f.description ? ' <span class="sub">' + esc(f.description) + '</span>' : '') + '</div>' : '';
    const k = esc(f.key);
    if (f.type === 'choice') {
      const cur = (askChosen[a.id] || {})[f.key];
      return '<div class="ask-field" data-key="' + k + '">' + head + '<div class="ask-opts">' + f.opts.map((o, i) =>
        '<button type="button" class="ask-opt' + (cur === o.value ? ' on' : '') + '" data-ask="' + esc(a.id) + '" data-askkey="' + k + '" data-askopt="' + i + '">' + esc(o.label) + '</button>').join('') + '</div></div>';
    }
    if (f.type === 'multi') {
      return '<div class="ask-field" data-key="' + k + '">' + head + '<div class="ask-opts">' + f.opts.map((o, i) =>
        '<label class="ask-check"><input type="checkbox" name="' + k + '" value="' + i + '"' + (Array.isArray(f.def) && f.def.includes(o.value) ? ' checked' : '') + '> ' + esc(o.label) + '</label>').join('') + '</div></div>';
    }
    if (f.type === 'boolean') {
      return '<label class="ask-field ask-check" data-key="' + k + '"><input type="checkbox" name="' + k + '"' + (f.def ? ' checked' : '') + '> <span>' + esc(f.title || f.key) +
        (f.description ? ' <span class="sub">' + esc(f.description) + '</span>' : '') + '</span></label>';
    }
    const v = f.def == null ? '' : esc(String(f.def));
    const ph = n === 1 || !askFields(a.schema).some((x) => x.type === 'choice') ? 'Your answer' : 'Or type an answer';
    const input = f.type === 'number' ? '<input class="ask-input" type="number" step="' + (f.integer ? '1' : 'any') + '" name="' + k + '" value="' + v + '">'
      : f.long ? '<textarea class="ask-input" rows="3" name="' + k + '">' + v + '</textarea>'
      : '<input class="ask-input" type="text" name="' + k + '" placeholder="' + ph + '" value="' + v + '">';
    return '<div class="ask-field" data-key="' + k + '">' + head + input + '</div>';
  }
  function asksHtml() {
    return (state.asks || []).map((a) => {
      const q = '<div class="ask-q">' + codicon('comment-discussion') + '<span><b>' + esc(a.agent) + ' asks</b> · ' + esc(a.message || 'The agent has a question') + '</span></div>';
      if (a.mode === 'url') {
        return '<div class="agent-chat-askcard" data-askid="' + esc(a.id) + '">' + q + (a.url ? '<div class="sub ask-url">' + esc(a.url) + '</div>' : '') +
          '<div class="ask-acts"><button type="button" class="primary" data-askact="accept" data-ask="' + esc(a.id) + '">I will open it</button>' +
          '<button type="button" data-askact="decline" data-ask="' + esc(a.id) + '">Dismiss</button></div></div>';
      }
      const fields = askFields(a.schema);
      const onlyChoice = fields.length === 1 && fields[0].type === 'choice';
      return '<form class="agent-chat-askcard" data-askid="' + esc(a.id) + '">' + q + fields.map((f) => askFieldHtml(a, f, fields.length)).join('') +
        '<div class="ask-acts">' + (onlyChoice ? '' : '<button type="submit" class="primary">Submit</button>') +
        '<button type="button" data-askact="decline" data-ask="' + esc(a.id) + '" title="Decline to answer">Dismiss</button></div></form>';
    }).join('');
  }
  function askContent(a, form, extra) {
    const out = {}; const missing = [];
    for (const f of askFields(a.schema)) {
      let v;
      if (f.key in extra) v = extra[f.key];
      else if (f.type === 'choice') v = (askChosen[a.id] || {})[f.key];
      else if (f.type === 'multi') v = Array.from(form.querySelectorAll('input[name="' + CSS.escape(f.key) + '"]:checked')).map((el) => f.opts[Number(el.value)].value);
      else if (f.type === 'boolean') v = !!(form.querySelector('input[name="' + CSS.escape(f.key) + '"]') || {}).checked;
      else { const el = form.querySelector('[name="' + CSS.escape(f.key) + '"]'); v = el ? el.value.trim() : ''; }
      const filled = f.type === 'multi' ? v.length > 0 : f.type === 'boolean' ? true : v !== undefined && v !== null && v !== '';
      if (!filled) { if (f.required) missing.push(f.key); continue; }
      out[f.key] = f.type === 'number' ? (f.integer ? Math.trunc(Number(v)) : Number(v)) : v;
    }
    return { content: out, missing };
  }
  function answerAsk(id, answer) {
    delete askChosen[id];
    vscode.postMessage({ type: 'answerAsk', id, answer });
  }
  function bindAsks() {
  elAsks.addEventListener('click', (e) => {
    const opt = e.target.closest('[data-askopt]');
    if (opt) {
      const a = (state.asks || []).find((x) => x.id === opt.dataset.ask); if (!a) return;
      const f = askFields(a.schema).find((x) => x.key === opt.dataset.askkey); if (!f) return;
      const value = f.opts[Number(opt.dataset.askopt)].value;
      const form = opt.closest('form');
      const got = askContent(a, form, { [f.key]: value });
      // one click answers when the rest is only a free alternative; beside another question it is a pick for Submit
      const lone = askFields(a.schema).every((x) => x.key === f.key || ((x.type === 'text' || x.type === 'number') && !x.unknown));
      if (lone && !got.missing.length) { answerAsk(a.id, { action: 'accept', content: got.content }); return; }
      askChosen[a.id] = Object.assign(askChosen[a.id] || {}, { [f.key]: value });
      form.querySelectorAll('[data-askkey="' + CSS.escape(f.key) + '"]').forEach((b) => b.classList.toggle('on', b === opt));
      return;
    }
    const act = e.target.closest('[data-askact]');
    if (act) answerAsk(act.dataset.ask, act.dataset.askact === 'accept' ? { action: 'accept', content: {} } : { action: 'decline' });
  });
  elAsks.addEventListener('submit', (e) => {
    e.preventDefault();
    const form = e.target; const a = (state.asks || []).find((x) => x.id === form.dataset.askid); if (!a) return;
    const got = askContent(a, form, {});
    if (got.missing.length) { const el = form.querySelector('[data-key="' + CSS.escape(got.missing[0]) + '"]'); if (el) el.classList.add('missing'); return; }
    answerAsk(a.id, { action: 'accept', content: got.content });
  });
  elAsks.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.target.tagName !== 'INPUT') return;
    e.preventDefault(); e.target.form && e.target.form.requestSubmit();
  });
  }
  function agentStatusKind(phase) {
    const p = (phase || '').toLowerCase();
    if (/run|ready|deployed|active/.test(p)) return 'ready';
    if (/creat|pend|init/.test(p)) return 'pending';
    if (/fail|error|crash|backoff/.test(p)) return 'unreachable';
    return 'probing';
  }
  function agentListHtml() {
    const a = state.agents || [];
    const activeKey = state.selectedKey;
    const head = '<div class="agent-chat-aglist-head" data-act="toggleAgents">' +
      '<span class="chev">' + codicon(agentsCollapsed ? 'chevron-right' : 'chevron-down') + '</span>' +
      '<span class="label">Agents (' + a.length + ')</span>' +
      '<button class="agent-chat-iconbtn" data-act="refreshAgents" title="Refresh agents">' + icon('arrow-path') + '</button></div>';
    if (agentsCollapsed) return head;
    if (!a.length) return head + '<div class="agent-chat-aglist-empty">No agents.</div>';
    const rows = a.map((x) => {
      return '<div class="agent-chat-agrow' + (x.key === activeKey ? ' active' : '') + '" data-act="chooseAgent" data-key="' + esc(x.key) + '" title="' + esc(x.namespace + ' · ' + (x.phase || '')) + '">' +
        '<span class="agent-chat-status agent-chat-status--' + agentStatusKind(x.phase) + '"></span>' +
        '<span class="agent-chat-agrow-name">' + esc(x.name) + '</span>' +
        (x.chat ? '<span class="agent-chat-agrow-kind" title="chat">' + codicon('comment-discussion') + '</span>' : '') +
        '</div>';
    }).join('');
    return head + '<div class="agent-chat-aglist-body">' + rows + '</div>';
  }
  function askMode() {
    const b = state.bypass || {};
    if (b['agent:' + state.selectedKey]) return 'agent';
    if (state.sessionId && b['session:' + state.sessionId]) return 'session';
    return 'ask';
  }
  const ASK = [
    ['ask', 'shield-check', 'Ask first', 'Every read, write and command in this window needs your OK'],
    ['session', 'bolt', 'Allow in this chat', 'No prompts in this chat'],
    ['agent', 'bolt', 'Allow in every chat', 'No prompts in any chat with this agent'],
  ];
  function localHtml() {
    if (!state.localAvailable) return '';
    const folder = state.localFolder || 'this folder';
    const shared = !!state.localAttached;
    const share = '<button class="agent-chat-iconbtn agent-chat-share' + (shared ? '' : ' off') + '" data-act="shareWorkspace" aria-pressed="' + shared + '" title="' +
      esc(shared ? folder + ' is shared with this agent. Click to stop sharing it.' : folder + ' is not shared. Click to let this agent work in it.') + '">' + icon('link') + '</button>';
    const mode = askMode();
    const cur = ASK.find((x) => x[0] === mode);
    const menu = showAsk
      ? '<div class="agent-chat-menu" role="menu">' + ASK.map(([v, ic, label, hint]) => {
        const off = v === 'session' && !state.sessionId;
        return '<button role="menuitemradio" aria-checked="' + (v === mode) + '" data-act="setAsk" data-mode="' + v + '"' + (off ? ' disabled' : '') + '>' +
          icon(ic) + '<span><b>' + label + '</b><small>' + hint + '</small></span></button>';
      }).join('') + '</div>'
      : '';
    return '<span class="agent-chat-local">' + share +
      '<span class="agent-chat-askwrap"><button class="agent-chat-iconbtn agent-chat-ask' + (mode === 'ask' ? '' : ' open') + '" data-act="askMenu" aria-haspopup="menu" aria-expanded="' + showAsk +
      '" title="' + esc(cur[2] + ': ' + cur[3] + (shared ? '' : '. Applies when this window\'s folder is shared.')) + '">' + icon(cur[1]) + '</button>' + menu + '</span></span>';
  }

  function acceptsImages() {
    const c = state.capabilities;
    return !c || !!(c.promptCapabilities && c.promptCapabilities.image);
  }
  function baseName(p) {
    const parts = String(p || '').split(/[\\/]/).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : '';
  }
  /** A window attaches twice, its chat and its folder (`patapsco/window`): one entry, the folder under it. */
  function clientWindows() {
    const groups = [];
    for (const c of state.clients || []) {
      const w = c.capabilities && c.capabilities._meta && c.capabilities._meta['patapsco/window'];
      const g = w && groups.find((x) => x.w === w);
      if (g) g.items.push(c); else groups.push({ w, items: [c] });
    }
    return groups;
  }
  function clientsBtn() {
    const n = clientWindows().length;
    const title = !n ? 'No windows connected to this chat yet' : n === 1 ? 'Connected: this window' : n + ' windows connected to this chat';
    return '<button class="agent-chat-iconbtn agent-chat-clientsbtn" data-act="clients" title="' + title + '" aria-label="' + title + '"' +
      (showClients ? ' aria-pressed="true"' : '') + '>' + icon('computer-desktop') + (n ? '<span class="agent-chat-count">' + n + '</span>' : '') + '</button>';
  }
  function clientsHtml() {
    const list = state.clients || [];
    if (!showClients) return '';
    if (!list.length) return '<div class="agent-chat-clients"><div class="sub">No windows connected yet. This one connects when the chat opens or you send.</div></div>';
    const me = list.find((c) => c.id === state.clientId);
    const myPerson = me && me.person ? me.person.id : null;
    const rows = clientWindows().map((g) => {
      const head = g.items.find((c) => !c.workspace) || g.items[0];
      const folders = g.items.filter((c) => c !== head && c.workspace).map((c) => c.workspace);
      if (head.workspace && g.items.length > 1) folders.unshift(head.workspace);
      const mine = g.items.some((c) => c.id === state.clientId);
      const person = head.person && head.person.id !== myPerson ? (head.person.name || head.person.id) : '';
      const inline = g.items.length === 1 && head.workspace;
      return '<li' + (mine ? ' class="me"' : '') + ' title="' + esc([head.name, folders.join(', ') || head.workspace || 'no folder', person].filter(Boolean).join(' — ')) + '">' +
        '<b>' + esc(head.name) + '</b>' + (inline ? ' <span>' + esc(baseName(head.workspace)) + '</span>' : '') +
        (person ? ' <span>' + esc(person) + '</span>' : '') + (mine ? ' <em>this window</em>' : '') +
        (folders.length && !inline ? '<ul class="agent-chat-client-folders">' + folders.map((f) => '<li title="' + esc(f) + '">' + codicon('folder') + ' <span>' + esc(baseName(f)) + '</span></li>').join('') + '</ul>' : '') + '</li>';
    }).join('');
    return '<div class="agent-chat-clients"><div class="sub">Connected to this chat</div><ul>' + rows + '</ul></div>';
  }
  function headerHtml() {
    if (!state.selected) return '';
    const sub = state.sub ? ' <span class="sub">· ' + esc(state.sub) + '</span>' : '';
    const sk = state.status && state.status.kind ? state.status.kind : 'probing';
    const surfaces = state.surfaces || {};
    return clientsBtn() +
      '<span class="agent-chat-status agent-chat-status--' + sk + '" title="' + esc((state.status && state.status.detail) || sk) + '"></span>' +
      '<span class="label">' + esc(state.selected) + sub + '</span>' +
      localHtml() +
      '<button class="agent-chat-iconbtn" data-act="history" title="History"' + (showHistory ? ' aria-pressed="true"' : '') + '>' + icon('clock') + '</button>' +
      (surfaces.artifacts ? '<button class="agent-chat-iconbtn" data-act="artifacts" title="Artifacts">' + icon('files') + '</button>' : '') +
      (surfaces.terminal ? '<button class="agent-chat-iconbtn" data-act="terminal" title="Agent terminal">' + icon('terminal') + '</button>' : '') +
      '<button class="agent-chat-iconbtn" data-act="new" title="New chat">' + icon('plus') + '</button>';
  }
  function sessionRowHtml(s) {
    return '<div class="agent-chat-session' + (s.id === state.sessionId ? ' agent-chat-session--active' : '') + '" data-sid="' + esc(s.id) + '">' +
      '<div class="agent-chat-session-main" data-act="switchSession" data-sid="' + esc(s.id) + '">' +
      '<div class="agent-chat-session-title">' + esc(s.title || 'New chat') +
      (s.stale ? '<span class="agent-chat-session-badge" title="This conversation moved on somewhere else — opening it reloads from the agent">updated elsewhere</span>' : '') +
      '</div>' +
      '<div class="agent-chat-session-meta">' + fmtTime(s.updatedAt || s.createdAt) +
      (s.windows && s.windows.length ? ' · open in ' + esc(s.windows.join(', ')) : s.messageCount ? ' · ' + s.messageCount + ' msgs' : '') + '</div></div>' +
      '<div class="agent-chat-session-actions">' +
      '<button class="agent-chat-iconbtn" data-act="rename" data-sid="' + esc(s.id) + '" title="Rename">' + icon('pencil-square') + '</button>' +
      '<button class="agent-chat-iconbtn" data-act="delete" data-sid="' + esc(s.id) + '" title="Delete">' + icon('trash') + '</button>' +
      '</div></div>';
  }
  // A cwd only narrows anything when it names a folder open in this window;
  // every session the web client started carries the pod's own path instead.
  function thisProjectCwd() {
    const roots = state.workspaceCwds || [];
    const seen = new Set((state.sessions || []).map((s) => s.cwd || ''));
    return roots.find((r) => seen.has(r)) || null;
  }
  function historyHtml() {
    const q = sessionQuery.trim().toLowerCase();
    const project = thisProjectCwd();
    let shown = (state.sessions || []).filter((s) => !q || (s.title || '').toLowerCase().includes(q));
    if (project && !allProjects) shown = shown.filter((s) => (s.cwd || '') === project);
    let body;
    if (!shown.length) {
      body = '<div class="agent-chat-empty">' + (q ? 'No chat matches that.' : 'No past sessions.') + '</div>';
    } else if (allProjects && project) {
      const groups = new Map();
      for (const s of shown) {
        const cwd = s.cwd || '';
        if (!groups.has(cwd)) groups.set(cwd, []);
        groups.get(cwd).push(s);
      }
      body = [...groups].map(([cwd, list]) =>
        '<div class="agent-chat-session-group">' + esc(cwd || 'No project') + '</div>' + list.map(sessionRowHtml).join('')).join('');
    } else {
      body = shown.map(sessionRowHtml).join('');
    }
    const toggle = project
      ? '<button class="agent-chat-history-toggle" data-act="allProjects">' +
        (allProjects ? 'This project only' : 'All projects') + '</button>'
      : '';
    return '<div class="agent-chat-history">' +
      '<div class="agent-chat-history-head"><button class="agent-chat-iconbtn" data-act="closeHistory" title="Back">' + icon('arrow-left') + '</button>' +
      '<span class="label">Chat history</span>' + toggle + '</div>' +
      '<div class="agent-chat-history-search"><input id="sessionSearch" type="search" placeholder="Search chats…" value="' + esc(sessionQuery) + '"></div>' +
      '<div class="agent-chat-history-list">' + body + '</div></div>';
  }
  function bannerHtml() {
    const b = state.banner;
    if (!b) return '';
    return '<div class="agent-chat-banner"><span class="agent-chat-status agent-chat-status--ready"></span>' +
      '<span><b>' + esc(b.role || 'A sub-agent') + '</b> is working in your editor (' + esc((b.verbs || []).join(', ')) + ')' + (b.reason ? ' · ' + esc(b.reason) : '') + '</span>' +
      '<button class="agent-chat-banner-btn" data-act="revokeEditor" title="Take the editor back">Revoke</button></div>';
  }
  function offerHtml() {
    const o = state.workspaceOffer;
    if (!o) return '';
    const where = o.where ? ' in the ' + o.where : '';
    const btn = (act, label, extra) => '<button class="agent-chat-banner-btn' + (extra || '') + '" data-act="' + act + '">' + esc(label) + '</button>';
    const text = {
      offer: 'Agents\' commands here run from this computer and stall while VS Code is in the background. Patapsco Remote - Workspace runs them' + (where || ' as real processes') + ' instead.',
      update: 'Patapsco Remote - Workspace' + where + ' is older than this window\'s Patapsco Remote.',
      installing: 'Installing Patapsco Remote - Workspace' + where + '…',
      reload: 'Patapsco Remote - Workspace is installed' + where + '. Reload the window to start it.',
      failed: 'Patapsco Remote - Workspace did not install' + where + ': ' + (o.detail || 'no reason given'),
    }[o.phase] || '';
    const buttons = o.phase === 'offer' || o.phase === 'failed' || o.phase === 'update'
      ? btn('installWorkspace', o.phase === 'failed' ? 'Try again' : (o.phase === 'update' ? 'Update' : 'Install') + (o.where ? ' in ' + o.where : '')) + btn('dismissOffer', 'Not now', ' quiet') + (o.phase === 'offer' ? btn('neverOffer', 'Don\'t ask again', ' quiet') : '')
      : o.phase === 'reload' ? btn('reloadWindow', 'Reload Window') : '';
    return '<div class="agent-chat-banner agent-chat-offer"><span class="agent-chat-status agent-chat-status--pending"></span><span>' + esc(text) + '</span>' + buttons + '</div>';
  }
  function chatSurfaceHtml() {
    if (showHistory) return historyHtml();
    if (!state.selected) {
      const hint = (state.agents || []).length
        ? 'Pick an agent above to chat.'
        : 'No agents found.';
      return '<div class="agent-chat-list"><div class="agent-chat-empty">' + codicon('comment-discussion') + '<div>' + esc(hint) + '</div></div></div>';
    }
    if (!state.messages.length) {
      const recent = state.sessionId ? [] : (state.sessions || []).slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 5);
      const pick = recent.length
        ? '<div class="agent-chat-recent"><div class="agent-chat-session-group">Recent chats</div>' + recent.map(sessionRowHtml).join('') +
          ((state.sessions || []).length > recent.length ? '<button class="agent-chat-history-toggle" data-act="history">All chats</button>' : '') + '</div>'
        : '';
      return clientsHtml() + offerHtml() + bannerHtml() + '<div class="agent-chat-list"><div class="agent-chat-empty">' + codicon('comment-discussion') + '<div>Ask ' + esc(state.selected) + ' anything.</div></div>' + pick + '</div>';
    }
    return clientsHtml() + offerHtml() + bannerHtml() + '<div class="agent-chat-list">' + state.messages.map((m, i, all) => renderMessage(m, i === all.length - 1)).join('') + '</div>';
  }
  function transcriptOnScreen() {
    return !showHistory && !!state.selected && state.messages.length > 0;
  }

  const elAgentList = document.createElement('div'); elAgentList.className = 'agent-chat-aglist';
  const elTabs = document.createElement('div'); elTabs.className = 'agent-chat-tabs'; elTabs.setAttribute('role', 'tablist');
  const elHeader = document.createElement('div'); elHeader.className = 'agent-chat-header';
  const elSurface = document.createElement('div'); elSurface.className = 'agent-chat-surface';
  const elChat = document.createElement('div'); elChat.className = 'agent-chat-chatsurface';
  elSurface.appendChild(elChat);
  const elAsks = document.createElement('div'); elAsks.className = 'agent-chat-asks';
  const elComposer = document.createElement('form'); elComposer.className = 'agent-chat-composer';
  root.appendChild(elAgentList); root.appendChild(elTabs); root.appendChild(elHeader); root.appendChild(elSurface); root.appendChild(elAsks); root.appendChild(elComposer);
  bindAsks();
  buildComposer(elComposer);

  // State arrives every second while a chat is busy; rewriting unchanged buttons kept their tooltips from ever showing.
  const shown = new WeakMap();
  function setHtml(el, html) {
    if (shown.get(el) === html) return;
    el.innerHTML = html;
    shown.set(el, html);
  }
  function renderAgentList() {
    elAgentList.classList.toggle('agent-chat-aglist--collapsed', agentsCollapsed);
    setHtml(elAgentList, agentListHtml());
  }

  let listPinned = true;
  function tabsHtml() {
    const tabs = state.tabs || [];
    if (tabs.length < 2) return '';
    const agents = new Set(tabs.map((t) => t.key)).size > 1;
    return tabs.map((t) => '<div class="agent-chat-tab' + (t.active ? ' active' : '') + '" role="tab" aria-selected="' + !!t.active + '" data-act="switchTab" data-key="' + esc(t.key) + '" data-sid="' + esc(t.sid || '') + '" title="' + esc(t.title + (agents ? ' · ' + t.agent : '')) + '">' +
      '<span class="agent-chat-tab-dot' + (t.streaming ? ' is-live' : '') + '"></span>' +
      '<span class="agent-chat-tab-label"><span class="agent-chat-tab-title">' + esc(t.title) + '</span>' + (agents ? '<span class="agent-chat-tab-agent">' + esc(t.agent) + '</span>' : '') + '</span>' +
      '<span class="agent-chat-tab-close" role="button" aria-label="Close" data-act="closeTab" data-key="' + esc(t.key) + '" data-sid="' + esc(t.sid || '') + '">×</span></div>').join('');
  }
  function render() {
    renderAgentList();
    setHtml(elTabs, tabsHtml());
    elTabs.style.display = (state.tabs || []).length >= 2 ? '' : 'none';
    setHtml(elHeader, headerHtml());
    setHtml(elAsks, asksHtml());
    if (transcriptOnScreen()) renderTranscript();
    else {
      surfaceMode = '';
      elChat.innerHTML = chatSurfaceHtml();
      highlightIn(elChat);
    }
    bindSessionSearch();
    elHeader.style.display = state.selected ? '' : 'none';
    updateComposer();
    scrollBottom();
    refreshPop();
    if (focusComposerNext) { focusComposerNext = false; focusComposer(); }
  }
  function focusComposer() {
    if (showHistory || !state.selected) return;
    const input = elComposer.querySelector('#input');
    if (!input) return;
    input.focus();
    const end = input.value.length;
    try { input.setSelectionRange(end, end); } catch (e) { /* not a text input yet */ }
  }
  function bindSessionSearch() {
    const input = elChat.querySelector('#sessionSearch');
    if (!input) return;
    input.addEventListener('input', () => { sessionQuery = input.value; render(); });
    input.addEventListener('focus', () => { sessionSearchFocused = true; });
    input.addEventListener('blur', () => { sessionSearchFocused = false; });
    if (sessionSearchFocused) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }
  function scrollBottom() {
    const list = elChat.querySelector('.agent-chat-list');
    if (list && listPinned) list.scrollTop = list.scrollHeight;
  }
  // Only the turns whose HTML changed are replaced: a selection or an open card elsewhere in the chat survives an update.
  const turnShown = new WeakMap();
  let surfaceMode = '';
  let surfaceHead = '';
  // zip-ties 83 §1: the gateway replays the recent past; the pages before it load on demand
  // The control is the first child of the list itself (not a strip above it): it is on screen only when the chat is
  // scrolled all the way up, like the TUI's "↑ load older messages". Loading leaves the view at the top so it can be
  // pressed again and again, back to the start of the chat.
  let earlierPending = false;
  function earlierHtml() {
    if (!state.moreBefore) return '';
    return '<div class="agent-chat-earlier"><button type="button" data-act="loadEarlier"' +
      (state.loadingEarlier ? ' disabled' : '') + '>' + icon(state.loadingEarlier ? 'arrow-path' : 'arrow-up') +
      '<span>' + (state.loadingEarlier ? 'Loading older messages…' : 'Load older messages') + '</span></button></div>';
  }
  function renderEarlier(list) {
    const html = earlierHtml();
    let ctl = list.querySelector(':scope > .agent-chat-earlier');
    if (!html) { if (ctl) ctl.remove(); return 0; }
    if (!ctl) { list.insertAdjacentHTML('afterbegin', html); ctl = list.firstElementChild; }
    else if (ctl.outerHTML !== html) { ctl.outerHTML = html; ctl = list.firstElementChild; }
    if (list.firstElementChild !== ctl) list.insertBefore(ctl, list.firstElementChild);
    return 1;
  }
  function renderTranscript() {
    const head = clientsHtml() + offerHtml() + bannerHtml();
    let list = elChat.querySelector(':scope > .agent-chat-list');
    if (surfaceMode !== 'transcript' || !list) {
      elChat.innerHTML = head + '<div class="agent-chat-list"></div>';
      list = elChat.querySelector(':scope > .agent-chat-list');
      surfaceMode = 'transcript';
      surfaceHead = head;
    } else if (surfaceHead !== head) {
      while (elChat.firstChild && elChat.firstChild !== list) elChat.removeChild(elChat.firstChild);
      list.insertAdjacentHTML('beforebegin', head);
      surfaceHead = head;
    }
    noteViewed(list);
    const offset = renderEarlier(list);
    const byId = new Map();
    for (const node of Array.from(list.children)) if (node.dataset.id) byId.set(node.dataset.id, node);
    state.messages.forEach((m, i) => {
      const html = renderMessage(m, i === state.messages.length - 1);
      let node = byId.get(m.id);
      byId.delete(m.id);
      if (!node || turnShown.get(node) !== html) {
        const restore = node ? keepViewed(node) : null;
        const tmp = document.createElement('div'); tmp.innerHTML = html;
        const fresh = tmp.firstElementChild;
        if (node) node.replaceWith(fresh);
        node = fresh;
        turnShown.set(node, html);
        highlightIn(node);
        if (restore) restore(node);
      }
      if (list.children[i + offset] !== node) list.insertBefore(node, list.children[i + offset] || null);
    });
    for (const stale of byId.values()) stale.remove();
    if (earlierPending && !state.loadingEarlier) {  // the older page landed: stay at the top, where the button is
      earlierPending = false;
      listPinned = false;
      list.scrollTop = 0;
    }
  }
  function patchMessage(m) {
    const sel = window.CSS && CSS.escape ? CSS.escape(m.id) : m.id;
    const node = elChat.querySelector('.agent-chat-turn[data-id="' + sel + '"]');
    if (!node) { render(); return; }
    noteViewed(node);
    const html = renderMessage(m, state.messages[state.messages.length - 1] && state.messages[state.messages.length - 1].id === m.id);
    if (turnShown.get(node) === html) return;
    const restore = keepViewed(node);
    const tmp = document.createElement('div'); tmp.innerHTML = html;
    const fresh = tmp.firstElementChild;
    node.replaceWith(fresh);
    turnShown.set(fresh, html);
    highlightIn(fresh);
    restore(fresh);
    scrollBottom();
    refreshPop();
  }

  function renderChips() {
    const chips = elComposer.querySelector('#chips');
    if (!chips) return;
    chips.innerHTML = attachments.map((a, i) => {
      const src = 'data:' + (a.mime || 'application/octet-stream') + ';base64,' + a.b64;
      const k = mediaKind(a.mime);
      const prev = k === 'image' ? '<button type="button" class="agent-chat-chip-preview" title="Preview" data-zoom="' + esc(src) + '"><img src="' + esc(src) + '"></button>'
        : k === 'video' ? '<button type="button" class="agent-chat-chip-preview" title="Preview" data-zoom="' + esc(src) + '" data-zoomkind="video"><video src="' + esc(src) + '" muted></video></button>'
        : '<span>' + (k === 'pdf' ? '📄' : '📎') + '</span>';
      return '<div class="agent-chat-chip">' + prev + '<span class="agent-chat-chip-name">' + esc(a.name) + '</span><button class="agent-chat-chip-remove" data-rm="' + i + '">✕</button></div>';
    }).join('');
    updateSendEnabled();
    stashDraft(draftKey(state));
  }
  function streamingElsewhere() {
    return !!state.streaming && !!state.streamingSessionId && state.streamingSessionId !== state.sessionId;
  }
  function updateComposer() {
    elComposer.style.display = state.selected && !showHistory ? '' : 'none';
    updateSendEnabled();
    renderQueue();
    const typedInput = elComposer.querySelector('#input');
    if (typedInput) typedInput.placeholder = state.readOnly ? 'This chat is read-only' : state.reconnecting ? 'Reconnecting…' : 'Message ' + (state.selected || 'the agent') + '…';
    const attach = elComposer.querySelector('#attach');
    if (attach) {
      attach.disabled = !acceptsImages();
      attach.title = acceptsImages() ? 'Attach files' : 'This agent does not accept images';
    }
    const slash = elComposer.querySelector('#slash');
    if (slash) slash.disabled = !!state.readOnly;
    renderChips();
    renderCtx();
    const typed = elComposer.querySelector('#input');
    if (typed && cmds.items.length) openCmds(typed.value);
    const quiet = elComposer.querySelector('#quiet');
    if (quiet) {
      const n = state.quietSeconds;
      quiet.hidden = !(state.streaming && typeof n === 'number');
      if (!quiet.hidden) {
        quiet.textContent = 'Still working — nothing from the agent for ' + n + 's. Press Stop to give up on it.';
      }
    }
  }
  // While the agent works, typed text queues (sent when the turn ends) and an empty box makes the button Stop.
  function queueing() {
    const input = elComposer.querySelector('#input');
    return !!state.streaming && !streamingElsewhere() && !!state.sessionId && !!(input && input.value.trim());
  }
  function updateSendEnabled() {
    const send = elComposer.querySelector('#send');
    const input = elComposer.querySelector('#input');
    if (!send) return;
    const empty = !(input && input.value.trim()) && !attachments.length;
    const elsewhere = streamingElsewhere(), queue = queueing();
    const label = state.stopping ? 'Stopping…' : state.readOnly ? 'This chat is read-only' : elsewhere ? 'Busy in another chat'
      : queue ? (attachments.length ? 'Files cannot be queued: send them when the agent is done' : 'Queue: sent when the agent finishes (Enter)')
        : state.streaming ? 'Stop' : 'Send (Enter)';
    const stop = !!state.streaming && !elsewhere && !queue;
    const ic = stop ? 'stop' : 'arrow-up';
    if (send.dataset.icon !== ic) { send.innerHTML = icon(ic); send.dataset.icon = ic; }
    send.title = label;
    send.setAttribute('aria-label', label);
    send.classList.toggle('stop', stop);
    send.disabled = !!state.stopping || elsewhere || !!state.readOnly || (!state.streaming && empty) || (queue && attachments.length > 0);
  }
  let queueEditing = null;
  function renderQueue() {
    const box = elComposer.querySelector('#queue');
    if (!box) return;
    const q = state.queue || [];
    box.hidden = !q.length;
    if (queueEditing && !q.some((x) => x.id === queueEditing)) queueEditing = null;
    setHtml(box, q.length ? '<div class="agent-chat-queue-items">' + q.map((x) => '<div class="agent-chat-queued" data-qid="' + esc(x.id) + '">' +
      (queueEditing === x.id ? '<textarea class="agent-chat-queued-edit" rows="1" aria-label="Edit the queued message">' + esc(x.text) + '</textarea>'
        : '<span class="agent-chat-queued-text">' + esc(x.text) + '</span><button type="button" class="agent-chat-chip-btn" data-qact="edit" title="Edit" aria-label="Edit the queued message">' + icon('pencil-square') + '</button>') +
      '<button type="button" class="agent-chat-chip-btn" data-qact="remove" title="Remove from the queue" aria-label="Remove from the queue">✕</button></div>').join('') + '</div>' +
      '<button type="button" class="agent-chat-chip-btn agent-chat-queue-now" data-qact="now" title="' + (state.streaming ? 'Stop the agent and send these now' : 'Send these now') +
      '" aria-label="Send the queue now">' + icon('paper-airplane') + '</button>' : '');
  }
  function renderCtx() {
    const box = elComposer.querySelector('#ctx');
    if (!box) return;
    const u = state.usage;
    if (!u || !u.size) { box.innerHTML = ''; return; }
    const pct = Math.min(100, Math.max(0, (100 * (u.used || 0)) / u.size));
    const r = 7, c = 2 * Math.PI * r;
    const n = (x) => Number(x || 0).toLocaleString();
    const cost = u.cost && u.cost.amount != null ? ' · cost so far ' + (u.cost.currency && u.cost.currency !== 'USD' ? u.cost.currency + ' ' : '$') + Number(u.cost.amount).toFixed(u.cost.amount < 1 ? 3 : 2) : '';
    const title = 'Context ' + Math.round(pct) + '% used: ' + n(u.used) + ' of ' + n(u.size) + ' tokens' + cost;
    box.className = 'agent-chat-ctx' + (pct >= 85 ? ' high' : '');
    box.title = title;
    box.setAttribute('aria-label', title);
    box.innerHTML = '<svg viewBox="0 0 18 18" width="18" height="18" aria-hidden="true"><circle cx="9" cy="9" r="' + r + '" class="track"></circle>' +
      '<circle cx="9" cy="9" r="' + r + '" class="fill" stroke-dasharray="' + (c * pct / 100).toFixed(2) + ' ' + c.toFixed(2) + '" transform="rotate(-90 9 9)"></circle></svg>';
  }
  function buildComposer(c) {
    c.innerHTML =
      '<div class="agent-chat-cmds" id="cmds" hidden></div>' +
      '<div class="agent-chat-quiet" id="quiet" hidden></div>' +
      '<div class="agent-chat-queue" id="queue" hidden></div>' +
      '<div class="agent-chat-chips" id="chips"></div>' +
      '<div class="agent-chat-entry">' +
      '<textarea class="agent-chat-input" id="input" rows="2" placeholder="Message the agent…"></textarea>' +
      '<div class="agent-chat-entry-bar">' +
      '<button type="button" class="agent-chat-chip-btn agent-chat-slash" id="slash" title="Commands" aria-label="Commands">/</button>' +
      '<button type="button" class="agent-chat-chip-btn" id="attach" title="Attach files">' + icon('files') + '</button>' +
      '<span class="agent-chat-ctx" id="ctx"></span>' +
      '<button type="submit" class="agent-chat-send" id="send" title="Send (Enter)" aria-label="Send">' + icon('arrow-up') + '</button>' +
      '</div>' +
      '<input type="file" id="file" accept="image/*,video/*,audio/*" multiple hidden>' +
      '</div>';
    const input = c.querySelector('#input');
    const file = c.querySelector('#file');
    c.addEventListener('submit', (e) => {
      e.preventDefault();
      if (queueing()) {
        if (attachments.length) return;
        vscode.postMessage({ type: 'enqueue', text: input.value });
        input.value = ''; input.style.height = 'auto'; closeCmds(); updateSendEnabled(); stashDraft(draftKey(state));
        return;
      }
      if (state.streaming) { if (!state.stopping && !streamingElsewhere()) vscode.postMessage({ type: 'stop' }); return; }
      const text = input.value;
      if (!text.trim() && !attachments.length) return;
      vscode.postMessage({ type: 'send', text, attachments });
      input.value = ''; input.style.height = 'auto'; attachments = []; renderChips(); closeCmds(); stashDraft(draftKey(state));
    });
    c.addEventListener('click', (e) => {
      const b = e.target.closest('[data-qact]');
      if (!b) return;
      e.preventDefault();
      const row = b.closest('[data-qid]'); const id = row ? row.dataset.qid : null;
      if (b.dataset.qact === 'remove') vscode.postMessage({ type: 'withdrawQueued', id });
      else if (b.dataset.qact === 'now') vscode.postMessage({ type: 'sendQueuedNow' });
      else if (b.dataset.qact === 'edit') {
        queueEditing = id; renderQueue();
        const ta = c.querySelector('.agent-chat-queued-edit');
        if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
      }
    });
    c.addEventListener('keydown', (e) => {
      if (!e.target.classList || !e.target.classList.contains('agent-chat-queued-edit')) return;
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.target.blur(); }
      else if (e.key === 'Escape') { e.preventDefault(); queueEditing = null; renderQueue(); }
    });
    c.addEventListener('focusout', (e) => {
      const ta = e.target;
      if (!ta.classList || !ta.classList.contains('agent-chat-queued-edit')) return;
      const id = ta.closest('[data-qid]').dataset.qid;
      if (queueEditing !== id) return;
      queueEditing = null;
      const text = ta.value.trim(); const cur = (state.queue || []).find((x) => x.id === id);
      if (text && cur && text !== cur.text) vscode.postMessage({ type: 'editQueued', id, text });
      renderQueue();
    });
    input.addEventListener('keydown', (e) => {
      if (cmdKeydown(e, input)) return;
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); c.requestSubmit(); }
    });
    input.addEventListener('input', () => {
      input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 192) + 'px';
      stashDraft(draftKey(state));
      openCmds(input.value);
      updateSendEnabled();
    });
    c.querySelector('#slash').addEventListener('click', () => {
      if (!input.value.startsWith('/')) input.value = '/';
      input.focus(); input.setSelectionRange(input.value.length, input.value.length);
      openCmds(input.value); updateSendEnabled();
    });
    input.addEventListener('blur', () => setTimeout(closeCmds, 120));
    c.querySelector('#cmds').addEventListener('mousedown', (e) => {
      const row = e.target.closest('[data-cmd]');
      if (!row) return;
      e.preventDefault();
      applyCmd(input, row.dataset.cmd);
    });
    c.querySelector('#attach').addEventListener('click', () => file.click());
    file.addEventListener('change', () => { ingest(file.files); file.value = ''; });
    input.addEventListener('paste', (e) => { const f = [...(e.clipboardData?.files || [])]; if (f.length) { e.preventDefault(); ingest(f); } });
    c.addEventListener('dragover', (e) => { e.preventDefault(); c.classList.add('dragover'); });
    c.addEventListener('dragleave', () => c.classList.remove('dragover'));
    c.addEventListener('drop', (e) => { e.preventDefault(); c.classList.remove('dragover'); if (e.dataTransfer?.files?.length) ingest(e.dataTransfer.files); });
    c.querySelector('#chips').addEventListener('click', (e) => { const b = e.target.closest('[data-rm]'); if (b) { attachments.splice(+b.dataset.rm, 1); renderChips(); } });
  }
  // ACP advertises commands but never completes their arguments, so the menu
  // only matches the command word, and only as the whole message so far.
  var cmds = { items: [], active: 0 };
  function matchCmds(text) {
    const m = /^\/([^\s]*)$/.exec(text);
    if (!m) return [];
    const q = m[1].toLowerCase();
    return (state.commands || []).filter((c) => c && c.name && c.name.toLowerCase().startsWith(q));
  }
  function openCmds(text) {
    cmds.items = matchCmds(text);
    if (cmds.active >= cmds.items.length) cmds.active = 0;
    renderCmds();
  }
  function closeCmds() {
    if (!cmds.items.length) return;
    cmds.items = []; cmds.active = 0;
    renderCmds();
  }
  function renderCmds() {
    const box = elComposer.querySelector('#cmds');
    if (!box) return;
    box.hidden = !cmds.items.length;
    box.innerHTML = cmds.items.map((c, i) => {
      const hint = c.input && c.input.hint ? '<span class="agent-chat-cmd-hint">' + esc(c.input.hint) + '</span>' : '';
      const desc = c.description ? '<span class="agent-chat-cmd-desc">' + esc(c.description) + '</span>' : '';
      return '<div class="agent-chat-cmd' + (i === cmds.active ? ' agent-chat-cmd--active' : '') + '" data-cmd="' + esc(c.name) + '">' +
        '<span class="agent-chat-cmd-name">/' + esc(c.name) + '</span>' + hint + desc + '</div>';
    }).join('');
    const active = box.querySelector('.agent-chat-cmd--active');
    if (active) active.scrollIntoView({ block: 'nearest' });
  }
  function applyCmd(input, name) {
    input.value = '/' + name + ' ';
    closeCmds();
    input.focus();
    input.dispatchEvent(new Event('input'));
  }
  function cmdKeydown(e, input) {
    if (!cmds.items.length) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      cmds.active = (cmds.active + (e.key === 'ArrowDown' ? 1 : cmds.items.length - 1)) % cmds.items.length;
      renderCmds();
      return true;
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      applyCmd(input, cmds.items[cmds.active].name);
      return true;
    }
    if (e.key === 'Escape') { e.preventDefault(); closeCmds(); return true; }
    return false;
  }

  function ingest(files) {
    [...files].forEach((f) => {
      const reader = new FileReader();
      reader.onload = () => {
        const url = String(reader.result || ''); const comma = url.indexOf(',');
        attachments.push({ name: f.name || 'pasted', mime: f.type || 'application/octet-stream', bytes: f.size || 0, b64: comma >= 0 ? url.slice(comma + 1) : url });
        renderChips();
      };
      reader.readAsDataURL(f);
    });
  }

  root.addEventListener('click', (e) => {
    const z = e.target.closest('[data-zoom]');
    if (z) { zoom = { src: z.dataset.zoom, kind: z.dataset.zoomkind }; renderZoom(); return; }
    const el = e.target.closest('[data-act]');
    if (showAsk && (!el || (el.dataset.act !== 'askMenu' && el.dataset.act !== 'setAsk'))) { showAsk = false; render(); }
    if (!el) return;
    const act = el.dataset.act, sid = el.dataset.sid;
    if (act === 'chooseAgent') { vscode.postMessage({ type: 'chooseAgent', id: el.dataset.key }); }
    else if (act === 'loadEarlier') { earlierPending = true; listPinned = false; vscode.postMessage({ type: 'loadEarlier' }); }
    else if (act === 'closeTab') { e.stopPropagation(); vscode.postMessage({ type: 'closeTab', id: el.dataset.key, sid: el.dataset.sid || null }); }
    else if (act === 'switchTab') { showHistory = false; focusComposerNext = true; vscode.postMessage({ type: 'switchTab', id: el.dataset.key, sid: el.dataset.sid || null }); }
    else if (act === 'toggleAgents') { agentsCollapsed = !agentsCollapsed; renderAgentList(); }
    else if (act === 'refreshAgents') { e.stopPropagation(); vscode.postMessage({ type: 'refreshAgents' }); }
    else if (act === 'switch') vscode.postMessage({ type: 'switchAgent' });
    else if (act === 'new') { showHistory = false; focusComposerNext = true; vscode.postMessage({ type: 'newChat' }); }
    else if (act === 'history' && showHistory) { showHistory = false; focusComposerNext = true; render(); }
    else if (act === 'history') { showHistory = true; render(); vscode.postMessage({ type: 'syncSessions' }); }
    else if (act === 'allProjects') { allProjects = !allProjects; render(); }
    else if (act === 'closeHistory') { showHistory = false; focusComposerNext = true; render(); }
    else if (act === 'switchSession') { showHistory = false; focusComposerNext = true; vscode.postMessage({ type: 'switchSession', id: sid }); }
    else if (act === 'delete') { e.stopPropagation(); vscode.postMessage({ type: 'deleteSession', id: sid }); }
    else if (act === 'rename') { e.stopPropagation(); beginRename(sid); }
    else if (act === 'revokeEditor') { e.stopPropagation(); vscode.postMessage({ type: 'revokeEditor' }); }
    else if (act === 'installWorkspace') { e.stopPropagation(); vscode.postMessage({ type: 'installWorkspace' }); }
    else if (act === 'dismissOffer' || act === 'neverOffer') { e.stopPropagation(); vscode.postMessage({ type: 'dismissWorkspaceOffer', forever: act === 'neverOffer' }); }
    else if (act === 'reloadWindow') { e.stopPropagation(); vscode.postMessage({ type: 'reloadWindow' }); }
    else if (act === 'openArtifact') { e.stopPropagation(); vscode.postMessage({ type: 'openArtifact', id: el.dataset.aid, sessionId: state.sessionId }); }
    else if (act === 'port') { e.stopPropagation(); const p = portCards.get(el.dataset.id); if (p) p.busy = true; vscode.postMessage({ type: 'port', op: el.dataset.op, id: el.dataset.id }); render(); }
    else if (act === 'toolOutput') { e.stopPropagation(); vscode.postMessage({ type: 'toolOutput', tid: el.dataset.tid }); }
    else if (act === 'askMenu') { e.stopPropagation(); showAsk = !showAsk; render(); }
    else if (act === 'setAsk') { e.stopPropagation(); showAsk = false; vscode.postMessage({ type: 'setAsk', mode: el.dataset.mode }); render(); }
    else if (act === 'shareWorkspace') { e.stopPropagation(); vscode.postMessage({ type: 'shareWorkspace', on: !state.localAttached }); }
    else if (act === 'clients') { e.stopPropagation(); showClients = !showClients; render(); }
    else if (act === 'artifacts') { e.stopPropagation(); vscode.postMessage({ type: 'artifacts', id: state.sessionId }); }
    else if (act === 'terminal') { e.stopPropagation(); vscode.postMessage({ type: 'terminal', id: state.sessionId }); }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (showAsk) { showAsk = false; render(); }
    else if (showHistory) { showHistory = false; focusComposerNext = true; render(); }
  });
  elChat.addEventListener('click', (e) => {
    const sum = e.target.closest('summary');
    const d = sum && sum.parentElement;
    if (d && d.dataset && d.dataset.fold) userOpen.set(d.dataset.fold, !d.open);
  }, true);
  elChat.addEventListener('click', (e) => {
    const btn = e.target.closest('.agent-chat-copy');
    if (!btn) return;
    const pre = btn.parentElement;
    const code = pre.querySelector('code');
    copyText(code ? code.textContent : pre.textContent).then(() => {
      btn.innerHTML = codicon('check'); btn.classList.add('done');
      setTimeout(() => { btn.innerHTML = codicon('copy'); btn.classList.remove('done'); }, 1200);
    }, () => {});
  });
  elChat.addEventListener('toggle', (e) => {
    const d = e.target;
    if (!d || !d.dataset) return;
    if (d.dataset.work) { if (d.open) workOpen.add(d.dataset.work); else workOpen.delete(d.dataset.work); }
    else if (d.dataset.fold) userOpen.set(d.dataset.fold, d.open);
    else return;
    if (!d.open || !d.hasAttribute('data-lazy')) return;
    const turn = d.closest('.agent-chat-turn');
    const m = turn && state.messages.find((x) => x.id === turn.dataset.id);
    if (m) patchMessage(m);
  }, true);
  function beginRename(sid) {
    const row = elChat.querySelector('.agent-chat-session[data-sid="' + sid + '"] .agent-chat-session-title');
    if (!row) return;
    const cur = row.textContent;
    row.innerHTML = '<input class="agent-chat-rename-input" value="' + esc(cur) + '">';
    const inp = row.querySelector('input'); inp.focus(); inp.select();
    const commit = () => vscode.postMessage({ type: 'renameSession', id: sid, title: inp.value });
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } if (e.key === 'Escape') render(); });
    inp.addEventListener('blur', commit);
  }
  function renderZoom() {
    document.querySelector('.agent-chat-zoom')?.remove();
    if (!zoom) return;
    const div = document.createElement('div'); div.className = 'agent-chat-zoom';
    div.innerHTML = (zoom.kind === 'video' ? '<video src="' + esc(zoom.src) + '" controls autoplay></video>' : '<img src="' + esc(zoom.src) + '">') + '<button class="agent-chat-zoom-close">✕</button>';
    div.addEventListener('click', () => { zoom = null; renderZoom(); });
    document.body.appendChild(div);
  }
  elChat.addEventListener('scroll', (e) => {
    const list = e.target.closest('.agent-chat-list'); if (!list) return;
    listPinned = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
  }, true);

  const SYNC_POLL_MS = 20000;
  function requestSync() {
    if (document.hidden || !state.selected || state.streaming) return;
    vscode.postMessage({ type: 'syncSessions' });
  }
  setInterval(requestSync, SYNC_POLL_MS);
  window.addEventListener('focus', requestSync);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) requestSync(); });

  let resyncAsked = false;
  function askResync() {
    if (resyncAsked) return;
    resyncAsked = true;
    vscode.postMessage({ type: 'resync' });
  }
  const { mergeWire, withoutHeld } = window.ztChatWire;
  const patchDue = new Set();
  let patchFrame = 0;
  function paintPatches() {
    patchFrame = 0;
    const due = Array.from(patchDue);
    patchDue.clear();
    for (const id of due) {
      const m = state.messages.find((x) => x.id === id);
      if (m) patchMessage(m);
    }
    updateComposer();
  }

  window.addEventListener('message', (ev) => {
    const msg = ev.data;
    if (msg.type === 'state') {
      const prev = state;
      const held = new Map((prev.messages || []).map((m) => [m.id, m]));
      let lost = false;
      const messages = (msg.state.messages || []).map((m) => {
        const merged = mergeWire(held.get(m.id), m);
        if (merged) return merged;
        lost = true;
        return held.get(m.id) || withoutHeld(m);
      });
      if (lost) askResync(); else resyncAsked = false;
      state = Object.assign({}, msg.state, { messages });
      patchDue.clear();
      switchDraft(prev, state);
      render();
    }
    else if (msg.type === 'toolMedia') {
      toolMedia.set(msg.tid + '#' + msg.i, msg.dataUrl || '');
      render();
    }
    else if (msg.type === 'artifact') {
      artifacts.set(msg.id, { meta: msg.meta || null, thumb: msg.thumb || '', error: msg.error || '' });
      render();
    }
    else if (msg.type === 'portCard') { portCards.set(msg.id, msg.card || {}); render(); }
    else if (msg.type === 'patch') {
      if (msg.sessionId && state.sessionId && msg.sessionId !== state.sessionId) return;
      const i = state.messages.findIndex((m) => m.id === msg.message.id);
      // An unknown id outside a turn is one a replay superseded.
      if (i < 0 && !state.streaming) return;
      const merged = mergeWire(i >= 0 ? state.messages[i] : null, msg.message);
      if (!merged) { askResync(); return; }
      if (i >= 0) state.messages[i] = merged; else state.messages.push(merged);
      // Painted once per frame: a 250 tok/s stream still shows every frame's text.
      patchDue.add(merged.id);
      if (!patchFrame) patchFrame = requestAnimationFrame(paintPatches);
    }
  });

  // The dot's report floats (position: fixed) beside the dot, so a streaming turn redrawn under it cannot move it.
  const pop = document.createElement('div'); pop.className = 'agent-chat-pop'; pop.setAttribute('role', 'tooltip'); pop.hidden = true;
  document.body.appendChild(pop);
  let popFor = null;
  let popTimer;
  const when = (t) => (t ? new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'medium' }) : '');
  function took(s) { return s < 1 ? Math.round(s * 1000) + ' ms' : s < 90 ? s.toFixed(1) + ' s' : Math.floor(s / 60) + ' min ' + Math.round(s % 60) + ' s'; }
  function popHtml(meta) {
    const secs = meta.started && meta.ended ? (meta.ended - meta.started) / 1000 : 0;
    const rows = [
      ['Started', when(meta.started) || 'not recorded'],
      meta.ended && meta.ended !== meta.started ? ['Last update', when(meta.ended)] : null,
      secs > 0 ? ['Took', took(secs)] : null,
      meta.status ? ['Status', meta.status] : null,
      meta.input ? ['Input', meta.input] : null,
      meta.output ? ['Output', meta.output.toLocaleString() + ' chars'] : null,
      meta.failed ? ['Failed', String(meta.failed)] : null,
      meta.via ? ['From', meta.via] : null,
      meta.files ? ['Files', String(meta.files)] : null,
      meta.len ? ['Length', meta.len.toLocaleString() + ' chars'] : null,
      meta.id ? ['Call id', meta.id] : null,
    ].filter(Boolean);
    return '<b>' + esc(meta.title || '') + '</b>' + rows.map(([k, v]) => '<span class="agent-chat-pop-row"><span class="sub">' + esc(k) + '</span><span>' + esc(v) + '</span></span>').join('');
  }
  function showPop(dot) {
    let meta = {};
    try { meta = JSON.parse(dot.dataset.meta || '{}'); } catch { /* none */ }
    popFor = dot.dataset.dot;
    pop.innerHTML = popHtml(meta);
    pop.hidden = false;
    const r = dot.getBoundingClientRect();
    const w = pop.offsetWidth; const h = pop.offsetHeight;
    pop.style.left = Math.max(4, Math.min(r.right + 8, window.innerWidth - w - 4)) + 'px';
    pop.style.top = Math.max(4, r.bottom + h + 8 < window.innerHeight ? r.top - 6 : r.bottom - h + 6) + 'px';
  }
  function hidePop() { clearTimeout(popTimer); popFor = null; pop.hidden = true; }
  function dotAt(key) { return key ? elChat.querySelector('.agent-chat-dot[data-dot="' + (window.CSS && CSS.escape ? CSS.escape(key) : key) + '"]') : null; }
  /** After a redraw: the report follows its dot's new element, or goes with it. */
  function refreshPop() {
    if (!popFor) return;
    const dot = dotAt(popFor);
    if (dot) showPop(dot); else hidePop();
  }
  elChat.addEventListener('mouseover', (e) => {
    const dot = e.target.closest && e.target.closest('.agent-chat-dot');
    if (!dot || popFor === dot.dataset.dot) return;
    clearTimeout(popTimer);
    if (e.altKey) showPop(dot); else popTimer = setTimeout(() => showPop(dot), 500);
  });
  elChat.addEventListener('mouseout', (e) => {
    const dot = e.target.closest && e.target.closest('.agent-chat-dot');
    if (dot && !(e.relatedTarget && dot.contains(e.relatedTarget))) hidePop();
  });
  elChat.addEventListener('click', (e) => {
    const dot = e.target.closest && e.target.closest('.agent-chat-dot');
    if (!dot) return;
    if (popFor === dot.dataset.dot) hidePop(); else showPop(dot);
  });
  elChat.addEventListener('scroll', hidePop, true);
  setInterval(() => { if (surfaceMode === 'transcript') renderTranscript(); }, 60_000);

  // Our own tooltip: the title bar is rewritten while you hover, and a native one only shows on an element that lives.
  const tip = document.createElement('div'); tip.className = 'agent-chat-tip'; tip.setAttribute('role', 'tooltip'); tip.hidden = true;
  document.body.appendChild(tip);
  let tipFor = null; let tipTimer = 0; let pointer = { x: -1, y: -1 };
  function tipText(el) {
    if (el.hasAttribute('title')) {
      el.dataset.tip = el.getAttribute('title');
      el.removeAttribute('title');
      if (el.matches('button, [role="button"]') && !el.hasAttribute('aria-label')) el.setAttribute('aria-label', el.dataset.tip);
    }
    return el.dataset.tip || '';
  }
  function tipTarget(node) { return node && node.closest ? node.closest('[title],[data-tip]') : null; }
  function hideTip() { clearTimeout(tipTimer); tipFor = null; tip.hidden = true; }
  function showTip(el) {
    const text = tipText(el);
    if (!text) return;
    tip.textContent = text; tip.hidden = false;
    const r = el.getBoundingClientRect(); const t = tip.getBoundingClientRect();
    const left = Math.max(4, Math.min(r.left + r.width / 2 - t.width / 2, window.innerWidth - t.width - 4));
    const below = r.bottom + 6;
    tip.style.left = left + 'px';
    tip.style.top = (below + t.height > window.innerHeight - 4 ? r.top - t.height - 6 : below) + 'px';
  }
  function armTip(el) {
    if (el === tipFor) return;
    if (el && tipFor && !tipFor.isConnected && !tip.hidden && tipText(el) === tip.textContent) { tipFor = el; return; }
    hideTip();
    if (!el) return;
    tipText(el);
    tipFor = el;
    tipTimer = setTimeout(() => {
      const now = el.isConnected ? el : tipTarget(document.elementFromPoint(pointer.x, pointer.y));
      if (now) { tipFor = now; showTip(now); }
    }, 150);
  }
  document.addEventListener('mousemove', (e) => { pointer = { x: e.clientX, y: e.clientY }; }, true);
  document.addEventListener('mouseover', (e) => armTip(tipTarget(e.target)));
  document.addEventListener('mouseleave', hideTip);
  document.addEventListener('mousedown', hideTip, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTip(); }, true);
  document.addEventListener('scroll', hideTip, true);
  document.addEventListener('focusin', (e) => { const el = tipTarget(e.target); if (el && el.matches(':focus-visible')) { armTip(el); } });
  document.addEventListener('focusout', hideTip);

  render();
  vscode.postMessage({ type: 'ready' });
})();
