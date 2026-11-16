/** One template literal with an inline script: escapes inside it must be doubled (see settingsHtml). */
export function groupHtml(cs: string, marked: string, nonce = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('')): string {
  return /*html*/ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}' ${cs};">
<style nonce="${nonce}">
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); margin: 0; display: flex; flex-direction: column; height: 100vh; }
  header { padding: 8px 12px; border-bottom: 1px solid var(--vscode-widget-border, rgba(128,128,128,.3)); display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center; }
  header h1 { font-size: 1.05em; margin: 0; }
  header .spacer { flex: 1; }
  header .crumb { opacity: .7; font-weight: 400; }
  .iconbtn { position: relative; display: inline-flex; align-items: center; justify-content: center; padding: 3px; border: 1px solid transparent; border-radius: 4px; cursor: pointer; background: transparent; color: var(--vscode-foreground); }
  .iconbtn:hover { background: var(--vscode-toolbar-hoverBackground, var(--vscode-list-hoverBackground)); }
  .iconbtn[aria-pressed="true"] { background: var(--vscode-list-activeSelectionBackground); color: var(--vscode-list-activeSelectionForeground); }
  .iconbtn svg { width: 16px; height: 16px; }
  .iconbtn.off { opacity: .45; }
  .iconbtn.allow { color: var(--vscode-testing-iconFailed, #f85149); }
  .count { position: absolute; top: -3px; right: -4px; min-width: 13px; height: 13px; padding: 0 3px; border-radius: 7px; box-sizing: border-box; font-size: 9px; line-height: 13px; text-align: center; font-weight: 600; color: var(--vscode-badge-foreground); background: var(--vscode-badge-background); }
  .tools-r { display: inline-flex; gap: 2px; align-items: center; }
  .wrap { position: relative; display: inline-flex; }
  .menu { position: absolute; top: calc(100% + 4px); right: 0; z-index: 20; min-width: 14rem; padding: 4px; display: flex; flex-direction: column; gap: 2px; border-radius: 6px;
    background: var(--vscode-menu-background, var(--vscode-editorWidget-background)); color: var(--vscode-menu-foreground, var(--vscode-foreground));
    border: 1px solid var(--vscode-menu-border, var(--vscode-widget-border, rgba(128,128,128,.35))); box-shadow: 0 4px 14px var(--vscode-widget-shadow, rgba(0,0,0,.35)); }
  .menu button { display: flex; align-items: flex-start; gap: 8px; width: 100%; padding: 5px 8px; text-align: left; background: transparent; color: inherit; border: none; border-radius: 4px; font: inherit; cursor: pointer; }
  .menu button:hover { background: var(--vscode-menu-selectionBackground, var(--vscode-list-hoverBackground)); }
  .menu button[aria-checked="true"] { background: var(--vscode-list-activeSelectionBackground); color: var(--vscode-list-activeSelectionForeground); }
  .menu span { display: flex; flex-direction: column; }
  .menu svg { width: 16px; height: 16px; flex: none; margin-top: 1px; }
  .menu small { opacity: .75; font-size: 11px; }
  .clients { margin: 6px 12px 0; padding: 6px 8px; font-size: 11px; border: 1px solid var(--vscode-panel-border, rgba(128,128,128,.35)); border-radius: 6px; }
  .clients .sub { opacity: .7; margin-bottom: 3px; }
  .clients ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
  .clients span { color: var(--vscode-descriptionForeground); }
  .clients em { font-style: normal; color: var(--vscode-textLink-foreground); }
  .clients:empty { display: none; }
  .tip { position: fixed; z-index: 1000; max-width: 22rem; padding: 3px 7px; border-radius: 4px; font-size: 11px; line-height: 1.4; white-space: pre-wrap; pointer-events: none;
    background: var(--vscode-editorHoverWidget-background, var(--vscode-editorWidget-background)); color: var(--vscode-editorHoverWidget-foreground, var(--vscode-foreground));
    border: 1px solid var(--vscode-editorHoverWidget-border, var(--vscode-widget-border, rgba(128,128,128,.35))); box-shadow: 0 2px 8px var(--vscode-widget-shadow, rgba(0,0,0,.3)); }
  .tip[hidden] { display: none; }
  .member { display: inline-flex; align-items: center; gap: 4px; padding: 1px 8px; border-radius: 10px; font-size: .85em; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
  .member .who { opacity: .7; }
  main { flex: 1; overflow-y: auto; padding: .6rem; display: flex; flex-direction: column; gap: .75rem; }
  .row { display: flex; flex-direction: column; gap: .3rem; line-height: 1.55; word-break: break-word; }
  .row .meta { font-size: 11px; opacity: .7; }
  .row.human { align-items: flex-end; }
  .row.human .text { max-width: 88%; padding: .4rem .6rem; border-radius: 10px 10px 2px 10px; white-space: pre-wrap; background: var(--vscode-list-activeSelectionBackground, var(--vscode-button-background)); color: var(--vscode-list-activeSelectionForeground, var(--vscode-button-foreground)); }
  .row.human .text p { margin: 0; }
  .row.system { font-size: 11px; opacity: .65; }
  .row.system .text { font-style: italic; }
  .row .text > *:first-child { margin-top: 0; } .row .text > *:last-child { margin-bottom: 0; }
  .row .text p { margin: .4rem 0; }
  .row .text a { color: var(--vscode-textLink-foreground); }
  .row .text :not(pre) > code { background: var(--vscode-textCodeBlock-background, rgba(127,127,127,.12)); padding: .05rem .3rem; border-radius: 4px; font-family: var(--vscode-editor-font-family, monospace); font-size: .92em; }
  details.think { font-size: .85em; opacity: .85; }
  details.think > summary { cursor: pointer; user-select: none; }
  details.think pre { white-space: pre-wrap; font-family: inherit; margin: .3rem 0 0; opacity: .9; }
  .tools { font-size: 12px; opacity: .7; }
  details.side { border: 1px dashed var(--vscode-widget-border, rgba(128,128,128,.4)); border-radius: 8px; padding: 4px 10px; font-size: .95em; }
  details.side > summary { cursor: pointer; user-select: none; display: flex; gap: 8px; align-items: center; font-size: 12px; font-weight: 600; opacity: .85; }
  details.side > summary .count { margin-left: auto; font-weight: 400; opacity: .8; }
  details.side[open] > summary { margin-bottom: 6px; }
  .side-body { display: flex; flex-direction: column; gap: .6rem; padding-bottom: 4px; }
  .perm { border-left: 2px solid var(--vscode-inputValidation-warningBorder, orange); padding-left: 8px; align-self: stretch; max-width: 100%; }
  .perm label { display: flex; flex-direction: column; gap: 2px; font-size: .85em; margin: 4px 0; }
  .perm input, .perm select { background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, transparent); border-radius: 2px; padding: 3px 6px; }
  .acts { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
  .acts button, .files button, header button { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: none; border-radius: 2px; padding: 3px 10px; cursor: pointer; font: inherit; }
  .acts button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  form { padding: 8px 12px 10px; }
  .entry { position: relative; display: flex; flex-direction: column; gap: 6px; padding: 8px 9px 7px; border-radius: 14px;
    background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,.35))); }
  .entry:focus-within { border-color: var(--vscode-focusBorder); }
  form.drop .entry { outline: 2px dashed var(--vscode-focusBorder); outline-offset: 2px; }
  .bar { display: flex; align-items: center; gap: 6px; }
  .bar .grow { flex: 1; }
  .chipbtn { display: inline-flex; align-items: center; justify-content: center; min-width: 30px; height: 26px; padding: 0 7px; border: 0; border-radius: 6px; cursor: pointer;
    color: var(--vscode-foreground); background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,.18)); }
  .chipbtn:hover { background: var(--vscode-toolbar-activeBackground, rgba(128,128,128,.3)); }
  .at-menu { position: absolute; left: 8px; bottom: calc(100% + 4px); z-index: 10; min-width: 14rem; max-height: 14rem; overflow-y: auto; padding: 4px; border-radius: 6px;
    background: var(--vscode-editorSuggestWidget-background, var(--vscode-menu-background)); color: var(--vscode-editorSuggestWidget-foreground, var(--vscode-foreground));
    border: 1px solid var(--vscode-editorSuggestWidget-border, var(--vscode-widget-border, rgba(128,128,128,.35))); box-shadow: 0 4px 14px var(--vscode-widget-shadow, rgba(0,0,0,.35)); }
  .at-item { display: flex; gap: 8px; align-items: baseline; width: 100%; padding: 4px 8px; border: 0; border-radius: 4px; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
  .at-item.active, .at-item:hover { background: var(--vscode-editorSuggestWidget-selectedBackground, var(--vscode-list-activeSelectionBackground)); color: var(--vscode-editorSuggestWidget-selectedForeground, var(--vscode-list-activeSelectionForeground)); }
  .at-item .who { opacity: .7; font-size: .85em; }
  #pending:empty { display: none; }
  #pending, .files-on { display: flex; flex-wrap: wrap; gap: 6px; }
  .file-chip { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; padding: 2px 8px; border-radius: 10px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
  .file-chip button { background: none; border: none; color: inherit; cursor: pointer; padding: 0 2px; }
  .row.human .files-on { justify-content: flex-end; }
  textarea { resize: none; min-height: 2.6rem; max-height: 12rem; background: transparent; color: var(--vscode-input-foreground); border: 0; outline: none; padding: 2px 3px; font-family: inherit; font-size: inherit; line-height: 1.45; }
  button.send { display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border: none; border-radius: 50%; cursor: pointer;
    background: var(--vscode-foreground); color: var(--vscode-editor-background, #1e1e1e); }
  button.send:hover:not(:disabled) { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  button.send:disabled { opacity: .35; cursor: default; }
  .error { color: var(--vscode-errorForeground); padding: 8px 12px; }
  .empty { color: var(--vscode-descriptionForeground); padding: 12px; text-align: center; }
  .folder { border: 1px solid var(--vscode-widget-border, rgba(128,128,128,.3)); border-radius: 6px; padding: 8px 10px; }
  .folder h2 { font-size: .95em; margin: 0 0 6px; }
  .artifact { display: flex; gap: 8px; align-items: center; padding: 4px 0; }
  .artifact .name { flex: 1; }
  .artifact .info { font-size: .78em; color: var(--vscode-descriptionForeground); }
</style>
</head>
<body>
<header id="head"></header>
<div class="clients" id="clients"></div>
<main id="log"><div class="empty">Loading…</div></main>
<form id="composer"><div class="entry"><div id="atmenu" class="at-menu" role="listbox" hidden></div><div id="pending"></div><textarea id="input" rows="2" placeholder="Message the room… (@ to address an agent)"></textarea><div class="bar"><button type="button" class="chipbtn" id="attach" title="Attach files" aria-label="Attach files"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M2.25 12.75V12A2.25 2.25 0 0 1 4.5 9.75h15A2.25 2.25 0 0 1 21.75 12v.75m-8.69-6.44-2.12-2.12a1.5 1.5 0 0 0-1.061-.44H4.5A2.25 2.25 0 0 0 2.25 6v12a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18V9a2.25 2.25 0 0 0-2.25-2.25h-5.379a1.5 1.5 0 0 1-1.06-.44Z"/></svg></button><input type="file" id="file" multiple hidden><span class="grow"></span><button class="send" id="send" type="submit" title="Post (Enter)" aria-label="Post" disabled><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M4.5 10.5 12 3m0 0 7.5 7.5M12 3v18"/></svg></button></div></div></form>
<script nonce="${nonce}" src="${marked}"></script>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  let room = null;
  let tab = 'messages';
  let showClients = false, showAsk = false, showThreads = false;
  const PATHS = {
    plus: '<path stroke-linecap="round" stroke-linejoin="round" d="M12 4.5v15m7.5-7.5h-15"/>',
    clock: '<path stroke-linecap="round" stroke-linejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z"/>',
    stop: '<path stroke-linecap="round" stroke-linejoin="round" d="M5.25 7.5A2.25 2.25 0 0 1 7.5 5.25h9a2.25 2.25 0 0 1 2.25 2.25v9a2.25 2.25 0 0 1-2.25 2.25h-9a2.25 2.25 0 0 1-2.25-2.25v-9Z"/>',
    files: '<path stroke-linecap="round" stroke-linejoin="round" d="M2.25 12.75V12A2.25 2.25 0 0 1 4.5 9.75h15A2.25 2.25 0 0 1 21.75 12v.75m-8.69-6.44-2.12-2.12a1.5 1.5 0 0 0-1.061-.44H4.5A2.25 2.25 0 0 0 2.25 6v12a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18V9a2.25 2.25 0 0 0-2.25-2.25h-5.379a1.5 1.5 0 0 1-1.06-.44Z"/>',
    link: '<path stroke-linecap="round" stroke-linejoin="round" d="M13.19 8.688a4.5 4.5 0 0 1 1.242 7.244l-4.5 4.5a4.5 4.5 0 0 1-6.364-6.364l1.757-1.757m13.35-.622 1.757-1.757a4.5 4.5 0 0 0-6.364-6.364l-4.5 4.5a4.5 4.5 0 0 0 1.242 7.244"/>',
    'shield-check': '<path stroke-linecap="round" stroke-linejoin="round" d="M9 12.75 11.25 15 15 9.75m-3-7.036A11.959 11.959 0 0 1 3.598 6 11.99 11.99 0 0 0 3 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285Z"/>',
    bolt: '<path stroke-linecap="round" stroke-linejoin="round" d="m3.75 13.5 10.5-11.25L12 10.5h8.25L9.75 21.75 12 13.5H3.75Z"/>',
    'computer-desktop': '<path stroke-linecap="round" stroke-linejoin="round" d="M9 17.25v1.007a3 3 0 0 1-.879 2.122L7.5 21h9l-.621-.621A3 3 0 0 1 15 18.257V17.25m6-12V15a2.25 2.25 0 0 1-2.25 2.25H5.25A2.25 2.25 0 0 1 3 15V5.25m18 0A2.25 2.25 0 0 0 18.75 3H5.25A2.25 2.25 0 0 0 3 5.25m18 0V12a2.25 2.25 0 0 1-2.25 2.25H5.25A2.25 2.25 0 0 1 3 12V5.25"/>',
  };
  function icon(n) { return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">' + (PATHS[n] || '') + '</svg>'; }
  function baseName(p) { const parts = String(p || '').split('/').filter(Boolean); return parts.length ? parts[parts.length - 1] : ''; }
  const ASK = [
    ['ask', 'shield-check', 'Ask first', 'Every read, write and command from this huddle&#39;s agents needs your OK'],
    ['room', 'bolt', 'Allow in this huddle', 'No prompts for this huddle&#39;s agents'],
  ];
  function btn(act, ic, tip, extra) { return '<button class="iconbtn' + ((extra && extra.cls) || '') + '" data-act="' + act + '" title="' + tip + '" aria-label="' + tip + '"' + ((extra && extra.attrs) || '') + '>' + icon(ic) + ((extra && extra.after) || '') + '</button>'; }
  function clientsBtn() {
    const n = (room.editors || []).length;
    const tip = !n ? 'No editor is lent to this huddle' : n === 1 ? '1 editor lent to this huddle' : n + ' editors lent to this huddle';
    return btn('clients', 'computer-desktop', tip, { attrs: showClients ? ' aria-pressed="true"' : '', after: n ? '<span class="count">' + n + '</span>' : '' });
  }
  function clientsHtml() {
    if (!showClients) return '';
    const list = room.editors || [];
    if (!list.length) return '<div class="sub">No editor is lent to this huddle. Lend this window&#39;s folder with the link button.</div>';
    return '<div class="sub">Lent to this huddle: its agents work in them with the editor tool</div><ul>' + list.map((c) => {
      const person = c.person && !c.mine ? (c.person.name || c.person.id) : '';
      return '<li title="' + esc([c.name, c.workspace || 'no folder', person].filter(Boolean).join(' · ')) + '"><b>' + esc(c.name) + '</b>' +
        (c.workspace ? ' <span>' + esc(baseName(c.workspace)) + '</span>' : '') + (person ? ' <span>' + esc(person) + '</span>' : '') + (c.mine ? ' <em>this window</em>' : '') + '</li>';
    }).join('') + '</ul>';
  }
  function localHtml() {
    const l = room.local || {};
    if (!l.available) return '';
    const folder = esc(l.folder || 'this folder');
    const share = btn('share', 'link', l.shared ? folder + ' is lent to this huddle. Click to stop.' : folder + ' is not lent. Click to let this huddle&#39;s agents work in it.',
      { cls: l.shared ? '' : ' off', attrs: ' aria-pressed="' + !!l.shared + '"' });
    const cur = ASK.find((x) => x[0] === l.ask) || ASK[0];
    const menu = showAsk ? '<div class="menu" role="menu">' + ASK.map(([v, ic, label, hint]) =>
      '<button role="menuitemradio" aria-checked="' + (v === cur[0]) + '" data-act="setAsk" data-mode="' + v + '">' + icon(ic) + '<span><b>' + label + '</b><small>' + hint + '</small></span></button>').join('') + '</div>' : '';
    return share + '<span class="wrap">' + btn('askMenu', cur[1], cur[2] + ': ' + cur[3] + (l.shared ? '' : '. Applies when this window&#39;s folder is lent.'),
      { cls: cur[0] === 'ask' ? '' : ' allow', attrs: ' aria-haspopup="menu" aria-expanded="' + showAsk + '"' }) + menu + '</span>';
  }
  function threadsHtml() {
    if (!showThreads) return '';
    const all = [{ id: room.root, name: 'Main' }].concat((room.threads || []).map((t) => ({ id: t.id, name: t.name || 'thread' })));
    return '<div class="menu" role="menu">' + all.map((t) => '<button role="menuitemradio" aria-checked="' + (tab === 'messages' && t.id === room.current) + '" data-act="thread" data-id="' + esc(t.id) + '"><span><b>' + esc(t.name) + '</b></span></button>').join('') + '</div>';
  }
  const openSides = new Set();
  document.getElementById('log').addEventListener('toggle', (e) => {
    const d = e.target;
    if (!d || !d.dataset || !d.dataset.side) return;
    if (d.open) openSides.add(d.dataset.side); else openSides.delete(d.dataset.side);
  }, true);
  let files = [];
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function md(t) { try { return window.marked ? window.marked.parse(String(t || ''), { breaks: true }) : esc(t); } catch { return esc(t); } }
  function when(ts) { if (!ts) return ''; const d = new Date(ts); return isNaN(d) ? '' : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }); }
  function size(n) { if (n == null) return ''; const u = ['B','KB','MB','GB']; let i = 0; while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; } return n.toFixed(i ? 1 : 0) + ' ' + u[i]; }
  function author(r) {
    if (r.author_kind === 'member' || r.author_kind === 'permission') return '@' + r.author_id;
    if (r.author_kind === 'system') return 'room';
    return r.author_name || (r.author_id === room.me ? 'you' : r.author_id.replace(/^user:/, ''));
  }
  function permCard(r) {
    const p = r.params || {};
    const key = esc(r.key || r.id);
    if (r.kind === 'elicitation') {
      const props = (p.requestedSchema && p.requestedSchema.properties) || {};
      const fields = Object.keys(props).map((k) => {
        const v = props[k] || {};
        const label = '<span>' + esc(v.title || k) + '</span>';
        if (Array.isArray(v.enum)) return '<label>' + label + '<select data-prop="' + esc(k) + '">' + v.enum.map((x) => '<option>' + esc(x) + '</option>').join('') + '</select></label>';
        return '<label>' + label + '<input data-prop="' + esc(k) + '" type="' + (v.type === 'number' || v.type === 'integer' ? 'number' : 'text') + '" value="' + esc(v.default == null ? '' : v.default) + '"></label>';
      }).join('');
      return '<div class="row perm" data-key="' + key + '"><div class="meta">@' + esc(r.author_id) + ' asks</div>' +
        '<div class="text">' + md(p.message || '') + fields +
        '<div class="acts"><button class="primary" data-act="accept">Accept</button><button data-act="decline">Decline</button><button data-act="cancel">Cancel</button></div></div></div>';
    }
    const tc = p.toolCall || {};
    const options = (p.options || []).map((o) =>
      '<button data-act="option" data-opt="' + esc(o.optionId) + '">' + esc(o.name || o.optionId) + '</button>').join('');
    return '<div class="row perm" data-key="' + key + '"><div class="meta">@' + esc(r.author_id) + ' asks permission</div>' +
      '<div class="text">' + esc(tc.title || tc.toolCallId || p.message || 'a tool call') +
      '<div class="acts">' + options + '<button data-act="cancel">Decline</button></div></div></div>';
  }
  function renderMessages() {
    const log = document.getElementById('log');
    const rows = (room.rows || []).slice().sort((a, b) => a.seq - b.seq);
    if (!rows.length) { log.innerHTML = '<div class="empty">Nothing said yet.</div>'; return; }
    const pinned = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    const blocks = [];
    for (const r of rows) {
      const last = blocks[blocks.length - 1];
      if (r.direct && !r.live) { if (last && last.side) last.msgs.push(r); else blocks.push({ side: true, msgs: [r] }); } else blocks.push(r);
    }
    log.innerHTML = blocks.map((r) => {
      if (r.side) return sideBlock(r.msgs);
      if (r.author_kind === 'permission') return permCard(r);
      const kind = r.author_kind === 'human' ? 'human' : r.author_kind === 'system' ? 'system' : 'agent';
      if (kind === 'system') return '<div class="row system"><div class="text">' + esc(r.text) + '</div></div>';
      const n = (r.tools || []).length;
      const tools = n ? '<div class="tools" title="' + esc(r.tools.join(', ')) + '">Worked · ' + n + ' tool call' + (n === 1 ? '' : 's') + '</div>' : '';
      const think = r.thinking ? '<details class="think"><summary>' + (r.live ? 'Thinking…' : 'Thinking') + '</summary><pre>' + esc(r.thinking) + '</pre></details>' : '';
      const to = (r.mentions || []).length ? ' → ' + r.mentions.map((h) => '@' + esc(h)).join(' ') : '';
      const text = kind === 'human' ? esc(r.text) : md(r.text);
      const filesOn = (r.attachments || []).length ? '<div class="files-on">' + r.attachments.map((a) => '<span class="file-chip" title="' + esc(a.mime + ' · ' + size(a.size)) + '">📎 ' + esc(a.filename) + '</span>').join('') + '</div>' : '';
      return '<div class="row ' + kind + '"><div class="meta">' + esc(author(r)) + to + ' · ' + (r.live ? 'working…' : when(r.created_at)) + '</div>' + think + tools + filesOn + (r.text ? '<div class="text">' + text + '</div>' : '') + '</div>';
    }).join('');
    if (pinned) log.scrollTop = log.scrollHeight;
  }
  function sideBlock(msgs) {
    const key = String(msgs[0].seq);
    const who = Array.from(new Set(msgs.flatMap((m) => [m.author_id].concat(m.mentions || m.to || []))));
    const body = msgs.map((m) => '<div class="row agent"><div class="meta">@' + esc(m.author_id) + ' → ' + (m.mentions || m.to || []).map((h) => '@' + esc(h)).join(' ') +
      ' · ' + when(m.created_at) + '</div>' + (m.text ? '<div class="text">' + md(m.text) + '</div>' : '') + '</div>').join('');
    return '<details class="side" data-side="' + key + '"' + (openSides.has(key) ? ' open' : '') + ' title="Agents talking to each other; the room&#39;s other agents don&#39;t see it">' +
      '<summary><span>' + who.map((h) => '@' + esc(h)).join(' ↔ ') + '</span><span class="count">' + msgs.length + ' message' + (msgs.length === 1 ? '' : 's') + '</span></summary>' +
      '<div class="side-body">' + body + '</div></details>';
  }
  function renderFiles() {
    const log = document.getElementById('log');
    const folders = room.files || [];
    files = folders;
    if (!folders.length) { log.innerHTML = '<div class="empty">No files published in this room yet.</div>'; return; }
    log.innerHTML = folders.map((f, fi) => '<div class="folder"><h2>@' + esc(f.handle) + (f.agent_name ? ' <span class="who">' + esc(f.agent_name) + '</span>' : '') + '</h2>' +
      (f.artifacts.length ? f.artifacts.map((a, ai) => '<div class="artifact"><span class="name">' + esc(a.title || a.filename) + '</span>' +
        '<span class="info">' + esc(a.kind) + ' · ' + esc(size(a.size)) + '</span>' +
        '<button data-folder="' + fi + '" data-art="' + ai + '">Open</button></div>').join('') : '<div class="empty">Nothing yet.</div>') + '</div>').join('');
  }
  function render() {
    const head = document.getElementById('head'); const log = document.getElementById('log');
    const composer = document.getElementById('composer');
    if (!room) return;
    if (room.error) { head.innerHTML = '<h1>Huddle</h1>'; log.innerHTML = '<div class="error">' + esc(room.error) + '</div>'; return; }
    const g = room.group;
    const thread = room.current !== room.root ? ((room.threads || []).find((t) => t.id === room.current) || {}).name : '';
    const nfiles = (room.files || []).reduce((n, f) => n + f.artifacts.length, 0);
    head.innerHTML = clientsBtn() + '<h1>' + esc(g.name) + (thread ? ' <span class="crumb">› ' + esc(thread) + '</span>' : '') + (g.collab ? ' <span class="member">shared</span>' : '') + (g.paused ? ' <span class="member">paused</span>' : '') + '</h1>' +
      g.members.map((m) => '<span class="member" title="' + esc(m.session_id) + '">@' + esc(m.handle) + (m.agent_name ? ' <span class="who">' + esc(m.agent_name) + '</span>' : '') + (m.owner_name ? ' <span class="who">· ' + esc(m.owner_name) + '</span>' : '') + '</span>').join('') +
      (g.people && g.people.length ? '<span class="member">' + g.people.length + ' people</span>' : '') +
      '<span class="spacer"></span><span class="tools-r">' + localHtml() +
      '<span class="wrap">' + btn('threads', 'clock', 'Threads', { attrs: showThreads ? ' aria-pressed="true"' : '' }) + threadsHtml() + '</span>' +
      btn('files', 'files', 'Files' + (nfiles ? ' (' + nfiles + ')' : ''), { attrs: tab === 'files' ? ' aria-pressed="true"' : '' }) +
      btn('newThread', 'plus', 'New thread') + '</span>' +
      '<button id="release" title="Deliver held messages">Release</button><button id="stop" title="Stop every agent">Stop all</button>';
    document.getElementById('clients').innerHTML = clientsHtml();
    composer.style.display = tab === 'files' || room.group.paused ? 'none' : '';
    if (tab === 'files') renderFiles(); else renderMessages();
  }
  function closeMenus() { const was = showAsk || showThreads || showClients; showAsk = showThreads = showClients = false; return was; }
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !room) return;
    if (closeMenus()) { render(); return; }
    if (tab === 'files') { tab = 'messages'; render(); }
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.wrap') && (showAsk || showThreads)) { showAsk = showThreads = false; render(); }
  });
  document.getElementById('log').addEventListener('click', (e) => {
    const art = e.target.closest('[data-art]');
    if (art) {
      const f = files[Number(art.dataset.folder)];
      const a = f && f.artifacts[Number(art.dataset.art)];
      if (a) vscode.postMessage({ type: 'openArtifact', artifact: a });
      return;
    }
    const btn = e.target.closest('.perm [data-act]');
    if (!btn) return;
    const card = btn.closest('.perm');
    const key = card.dataset.key;
    const act = btn.dataset.act;
    if (act === 'option') vscode.postMessage({ type: 'answerPermission', key, optionId: btn.dataset.opt });
    else if (act === 'cancel' && !card.querySelector('[data-prop]')) vscode.postMessage({ type: 'answerPermission', key, cancel: true });
    else if (act === 'accept') {
      const content = {};
      card.querySelectorAll('[data-prop]').forEach((el) => { content[el.dataset.prop] = el.value; });
      vscode.postMessage({ type: 'answerElicitation', key, action: 'accept', content });
    } else if (act === 'decline') vscode.postMessage({ type: 'answerElicitation', key, action: 'decline' });
    else if (act === 'cancel') vscode.postMessage({ type: 'answerElicitation', key, action: 'cancel' });
  });
  document.getElementById('head').addEventListener('click', (e) => {
    if (e.target.closest('#release')) { vscode.postMessage({ type: 'release' }); return; }
    if (e.target.closest('#stop')) { vscode.postMessage({ type: 'stop' }); return; }
    const b = e.target.closest('[data-act]');
    if (!b) return;
    e.stopPropagation();
    const act = b.dataset.act;
    if (act === 'clients') { showClients = !showClients; showAsk = showThreads = false; }
    else if (act === 'share') vscode.postMessage({ type: 'shareWorkspace', on: !(room.local && room.local.shared) });
    else if (act === 'askMenu') { showAsk = !showAsk; showThreads = false; }
    else if (act === 'setAsk') { showAsk = false; vscode.postMessage({ type: 'setAsk', mode: b.dataset.mode }); }
    else if (act === 'threads') { showThreads = !showThreads; showAsk = false; }
    else if (act === 'thread') { showThreads = false; tab = 'messages'; vscode.postMessage({ type: 'switch', id: b.dataset.id }); }
    else if (act === 'files') { tab = tab === 'files' ? 'messages' : 'files'; showThreads = showAsk = false; }
    else if (act === 'newThread') vscode.postMessage({ type: 'newThread' });
    render();
  });
  const form = document.getElementById('composer'); const input = document.getElementById('input');
  let pending = [];
  function renderPending() {
    document.getElementById('pending').innerHTML = pending.map((f, i) => '<span class="file-chip">📎 ' + esc(f.name) + ' <button type="button" data-rm="' + i + '" title="Remove" aria-label="Remove">×</button></span>').join('');
    updateSend();
  }
  function updateSend() { document.getElementById('send').disabled = !input.value.trim() && !pending.length; }
  const HANDLE_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789_-';
  let at = null;
  function atQuery() {
    const pos = input.selectionStart; const before = input.value.slice(0, pos);
    const i = before.lastIndexOf('@'); if (i < 0) return null;
    if (i > 0 && before[i - 1].trim()) return null;
    const q = before.slice(i + 1).toLowerCase();
    for (const ch of q) if (!HANDLE_CHARS.includes(ch)) return null;
    return { start: i, end: pos, q };
  }
  function atOptions(q) {
    const members = ((room && room.group && room.group.members) || []).map((m) => ({ handle: m.handle, who: m.agent_name || '' }));
    return members.concat([{ handle: 'everyone', who: 'every agent in the room' }]).filter((o) => o.handle.toLowerCase().includes(q)).slice(0, 8);
  }
  function renderAt() {
    const menu = document.getElementById('atmenu');
    const opts = at ? atOptions(at.q) : [];
    if (!opts.length) { menu.hidden = true; menu.innerHTML = ''; return; }
    at.idx = Math.min(at.idx || 0, opts.length - 1); at.opts = opts;
    menu.innerHTML = opts.map((o, i) => '<button type="button" role="option" class="at-item' + (i === at.idx ? ' active' : '') + '" data-at="' + i + '">@' + esc(o.handle) + (o.who ? ' <span class="who">' + esc(o.who) + '</span>' : '') + '</button>').join('');
    menu.hidden = false;
  }
  function pickAt(i) {
    if (!at || !at.opts || !at.opts[i]) return;
    const h = '@' + at.opts[i].handle + ' ';
    input.value = input.value.slice(0, at.start) + h + input.value.slice(at.end);
    const caret = at.start + h.length; input.focus(); input.setSelectionRange(caret, caret);
    at = null; renderAt(); updateSend();
  }
  input.addEventListener('input', () => { at = atQuery(); if (at) at.idx = 0; renderAt(); updateSend(); });
  input.addEventListener('click', () => { at = atQuery(); renderAt(); });
  input.addEventListener('blur', () => setTimeout(() => { at = null; renderAt(); }, 150));
  document.getElementById('atmenu').addEventListener('mousedown', (e) => { const b = e.target.closest('[data-at]'); if (b) { e.preventDefault(); pickAt(Number(b.dataset.at)); } });
  function addFiles(list) {
    for (const f of Array.from(list || [])) {
      if (!f || !f.size) continue;
      const r = new FileReader();
      r.onload = () => { const s = String(r.result || ''); pending.push({ name: f.name || 'pasted', mime: f.type || 'application/octet-stream', b64: s.slice(s.indexOf(',') + 1) }); renderPending(); };
      r.readAsDataURL(f);
    }
  }
  const fileInput = document.getElementById('file');
  document.getElementById('attach').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => { addFiles(fileInput.files); fileInput.value = ''; });
  document.getElementById('pending').addEventListener('click', (e) => { const b = e.target.closest('[data-rm]'); if (b) { pending.splice(Number(b.dataset.rm), 1); renderPending(); } });
  input.addEventListener('paste', (e) => { const fs = e.clipboardData ? Array.from(e.clipboardData.files) : []; if (fs.length && !e.clipboardData.getData('text')) { e.preventDefault(); addFiles(fs); } });
  form.addEventListener('dragover', (e) => { if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) { e.preventDefault(); form.classList.add('drop'); } });
  form.addEventListener('dragleave', () => form.classList.remove('drop'));
  form.addEventListener('drop', (e) => { form.classList.remove('drop'); if (e.dataTransfer && e.dataTransfer.files.length) { e.preventDefault(); addFiles(e.dataTransfer.files); } });
  form.addEventListener('submit', (e) => {
    e.preventDefault(); const t = input.value.trim(); if (!t && !pending.length) return;
    vscode.postMessage({ type: 'post', text: t, files: pending }); input.value = ''; pending = []; at = null; renderAt(); renderPending();
  });
  input.addEventListener('keydown', (e) => {
    if (at && at.opts && at.opts.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); at.idx = (at.idx + (e.key === 'ArrowDown' ? 1 : at.opts.length - 1)) % at.opts.length; renderAt(); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pickAt(at.idx); return; }
      if (e.key === 'Escape') { e.preventDefault(); at = null; renderAt(); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); }
  });
  window.addEventListener('message', (ev) => {
    if (ev.data && ev.data.type === 'room') {
      const previous = room && room.current;
      room = ev.data;
      if (previous && previous !== room.current) tab = 'messages';
      render();
    }
  });
  const tip = document.createElement('div'); tip.className = 'tip'; tip.setAttribute('role', 'tooltip'); tip.hidden = true; document.body.appendChild(tip);
  let tipFor = null; let tipTimer = 0; let pointer = { x: -1, y: -1 };
  function tipText(el) {
    if (el.hasAttribute('title')) {
      el.dataset.tip = el.getAttribute('title'); el.removeAttribute('title');
      if (el.matches('button') && !el.hasAttribute('aria-label')) el.setAttribute('aria-label', el.dataset.tip);
    }
    return el.dataset.tip || '';
  }
  function tipTarget(node) { return node && node.closest ? node.closest('[title],[data-tip]') : null; }
  function hideTip() { clearTimeout(tipTimer); tipFor = null; tip.hidden = true; }
  function showTip(el) {
    const text = tipText(el); if (!text) return;
    tip.textContent = text; tip.hidden = false;
    const r = el.getBoundingClientRect(); const t = tip.getBoundingClientRect();
    tip.style.left = Math.max(4, Math.min(r.left + r.width / 2 - t.width / 2, window.innerWidth - t.width - 4)) + 'px';
    tip.style.top = (r.bottom + 6 + t.height > window.innerHeight - 4 ? r.top - t.height - 6 : r.bottom + 6) + 'px';
  }
  function armTip(el) {
    if (el === tipFor) return;
    if (el && tipFor && !tipFor.isConnected && !tip.hidden && tipText(el) === tip.textContent) { tipFor = el; return; }
    hideTip(); if (!el) return;
    tipText(el); tipFor = el;
    tipTimer = setTimeout(() => { const now = el.isConnected ? el : tipTarget(document.elementFromPoint(pointer.x, pointer.y)); if (now) { tipFor = now; showTip(now); } }, 150);
  }
  document.addEventListener('mousemove', (e) => { pointer = { x: e.clientX, y: e.clientY }; }, true);
  document.addEventListener('mouseover', (e) => armTip(tipTarget(e.target)));
  document.addEventListener('mouseleave', hideTip);
  document.addEventListener('mousedown', hideTip, true);
  document.addEventListener('scroll', hideTip, true);
  vscode.postMessage({ type: 'ready' });
</script>
</body>
</html>`;
}
