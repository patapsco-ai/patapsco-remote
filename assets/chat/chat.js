(function () {
  const vscode = acquireVsCodeApi();
  const root = document.getElementById('root');

  let state = { selected: null, selectedKey: null, sub: '', status: { kind: 'probing' }, protocol: null, inWorkspace: true, agents: [], sessions: [], sessionId: null, messages: [], streaming: false, terminals: [] };
  let showHistory = false;
  let sessionQuery = '';
  let sessionSearchFocused = false;
  let focusComposerNext = false;
  let allProjects = false;
  let agentsCollapsed = false;
  let attachments = [];
  let zoom = null;
  let activeTab = 'chat';
  const terms = {};        // id -> { term, fit, buf, host }
  let seenTerms = new Set();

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
  };
  function icon(name) {
    return '<svg class="agent-chat-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">' + (PATHS[name] || '') + '</svg>';
  }

  const TOOL_ICON = { running: 'arrow-path', error: 'exclamation-triangle', done: 'check-circle' };
  const KIND_ICON = { read: 'arrow-right-on-rectangle', edit: 'pencil-square', execute: 'command-line' };

  const CODICONS = {
    remote: '<path d="M3.146 5.147a.5.5 0 0 1 .707 0l4 4a.5.5 0 0 1 0 .706l-4 4a.498.498 0 0 1-.707 0 .5.5 0 0 1 0-.707l3.646-3.645-3.646-3.647a.5.5 0 0 1 0-.707ZM12.146 1.147a.5.5 0 0 1 .707.707L9.207 5.501l3.647 3.646a.5.5 0 0 1-.708.707l-4-4a.5.5 0 0 1 0-.707l4-4Z"/>',
    'link-external': '<path d="M15 9.5v3c0 1.379-1.121 2.5-2.5 2.5h-9A2.502 2.502 0 0 1 1 12.5v-9C1 2.121 2.121 1 3.5 1h3a.5.5 0 0 1 0 1h-3C2.673 2 2 2.673 2 3.5v9c0 .827.673 1.5 1.5 1.5h9c.827 0 1.5-.673 1.5-1.5v-3a.5.5 0 0 1 1 0ZM14.5 1h-5a.5.5 0 0 0 0 1h3.793L9.147 6.146a.5.5 0 0 0 .708.707l4.146-4.146V6.5a.5.5 0 0 0 1 0v-5a.5.5 0 0 0-.5-.5H14.5Z"/>',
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
  function b64ToBytes(b64) {
    const bin = atob(b64); const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function parseThinking(raw) {
    if (!raw) return { content: '', segments: [] };
    const OPENERS = ['<think>', '<thinking>'];
    const CLOSERS = { '<think>': '</think>', '<thinking>': '</thinking>' };
    const segments = [];
    let content = '', cursor = 0;
    while (cursor < raw.length) {
      let oi = -1, ot = '';
      for (const tag of OPENERS) { const i = raw.indexOf(tag, cursor); if (i !== -1 && (oi === -1 || i < oi)) { oi = i; ot = tag; } }
      if (oi === -1) { content += raw.slice(cursor); break; }
      content += raw.slice(cursor, oi);
      const afterOpen = oi + ot.length;
      const closeIdx = raw.indexOf(CLOSERS[ot], afterOpen);
      if (closeIdx === -1) { const tr = raw.slice(afterOpen).trim(); if (tr) segments.push({ text: tr, live: true }); break; }
      const inner = raw.slice(afterOpen, closeIdx).trim();
      if (inner) segments.push({ text: inner, live: false });
      cursor = closeIdx + CLOSERS[ot].length;
    }
    return { content: content.trim(), segments };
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
    const open = status === 'running' || status === 'error';
    let body = '';
    if (argsText) body += '<div class="agent-chat-toolcard-label">Input</div><pre class="agent-chat-toolcard-block">' + esc(argsText) + '</pre>';
    if (resultText) body += '<div class="agent-chat-toolcard-label">Output</div><pre class="agent-chat-toolcard-block">' + esc(resultText) + '</pre>';
    if (media) body += '<div class="agent-chat-toolcard-label">Media</div>' + mediaHtml('data:' + media.mime + ';base64,' + media.b64, mediaKind(media.mime), c.name || 'tool');
    return '<details class="agent-chat-toolcard agent-chat-toolcard--' + status + '"' + (open ? ' open' : '') + '>' +
      '<summary><span class="agent-chat-toolcard-badge" aria-hidden="true">' + badge + '</span><span class="agent-chat-toolcard-name">' + esc(c.name || '(tool)') + '</span>' +
      (c.kind ? '<span class="agent-chat-toolcard-kind" title="ACP tool kind">' + (KIND_ICON[c.kind] ? icon(KIND_ICON[c.kind]) : '') + esc(c.kind) + '</span>' : '') +
      (where ? '<span class="agent-chat-toolcard-where" title="' + esc(where) + '">' + esc(where) + '</span>' : '') +
      (summary ? '<span class="agent-chat-toolcard-summary">' + esc(summary) + '</span>' : '') +
      '<span class="agent-chat-toolcard-status">' + esc(status) + '</span></summary>' +
      '<div class="agent-chat-toolcard-body">' + body + '</div></details>';
  }
  function renderThinkAndBody(text, m, lastOpen) {
    const parsed = parseThinking(text);
    let html = '';
    parsed.segments.forEach((seg, i) => {
      const open = seg.live || (lastOpen && i === parsed.segments.length - 1);
      html += '<details class="agent-chat-think"' + (open ? ' open' : '') + '><summary>' + (seg.live ? 'Thinking…' : 'Thinking') + '</summary><div class="agent-chat-think-content">' + esc(seg.text) + '</div></details>';
    });
    if (parsed.content) html += '<div class="agent-chat-msg agent-chat-msg-assistant' + (m.error ? ' agent-chat-msg-error' : '') + '">' + md(parsed.content) + '</div>';
    return html;
  }

  function renderInterleavedAssistant(m, calls) {
    const raw = m.content || '';
    const stamped = calls
      .map((c, i) => ({ call: c, at: typeof c.at === 'number' ? Math.max(0, Math.min(c.at, raw.length)) : raw.length, i }))
      .sort((a, b) => a.at - b.at || a.i - b.i);
    const groups = [];
    let cursor = 0;
    for (const s of stamped) {
      if (groups.length === 0 || s.at > cursor) { groups.push({ text: raw.slice(cursor, s.at), calls: [s.call] }); cursor = s.at; }
      else groups[groups.length - 1].calls.push(s.call);
    }
    groups.push({ text: raw.slice(cursor), calls: [] });
    const last = groups.length - 1;
    let html = '';
    groups.forEach((g, gi) => {
      html += renderThinkAndBody(g.text, m, m._streaming && gi === last);
      if (g.calls.length) html += '<div class="agent-chat-toolcalls">' + g.calls.map(renderToolCard).join('') + '</div>';
    });
    return html;
  }

  function renderMessage(m) {
    let inner = '';
    if (m.role === 'user') {
      const atts = Array.isArray(m.attachments) ? m.attachments : [];
      if (atts.length) {
        inner = '<div class="agent-chat-msg-userwrap">' +
          (m.content ? '<div class="agent-chat-msg agent-chat-msg-user">' + esc(m.content) + '</div>' : '') +
          '<div class="agent-chat-msg-attachments">' + atts.map((a) => mediaHtml('data:' + (a.mime || 'application/octet-stream') + ';base64,' + a.b64, mediaKind(a.mime), a.name)).join('') + '</div></div>';
      } else {
        inner = '<div class="agent-chat-msg agent-chat-msg-user">' + esc(m.content || '') + '</div>';
      }
    } else {
      const calls = Array.isArray(m.tool_calls) ? m.tool_calls : [];
      const trails = m.trails && typeof m.trails === 'object' ? m.trails : {};
      const stampedTrail = [];
      for (const field of Object.keys(trails)) {
        for (const e of (trails[field].entries || [])) {
          if (typeof e.at !== 'number') continue;
          stampedTrail.push({
            name: e.name || field, arguments: e.args, result: e.result,
            status: e.status || (e.ok === false ? 'error' : 'done'), at: e.at, _trail: field,
          });
        }
      }
      const woven = calls.concat(stampedTrail);
      let html = '';
      if (woven.some((c) => typeof c.at === 'number')) {
        html += renderInterleavedAssistant(m, woven);
      } else {
        const parsed = parseThinking(m.content || '');
        parsed.segments.forEach((seg, i) => {
          const open = seg.live || (m._streaming && i === parsed.segments.length - 1);
          html += '<details class="agent-chat-think"' + (open ? ' open' : '') + '><summary>' + (seg.live ? 'Thinking…' : 'Thinking') + '</summary><div class="agent-chat-think-content">' + esc(seg.text) + '</div></details>';
        });
        if (calls.length) html += '<div class="agent-chat-toolcalls">' + calls.map(renderToolCard).join('') + '</div>';
        if (parsed.content) html += '<div class="agent-chat-msg agent-chat-msg-assistant' + (m.error ? ' agent-chat-msg-error' : '') + '">' + md(parsed.content) + '</div>';
      }
      for (const field of Object.keys(trails)) {
        const entries = (trails[field].entries || [])
          .filter((e) => typeof e.at !== 'number')
          .map((e) => renderToolCard({ name: e.name || field, arguments: e.args, result: e.result, status: e.status || (e.ok === false ? 'error' : 'done') }));
        if (entries.length) html += '<div class="agent-chat-toolcalls">' + entries.join('') + '</div>';
      }
      if (!html && m._streaming) html += '<div class="agent-chat-msg agent-chat-msg-assistant agent-chat-msg-empty">…</div>';
      inner = html;
    }
    return '<div class="agent-chat-turn agent-chat-turn-' + m.role + '" data-id="' + esc(m.id) + '">' + inner + '</div>';
  }

  function agentStatusKind(phase) {
    const p = (phase || '').toLowerCase();
    if (/run|ready|deployed|active/.test(p)) return 'ready';
    if (/creat|pend|init/.test(p)) return 'pending';
    if (/fail|error|crash|backoff/.test(p)) return 'unreachable';
    return 'probing';
  }
  function activeAgentKey() {
    if (activeTab !== 'chat') {
      const t = (state.terminals || []).find((x) => x.id === activeTab);
      if (t) {
        const ag = (state.agents || []).find((a) => a.name === t.name && a.namespace === t.namespace);
        if (ag) return ag.key;
      }
    }
    return state.selectedKey;
  }
  function agentListHtml() {
    const a = state.agents || [];
    const activeKey = activeAgentKey();
    const head = '<div class="agent-chat-aglist-head" data-act="toggleAgents">' +
      '<span class="chev">' + codicon(agentsCollapsed ? 'chevron-right' : 'chevron-down') + '</span>' +
      '<span class="label">Agents (' + a.length + ')</span>' +
      '<button class="agent-chat-iconbtn" data-act="refreshAgents" title="Refresh agents">' + icon('arrow-path') + '</button></div>';
    if (agentsCollapsed) return head;
    const notice = state.inWorkspace ? '' :
      '<div class="agent-chat-aglist-notice">' + icon('arrow-right-on-rectangle') +
      '<span>These agents run in a remote workspace, not this local session. Connect to an agent’s workspace to work alongside it.</span></div>';
    if (!a.length) return head + notice + '<div class="agent-chat-aglist-empty">No agent deployments.</div>';
    const rows = a.map((x) => {
      const canConnect = !state.inWorkspace && x.sessionId && x.workspaceName;
      const connectBtns = canConnect
        ? '<button class="agent-chat-iconbtn agent-chat-agrow-connect" data-act="connectWorkspace" data-key="' + esc(x.key) + '" title="Connect to ' + esc(x.workspaceName) + ' (this window)">' + codicon('remote') + '</button>' +
          '<button class="agent-chat-iconbtn agent-chat-agrow-connect" data-act="connectWorkspace" data-newwindow="1" data-key="' + esc(x.key) + '" title="Connect to ' + esc(x.workspaceName) + ' (new window)">' + codicon('link-external') + '</button>'
        : '';
      return '<div class="agent-chat-agrow' + (x.key === activeKey ? ' active' : '') + '" data-act="chooseAgent" data-key="' + esc(x.key) + '" title="' + esc(x.namespace + ' · ' + (x.phase || '')) + '">' +
        '<span class="agent-chat-status agent-chat-status--' + agentStatusKind(x.phase) + '"></span>' +
        '<span class="agent-chat-agrow-name">' + esc(x.name) + '</span>' +
        (x.chat ? '<span class="agent-chat-agrow-kind" title="chat">' + codicon('comment-discussion') + '</span>' : '') +
        (x.chat ? bypassBtn('agent', x.key, 'every chat with ' + x.name) : '') +
        (!x.chat && x.terminal ? '<button class="agent-chat-iconbtn agent-chat-agrow-term" data-act="openTerminal" data-key="' + esc(x.key) + '" title="Open a shell on ' + esc(x.name) + '">' + icon('command-line') + '</button>' : '') +
        connectBtns + '</div>';
    }).join('');
    return head + notice + '<div class="agent-chat-aglist-body">' + rows + '</div>';
  }
  function bypassOn(scope, id) {
    return !!(state.bypass || {})['' + scope + ':' + id];
  }
  function bypassBtn(scope, id, label, withText) {
    if (!state.localAccess || !id) return '';
    const on = bypassOn(scope, id);
    const title = on
      ? 'Asking is OFF for ' + label + '. The agent reads, writes and runs commands here without a prompt. Click to start asking again.'
      : 'Asking is ON for ' + label + '. Every read, write and command needs your approval. Click to stop asking.';
    return '<button type="button" role="switch" class="agent-chat-switchwrap' + (on ? ' on' : '') +
      '" data-act="toggleBypass" data-scope="' + esc(scope) + '" data-bid="' + esc(id) +
      '" data-on="' + (on ? '1' : '0') + '" title="' + esc(title) + '" aria-checked="' + (on ? 'true' : 'false') +
      '" aria-label="Bypass permission prompts for ' + esc(label) + '">' +
      (withText ? '<span class="agent-chat-switch-label">' + (on ? 'No prompts' : 'Ask') + '</span>' : '') +
      '<span class="agent-chat-switch"><span class="agent-chat-switch-knob"></span></span></button>';
  }

  const PROTOCOL_CHIPS = {
    acp: { text: 'ACP', title: 'Agent Client Protocol — the agent owns the conversation and streams structured tool calls. Its pod-side tools run unprompted; only what it asks to do on this machine is gated here.' },
  };
  function protocolChipHtml() {
    const chip = PROTOCOL_CHIPS[state.protocol];
    if (!chip) return '';
    return '<span class="agent-chat-proto agent-chat-proto--' + esc(state.protocol) + '" title="' + esc(chip.title) + '">' + esc(chip.text) + '</span>';
  }
  function headerHtml() {
    if (!state.selected) return '';
    const sub = state.sub ? ' <span class="sub">· ' + esc(state.sub) + '</span>' : '';
    const sk = state.status && state.status.kind ? state.status.kind : 'probing';
    return '<span class="agent-chat-status agent-chat-status--' + sk + '" title="' + esc((state.status && state.status.detail) || sk) + '"></span>' +
      '<span class="label">' + esc(state.selected) + sub + '</span>' +
      protocolChipHtml() +
      bypassBtn('session', state.sessionId, 'this chat', true) +
      '<button class="agent-chat-iconbtn" data-act="history" title="History"' + (showHistory ? ' aria-pressed="true"' : '') + '>' + icon('clock') + '</button>' +
      '<button class="agent-chat-iconbtn" data-act="new" title="New chat">' + icon('plus') + '</button>';
  }
  function tabsHtml() {
    let html = '<button class="agent-chat-tab' + (activeTab === 'chat' ? ' active' : '') + '" data-tab="chat">' + codicon('comment-discussion') + ' Chat</button>';
    for (const t of state.terminals) {
      html += '<button class="agent-chat-tab' + (activeTab === t.id ? ' active' : '') + '" data-tab="' + esc(t.id) + '">' + icon('command-line') + ' ' + esc(t.label) +
        '<span class="agent-chat-tab-close" data-tabclose="' + esc(t.id) + '">✕</span></button>';
    }
    return html;
  }
  function sessionRowHtml(s) {
    return '<div class="agent-chat-session' + (s.id === state.sessionId ? ' agent-chat-session--active' : '') + '" data-sid="' + esc(s.id) + '">' +
      '<div class="agent-chat-session-main" data-act="switchSession" data-sid="' + esc(s.id) + '">' +
      '<div class="agent-chat-session-title">' + esc(s.title || 'New chat') +
      (s.stale ? '<span class="agent-chat-session-badge" title="This conversation moved on somewhere else — opening it reloads from the agent">updated elsewhere</span>' : '') +
      '</div>' +
      '<div class="agent-chat-session-meta">' + fmtTime(s.updatedAt || s.createdAt) + ' · ' + (s.messageCount || 0) + ' msgs</div></div>' +
      '<div class="agent-chat-session-actions">' +
      bypassBtn('session', s.id, 'this chat') +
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
  function chatSurfaceHtml() {
    if (showHistory) return historyHtml();
    if (!state.selected) {
      const hint = (state.agents || []).length
        ? 'Pick an agent above — chat opens for ACP agents, a terminal for the rest.'
        : 'No agent deployments found.';
      return '<div class="agent-chat-list"><div class="agent-chat-empty">' + codicon('comment-discussion') + '<div>' + esc(hint) + '</div></div></div>';
    }
    if (!state.messages.length) {
      return '<div class="agent-chat-list"><div class="agent-chat-empty">' + codicon('comment-discussion') + '<div>Ask ' + esc(state.selected) + ' anything.</div></div></div>';
    }
    return '<div class="agent-chat-list">' + state.messages.map(renderMessage).join('') + '</div>';
  }

  const elAgentList = document.createElement('div'); elAgentList.className = 'agent-chat-aglist';
  const elHeader = document.createElement('div'); elHeader.className = 'agent-chat-header';
  const elTabs = document.createElement('div'); elTabs.className = 'agent-chat-tabbar';
  const elSurface = document.createElement('div'); elSurface.className = 'agent-chat-surface';
  const elChat = document.createElement('div'); elChat.className = 'agent-chat-chatsurface';
  elSurface.appendChild(elChat);
  const elComposer = document.createElement('form'); elComposer.className = 'agent-chat-composer';
  root.appendChild(elAgentList); root.appendChild(elTabs); root.appendChild(elHeader); root.appendChild(elSurface); root.appendChild(elComposer);
  buildComposer(elComposer);

  function renderAgentList() {
    elAgentList.classList.toggle('agent-chat-aglist--collapsed', agentsCollapsed);
    elAgentList.innerHTML = agentListHtml();
  }

  let listPinned = true;
  function render() {
    renderAgentList();
    elHeader.innerHTML = headerHtml();
    elTabs.innerHTML = tabsHtml();
    elTabs.style.display = (state.selected || state.terminals.length) ? '' : 'none';
    syncTermHosts();
    if (activeTab === 'chat') {
      elChat.innerHTML = chatSurfaceHtml();
      highlightIn(elChat);
      bindSessionSearch();
    }
    applyTabVisibility();
    updateComposer();
    scrollBottom();
    if (focusComposerNext) { focusComposerNext = false; focusComposer(); }
  }
  function focusComposer() {
    if (activeTab !== 'chat' || showHistory || !state.selected) return;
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
  function applyTabVisibility() {
    elHeader.style.display = (state.selected && activeTab === 'chat') ? '' : 'none';
    elChat.style.display = activeTab === 'chat' ? '' : 'none';
    for (const id of Object.keys(terms)) terms[id].host.style.display = activeTab === id ? '' : 'none';
    if (activeTab !== 'chat' && terms[activeTab]) ensureXterm(activeTab);
  }
  function scrollBottom() {
    const list = elChat.querySelector('.agent-chat-list');
    if (list && listPinned) list.scrollTop = list.scrollHeight;
  }
  function patchMessage(m) {
    if (activeTab !== 'chat') return;
    const sel = window.CSS && CSS.escape ? CSS.escape(m.id) : m.id;
    const node = elChat.querySelector('.agent-chat-turn[data-id="' + sel + '"]');
    if (!node) { render(); return; }
    const tmp = document.createElement('div'); tmp.innerHTML = renderMessage(m);
    const fresh = tmp.firstElementChild;
    node.replaceWith(fresh);
    highlightIn(fresh);
    scrollBottom();
  }

  function cssVar(n) { return getComputedStyle(document.body).getPropertyValue(n).trim(); }
  function xtermTheme() {
    return {
      background: cssVar('--vscode-terminal-background') || cssVar('--vscode-panel-background') || '#1e1e1e',
      foreground: cssVar('--vscode-terminal-foreground') || cssVar('--vscode-foreground') || '#cccccc',
      cursor: cssVar('--vscode-terminalCursor-foreground') || cssVar('--vscode-foreground') || '#cccccc',
    };
  }
  function syncTermHosts() {
    for (const t of state.terminals) {
      if (!terms[t.id]) {
        const host = document.createElement('div'); host.className = 'agent-chat-term'; host.dataset.id = t.id;
        elSurface.appendChild(host);
        terms[t.id] = { host, term: null, fit: null, buf: [] };
      }
      if (!seenTerms.has(t.id)) { seenTerms.add(t.id); activeTab = t.id; }  // auto-focus a newly opened terminal
    }
    const live = new Set(state.terminals.map((t) => t.id));
    for (const id of Object.keys(terms)) {
      if (!live.has(id)) {
        try { terms[id].term && terms[id].term.dispose(); } catch { /* */ }
        terms[id].host.remove();
        delete terms[id];
        seenTerms.delete(id);
        if (activeTab === id) activeTab = 'chat';
      }
    }
  }
  function ensureXterm(id) {
    const slot = terms[id];
    if (!slot || slot.term || !window.Terminal) return;
    const term = new window.Terminal({ fontSize: 13, fontFamily: cssVar('--vscode-editor-font-family') || 'monospace', cursorBlink: true, scrollback: state.terminalScrollback || 1000, theme: xtermTheme() });
    const FitAddon = (window.FitAddon && window.FitAddon.FitAddon) || window.FitAddon;
    let fit = null;
    if (FitAddon) { fit = new FitAddon(); term.loadAddon(fit); }
    term.open(slot.host);
    slot.term = term; slot.fit = fit;
    try { fit && fit.fit(); } catch { /* zero size during transition */ }
    term.onData((d) => vscode.postMessage({ type: 'termInput', id, data: d }));
    term.onResize(({ cols, rows }) => vscode.postMessage({ type: 'termResize', id, cols, rows }));
    for (const b of slot.buf) term.write(b);
    slot.buf = [];
    vscode.postMessage({ type: 'termResize', id, cols: term.cols, rows: term.rows });
    term.focus();
  }
  function fitTerm(id) {
    const slot = terms[id];
    if (!slot) return;
    if (!slot.term) { ensureXterm(id); return; }
    try { slot.fit && slot.fit.fit(); } catch { /* zero size during transition */ }
  }
  function writeTerm(id, bytes) {
    const slot = terms[id];
    if (slot && slot.term) slot.term.write(bytes);
    else { (terms[id] = terms[id] || { buf: [] }); terms[id].buf.push(bytes); }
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
  }
  function streamingElsewhere() {
    return !!state.streaming && !!state.streamingSessionId && state.streamingSessionId !== state.sessionId;
  }
  function updateComposer() {
    elComposer.style.display = state.selected && activeTab === 'chat' && !showHistory ? '' : 'none';
    const send = elComposer.querySelector('#send');
    if (send) {
      const elsewhere = streamingElsewhere();
      send.innerHTML = state.stopping ? icon('stop') + ' Stopping…'
        : elsewhere ? icon('clock') + ' Busy'
        : state.streaming ? icon('stop') + ' Stop'
        : icon('paper-airplane') + ' Send';
      send.classList.toggle('stop', !!state.streaming && !elsewhere);
      send.disabled = !!state.stopping || elsewhere;
    }
    renderChips();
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
  function buildComposer(c) {
    c.innerHTML =
      '<div class="agent-chat-cmds" id="cmds" hidden></div>' +
      '<div class="agent-chat-quiet" id="quiet" hidden></div>' +
      '<div class="agent-chat-chips" id="chips"></div>' +
      '<div class="agent-chat-composer-row">' +
      '<button type="button" class="agent-chat-iconbtn" id="attach" title="Attach image">' + icon('arrow-up-tray') + '</button>' +
      '<textarea class="agent-chat-input" id="input" rows="1" placeholder="Message the agent…"></textarea>' +
      '<button type="submit" class="agent-chat-send" id="send">' + icon('paper-airplane') + ' Send</button>' +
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
    const tc = e.target.closest('[data-tabclose]');
    if (tc) { e.stopPropagation(); vscode.postMessage({ type: 'termClose', id: tc.dataset.tabclose }); return; }
    const tab = e.target.closest('[data-tab]');
    if (tab) {
      activeTab = tab.dataset.tab;
      elTabs.innerHTML = tabsHtml();
      renderAgentList(); // active-tab change moves the highlighted agent row
      if (activeTab === 'chat') { elChat.innerHTML = chatSurfaceHtml(); highlightIn(elChat); }
      applyTabVisibility();
      if (activeTab !== 'chat') { fitTerm(activeTab); terms[activeTab] && terms[activeTab].term && terms[activeTab].term.focus(); }
      updateComposer();
      scrollBottom();
      return;
    }
    const z = e.target.closest('[data-zoom]');
    if (z) { zoom = { src: z.dataset.zoom, kind: z.dataset.zoomkind }; renderZoom(); return; }
    const el = e.target.closest('[data-act]'); if (!el) return;
    const act = el.dataset.act, sid = el.dataset.sid;
    if (act === 'connectWorkspace') { e.stopPropagation(); vscode.postMessage({ type: 'connectWorkspace', id: el.dataset.key, newWindow: el.dataset.newwindow === '1' }); }
    else if (act === 'chooseAgent') {
      const ag = (state.agents || []).find((a) => a.key === el.dataset.key);
      if (ag && ag.chat) { activeTab = 'chat'; }
      vscode.postMessage({ type: 'chooseAgent', id: el.dataset.key });
    }
    else if (act === 'toggleAgents') { agentsCollapsed = !agentsCollapsed; renderAgentList(); }
    else if (act === 'refreshAgents') { e.stopPropagation(); vscode.postMessage({ type: 'refreshAgents' }); }
    else if (act === 'openTerminal') { e.stopPropagation(); vscode.postMessage({ type: 'openTerminal', id: el.dataset.key }); }
    else if (act === 'switch') vscode.postMessage({ type: 'switchAgent' });
    else if (act === 'new') { showHistory = false; focusComposerNext = true; vscode.postMessage({ type: 'newChat' }); }
    else if (act === 'history') { showHistory = true; render(); vscode.postMessage({ type: 'syncSessions' }); }
    else if (act === 'allProjects') { allProjects = !allProjects; render(); }
    else if (act === 'closeHistory') { showHistory = false; focusComposerNext = true; render(); }
    else if (act === 'switchSession') { showHistory = false; focusComposerNext = true; vscode.postMessage({ type: 'switchSession', id: sid }); }
    else if (act === 'delete') { e.stopPropagation(); vscode.postMessage({ type: 'deleteSession', id: sid }); }
    else if (act === 'rename') { e.stopPropagation(); beginRename(sid); }
    else if (act === 'toggleBypass') {
      e.stopPropagation();
      vscode.postMessage({ type: 'toggleBypass', scope: el.dataset.scope, id: el.dataset.bid, on: el.dataset.on !== '1' });
    }
  });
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
  window.addEventListener('resize', () => { if (activeTab !== 'chat') fitTerm(activeTab); });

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
    else if (msg.type === 'term') { if (activeTab === msg.id) ensureXterm(msg.id); writeTerm(msg.id, b64ToBytes(msg.data)); }
    else if (msg.type === 'termExit') { writeTerm(msg.id, new TextEncoder().encode('\r\n\x1b[2m[session ended (' + msg.code + ')]\x1b[0m\r\n')); }
    else if (msg.type === 'focusTerm') {
      if (terms[msg.id]) {
        activeTab = msg.id;
        elTabs.innerHTML = tabsHtml();
        renderAgentList(); // highlight the agent whose terminal we focused
        applyTabVisibility();
        fitTerm(activeTab);
        terms[activeTab].term && terms[activeTab].term.focus();
        updateComposer();
      }
    }
  });

  render();
  vscode.postMessage({ type: 'ready' });
})();
