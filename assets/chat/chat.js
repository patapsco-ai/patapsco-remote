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
    'chevron-right': '<path d="M6.146 3.146a.5.5 0 0 0 0 .707l4.146 4.146-4.146 4.146a.5.5 0 0 0 .707.707l4.5-4.5a.5.5 0 0 0 0-.707l-4.5-4.5a.5.5 0 0 0-.707 0Z"/>',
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
    if (!scope || !window.hljs) return;
    scope.querySelectorAll('pre code').forEach((el) => { try { hljs.highlightElement(el); } catch { /* unknown lang */ } });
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

  function renderToolCard(c) {
    const status = c.status || (c.result ? 'done' : 'running');
    const args = parseLooseJSON(c.arguments);
    const result = parseLooseJSON(c.result);
    const argsRaw = args && typeof args === 'object' ? JSON.stringify(args, null, 2) : (c.arguments || '');
    const argsText = argsRaw.trim() === '{}' ? '' : argsRaw;
    const media = detectResultMedia(result);
    const pruned = stripMediaKeys(result);
    const resultText = result == null ? (c.result || '') : (typeof result === 'string' ? result : JSON.stringify(pruned, null, 2));
    const summary = result && typeof result === 'object' && typeof result.summary === 'string' ? result.summary : (typeof result === 'string' ? result : '');
    const badge = icon(TOOL_ICON[status] || 'clock');
    const where = (c.locations || []).map((l) => l.path + (l.line ? ':' + l.line : '')).join(', ');
    const key = c.id ? 'tool:' + c.id : '';
    const open = foldOpen(key, status === 'running' || status === 'error');
    let body = '';
    if (argsText) body += '<div class="agent-chat-toolcard-label">Input</div><pre class="agent-chat-toolcard-block">' + esc(argsText) + '</pre>';
    if (resultText) body += '<div class="agent-chat-toolcard-label">Output</div><pre class="agent-chat-toolcard-block">' + esc(resultText) + '</pre>';
    if (media) body += '<div class="agent-chat-toolcard-label">Media</div>' + mediaHtml('data:' + media.mime + ';base64,' + media.b64, mediaKind(media.mime), c.name || 'tool');
    return '<details class="agent-chat-toolcard agent-chat-toolcard--' + status + '"' + (key ? ' data-fold="' + esc(key) + '"' : '') + (open ? ' open' : '') + '>' +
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
    return { kind: 'tool', live: /running|pending|in_progress/.test(st), failed: /error|failed/.test(st), html: '<div class="agent-chat-toolcalls">' + renderToolCard(c) + '</div>' };
  }
  function thinkPiece(t, m, n, live, open) {
    const key = 'think:' + m.id + ':' + n;
    return { kind: 'think', live, html: '<details class="agent-chat-think" data-fold="' + esc(key) + '"' + (foldOpen(key, live || open) ? ' open' : '') + '><summary>' + (live ? 'Thinking…' : 'Thinking') + '</summary><div class="agent-chat-think-content">' + esc((t.text || '').trim()) + '</div></details>' };
  }
  function textPiece(text, m) {
    return { kind: 'text', html: '<div class="agent-chat-msg agent-chat-msg-assistant' + (m.error ? ' agent-chat-msg-error' : '') + '">' + md(text.trim()) + '</div>' };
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
    return pieces;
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
    const failed = tools.filter((p) => p.failed).length;
    const live = !!m._streaming && (atEnd || run.some((p) => p.live));
    const what = tools.length ? tools.length + ' tool call' + (tools.length === 1 ? '' : 's') : run.length + ' thoughts';
    return '<details class="agent-chat-work' + (live ? ' is-live' : '') + '" data-work="' + esc(key) + '"' + (workOpen.has(key) ? ' open' : '') + '>' +
      '<summary><span class="agent-chat-work-icon' + (live ? ' spin' : '') + '">' + icon(live ? 'arrow-path' : 'command-line') + '</span>' +
      '<b>' + (live ? 'Working' : 'Worked') + '</b><span class="sub"> · ' + what + (failed ? ' · ' + failed + ' failed' : '') + '</span></summary>' +
      '<div class="agent-chat-work-body">' + run.map((p) => p.html).join('') + '</div></details>';
  }
  /** zip-ties' work groups: two or more tool calls and thoughts in a row fold until the agent speaks to you. */
  function assistantHtml(m) {
    const pieces = assistantPieces(m);
    if (state.groupWork === false) return pieces.map((p) => p.html).join('');
    let out = '';
    let run = [];
    let n = 0;
    const flush = (atEnd) => {
      if (run.filter((p) => p.kind !== 'text').length >= 2) out += workHtml(run, m, m.id + ':' + n++, atEnd);
      else out += run.map((p) => p.html).join('');
      run = [];
    };
    for (const p of pieces) {
      if (p.kind === 'text') { flush(false); out += p.html; } else run.push(p);
    }
    flush(true);
    return out;
  }

  function renderMessage(m) {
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
    } else {
      let html = assistantHtml(m);
      if (m._streaming) html += busyHtml();
      inner = html;
    }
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
      const type = opts ? 'choice' : multi ? 'multi' : x.type === 'boolean' ? 'boolean' : x.type === 'number' || x.type === 'integer' ? 'number' : x.type === 'string' ? 'text' : null;
      return type ? { key, type, opts: opts || multi, title: x.title || '', description: x.description || '', required: req.has(key),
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
      if (!got.missing.length) { answerAsk(a.id, { action: 'accept', content: got.content }); return; }  // one click answers when nothing else is needed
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
  function clientsBtn() {
    const n = (state.clients || []).length;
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
    const rows = list.map((c) => {
      const mine = c.id === state.clientId;
      const person = c.person && c.person.id !== myPerson ? (c.person.name || c.person.id) : '';
      return '<li' + (mine ? ' class="me"' : '') + ' title="' + esc([c.name, c.workspace || 'no folder', person].filter(Boolean).join(' — ')) + '">' +
        '<b>' + esc(c.name) + '</b>' + (c.workspace ? ' <span>' + esc(baseName(c.workspace)) + '</span>' : '') +
        (person ? ' <span>' + esc(person) + '</span>' : '') + (mine ? ' <em>this window</em>' : '') + '</li>';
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
      return clientsHtml() + bannerHtml() + '<div class="agent-chat-list"><div class="agent-chat-empty">' + codicon('comment-discussion') + '<div>Ask ' + esc(state.selected) + ' anything.</div></div>' + pick + '</div>';
    }
    return clientsHtml() + bannerHtml() + '<div class="agent-chat-list">' + state.messages.map(renderMessage).join('') + '</div>';
  }
  function transcriptOnScreen() {
    return !showHistory && !!state.selected && state.messages.length > 0;
  }

  const elAgentList = document.createElement('div'); elAgentList.className = 'agent-chat-aglist';
  const elHeader = document.createElement('div'); elHeader.className = 'agent-chat-header';
  const elSurface = document.createElement('div'); elSurface.className = 'agent-chat-surface';
  const elChat = document.createElement('div'); elChat.className = 'agent-chat-chatsurface';
  elSurface.appendChild(elChat);
  const elAsks = document.createElement('div'); elAsks.className = 'agent-chat-asks';
  const elComposer = document.createElement('form'); elComposer.className = 'agent-chat-composer';
  root.appendChild(elAgentList); root.appendChild(elHeader); root.appendChild(elSurface); root.appendChild(elAsks); root.appendChild(elComposer);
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
  function render() {
    renderAgentList();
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
  function renderTranscript() {
    const head = clientsHtml() + bannerHtml();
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
    const byId = new Map();
    for (const node of Array.from(list.children)) byId.set(node.dataset.id, node);
    state.messages.forEach((m, i) => {
      const html = renderMessage(m);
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
      if (list.children[i] !== node) list.insertBefore(node, list.children[i] || null);
    });
    for (const stale of byId.values()) stale.remove();
  }
  function patchMessage(m) {
    const sel = window.CSS && CSS.escape ? CSS.escape(m.id) : m.id;
    const node = elChat.querySelector('.agent-chat-turn[data-id="' + sel + '"]');
    if (!node) { render(); return; }
    noteViewed(node);
    const html = renderMessage(m);
    if (turnShown.get(node) === html) return;
    const restore = keepViewed(node);
    const tmp = document.createElement('div'); tmp.innerHTML = html;
    const fresh = tmp.firstElementChild;
    node.replaceWith(fresh);
    turnShown.set(fresh, html);
    highlightIn(fresh);
    restore(fresh);
    scrollBottom();
  }

  function renderChips() {
    const chips = elComposer.querySelector('#chips');
    if (!chips) return;
    chips.innerHTML = attachments.map((a, i) => {
      const src = 'data:' + (a.mime || 'application/octet-stream') + ';base64,' + a.b64;
      const k = mediaKind(a.mime);
      const prev = k === 'image' ? '<img src="' + esc(src) + '">' : k === 'video' ? '<video src="' + esc(src) + '" muted></video>' : '<span>' + (k === 'pdf' ? '📄' : '📎') + '</span>';
      return '<div class="agent-chat-chip">' + prev + '<span class="agent-chat-chip-name">' + esc(a.name) + '</span><button class="agent-chat-chip-remove" data-rm="' + i + '">✕</button></div>';
    }).join('');
    updateSendEnabled();
  }
  function streamingElsewhere() {
    return !!state.streaming && !!state.streamingSessionId && state.streamingSessionId !== state.sessionId;
  }
  function updateComposer() {
    elComposer.style.display = state.selected && !showHistory ? '' : 'none';
    const send = elComposer.querySelector('#send');
    if (send) {
      const elsewhere = streamingElsewhere();
      const label = state.stopping ? 'Stopping…' : state.readOnly ? 'This chat is read-only' : elsewhere ? 'Busy in another chat'
        : state.streaming ? 'Stop' : 'Send (Enter)';
      const ic = state.streaming && !elsewhere ? 'stop' : 'arrow-up';
      if (send.dataset.icon !== ic) { send.innerHTML = icon(ic); send.dataset.icon = ic; }
      send.title = label;
      send.setAttribute('aria-label', label);
      send.classList.toggle('stop', !!state.streaming && !elsewhere);
      updateSendEnabled();
    }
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
  function updateSendEnabled() {
    const send = elComposer.querySelector('#send');
    const input = elComposer.querySelector('#input');
    if (!send) return;
    const empty = !(input && input.value.trim()) && !attachments.length;
    send.disabled = !!state.stopping || streamingElsewhere() || !!state.readOnly || (!state.streaming && empty);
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
      if (state.streaming) { if (!state.stopping && !streamingElsewhere()) vscode.postMessage({ type: 'stop' }); return; }
      const text = input.value;
      if (!text.trim() && !attachments.length) return;
      vscode.postMessage({ type: 'send', text, attachments });
      input.value = ''; input.style.height = 'auto'; attachments = []; renderChips(); closeCmds();
    });
    input.addEventListener('keydown', (e) => {
      if (cmdKeydown(e, input)) return;
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); c.requestSubmit(); }
    });
    input.addEventListener('input', () => {
      input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 192) + 'px';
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
  elChat.addEventListener('toggle', (e) => {
    const d = e.target;
    if (!d || !d.dataset || !d.dataset.work) return;
    if (d.open) workOpen.add(d.dataset.work); else workOpen.delete(d.dataset.work);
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

  window.addEventListener('message', (ev) => {
    const msg = ev.data;
    if (msg.type === 'state') { state = msg.state; render(); }
    else if (msg.type === 'patch') {
      if (msg.sessionId && state.sessionId && msg.sessionId !== state.sessionId) return;
      const i = state.messages.findIndex((m) => m.id === msg.message.id);
      // An unknown id outside a turn is one a replay superseded.
      if (i < 0 && !state.streaming) return;
      if (i >= 0) state.messages[i] = msg.message; else state.messages.push(msg.message);
      patchMessage(msg.message);
      updateComposer();
    }
  });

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
