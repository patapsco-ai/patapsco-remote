import type * as vscode from 'vscode';

export interface SettingsHtmlOptions {
  extraHead?: string;
  /** The relay must add `connect-src`, or `default-src 'none'` blocks its socket
   *  and the panel renders but never receives state. */
  extraCsp?: string;
}

export function getSettingsHtml(
  _webview: vscode.Webview,
  nonce: string,
  codiconCssUri: string,
  codiconFontUri: string,
  opts: SettingsHtmlOptions = {},
): string {
  const { extraHead = '', extraCsp = '' } = opts;
  return /*html*/ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src 'nonce-${nonce}' ${_webview.cspSource}; font-src ${_webview.cspSource}; script-src 'nonce-${nonce}';${extraCsp ? ` ${extraCsp}` : ''}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${codiconCssUri}">
  <style nonce="${nonce}">
    body {
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-foreground);
      padding: 12px 16px;
      line-height: 1.4;
    }
    h3 {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      color: var(--vscode-sideBarSectionHeader-foreground, var(--vscode-foreground));
      margin-bottom: 10px;
      padding-bottom: 4px;
      border-bottom: 1px solid var(--vscode-sideBarSectionHeader-border, transparent);
    }
    .section { margin-bottom: 20px; }
    label {
      display: block;
      font-size: 12px;
      margin-bottom: 4px;
      color: var(--vscode-foreground);
      opacity: 0.85;
    }
    input[type="text"], input[type="password"], select, textarea { box-sizing: border-box; }
    input[type="text"], input[type="password"], select {
      width: 100%;
      padding: 4px 8px;
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border, transparent);
      border-radius: 2px;
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      outline: none;
    }
    select {
      appearance: auto;
    }
    input:focus, select:focus {
      border-color: var(--vscode-focusBorder);
    }
    .field { margin-bottom: 10px; }
    .field-row {
      display: flex;
      gap: 4px;
      align-items: center;
    }
    .field-row input { flex: 1; }
    button {
      padding: 4px 12px;
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      border: none;
      border-radius: 2px;
      cursor: pointer;
      white-space: nowrap;
    }
    .btn-primary {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
    }
    .btn-primary:hover { background: var(--vscode-button-hoverBackground); }
    .btn-secondary {
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
    }
    .btn-secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
    .btn-icon {
      background: transparent;
      color: var(--vscode-foreground);
      padding: 2px 4px;
      opacity: 0.7;
    }
    .btn-icon:hover { opacity: 1; }
    .btn-full { width: 100%; }
    .btn-sm { padding: 2px 8px; font-size: 11px; }

    .server-group {
      margin-bottom: 12px;
      border: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.1));
      border-radius: 4px;
      overflow: hidden;
    }
    .server-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 6px 8px;
      background: var(--vscode-sideBarSectionHeader-background, rgba(255,255,255,0.04));
      font-weight: 600;
      font-size: 12px;
    }
    .server-actions { display: flex; gap: 2px; }
    .server-body { padding: 6px 8px; }

    .tls-block {
      padding: 6px 8px;
      border-top: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.05));
    }
    .tls-row {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      opacity: 0.8;
    }
    .tls-label { white-space: nowrap; }
    .tls-row input[type="text"] { flex: 1; min-width: 0; }
    .tls-row input:disabled { opacity: 0.4; }
    .tls-toggle {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-top: 5px;
      font-size: 11px;
      opacity: 0.8;
      cursor: pointer;
    }
    .tls-toggle input { margin: 0; cursor: pointer; }
    .tls-toggle:has(input:checked) {
      opacity: 1;
      color: var(--vscode-editorWarning-foreground, #cca700);
    }

    .cred-item {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 4px 0;
    }
    .cred-item + .cred-item {
      border-top: 1px solid var(--vscode-widget-border, rgba(255,255,255,0.05));
    }
    .cred-id { font-size: 12px; opacity: 0.85; }
    .cred-actions { display: flex; gap: 2px; }

    .cred-form {
      padding: 8px;
      margin-top: 8px;
      background: var(--vscode-editor-background);
      border: 1px solid var(--vscode-focusBorder);
      border-radius: 4px;
    }
    .cred-form .field { margin-bottom: 8px; }
    .cred-form .form-actions {
      display: flex;
      gap: 6px;
      margin-top: 8px;
    }

    .status-msg {
      padding: 4px 8px;
      border-radius: 4px;
      font-size: 11px;
      margin-top: 4px;
    }
    .status-success {
      background: var(--vscode-inputValidation-infoBackground, rgba(0,100,0,0.2));
      border: 1px solid var(--vscode-inputValidation-infoBorder, green);
    }
    .status-error {
      background: var(--vscode-inputValidation-errorBackground, rgba(100,0,0,0.2));
      border: 1px solid var(--vscode-inputValidation-errorBorder, red);
    }
    .hidden { display: none !important; }
    .invalid { border-color: var(--vscode-inputValidation-errorBorder, red); }
    #importStatus { margin-bottom: 8px; }
    #addBtns { display: flex; gap: 4px; margin-top: 8px; }
    #addBtns .btn-secondary { flex: 1; }
    textarea {
      width: 100%;
      padding: 4px 8px;
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border, transparent);
      border-radius: 2px;
      font-family: var(--vscode-editor-font-family);
      font-size: var(--vscode-font-size);
      resize: vertical;
      outline: none;
    }
    textarea:focus {
      border-color: var(--vscode-focusBorder);
    }
    .empty-msg {
      text-align: center;
      padding: 16px 8px;
      opacity: 0.6;
      font-size: 12px;
    }
    .signin { margin-bottom: 12px; padding-bottom: 10px; border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,.3)); }
    .signin > label { display: block; margin-bottom: 4px; }
    .signin-scope { display: flex; flex-direction: column; gap: 2px; margin: 6px 0 4px; font-size: 12px; }
    .signin .hint { font-size: 11px; opacity: .7; }
    .trust-prompt { margin: 8px 0; padding: 8px; border-radius: 4px; border: 1px solid var(--vscode-inputValidation-warningBorder, #b89500); font-size: 12px; display: flex; flex-direction: column; gap: 4px; }
    .trust-prompt .fp { font-family: var(--vscode-editor-font-family, monospace); font-size: 11px; word-break: break-all; }
  </style>
${extraHead}
</head>
<body>
  <div class="section">
    <h3>Servers</h3>
    <div class="signin">
      <label for="signinUrl">Sign in with a URL</label>
      <div class="field-row">
        <input type="text" id="signinUrl" placeholder="https://platform.example.com or a zip-ties address">
        <button class="btn-primary" id="signinBtn">Sign in</button>
        <button class="btn-secondary hidden" id="signinCancel">Cancel</button>
      </div>
      <div class="signin-scope">
        <label><input type="radio" name="signinScope" value="all" checked> All my agents, now and later</label>
        <label><input type="radio" name="signinScope" value="agents"> Choose agents in the browser</label>
      </div>
      <div id="signinPaste" class="field-row hidden">
        <input type="text" id="signinCode" placeholder="Or paste the code the browser page shows">
        <button class="btn-secondary" id="signinCodeBtn">Use code</button>
      </div>
      <div id="signinTrust" class="trust-prompt hidden"></div>
      <div class="hint">Your browser opens to approve it. Through the platform a sign-in reaches all your agents. A certificate this computer does not trust is shown to you first.</div>
      <div id="signinStatus" class="status-msg hidden"></div>
    </div>
    <div id="serverList"></div>
    <div id="credForm" class="cred-form hidden">
      <div class="field">
        <label for="credPasteSingle">Paste credential URL (auto-fills below)</label>
        <input type="text" id="credPasteSingle" placeholder="https://user:token@host">
      </div>
      <div class="field">
        <label for="credServer">Server URL</label>
        <div class="field-row">
          <input type="text" id="credServer" placeholder="https://platform.example.com">
          <button class="btn-secondary" id="credLogin">Login</button>
        </div>
      </div>
      <div id="loginStatus" class="status-msg hidden"></div>
      <div class="field">
        <label for="credId">User / Key ID</label>
        <input type="text" id="credId" placeholder="user-id">
      </div>
      <div class="field">
        <label for="credToken">Token</label>
        <div class="field-row">
          <input type="password" id="credToken" placeholder="token">
          <button class="btn-icon" id="toggleToken" title="Show/Hide"><span class="codicon codicon-eye"></span></button>
        </div>
      </div>
      <div class="form-actions">
        <button class="btn-primary" id="credSave">Save</button>
        <button class="btn-secondary" id="credCancel">Cancel</button>
      </div>
    </div>
    <div id="importForm" class="cred-form hidden">
      <div class="field">
        <label for="credPaste">Paste one or more credential URLs</label>
        <textarea id="credPaste" rows="4" placeholder="http://user:token@host:port&#10;https://user:token@host"></textarea>
      </div>
      <div id="importStatus" class="hidden"></div>
      <div class="form-actions">
        <button class="btn-primary" id="credImport">Import</button>
        <button class="btn-secondary" id="credCancelImport">Cancel</button>
      </div>
    </div>
    <div id="addBtns">
      <button class="btn-secondary" id="addCredBtn">+ Add Server</button>
      <button class="btn-secondary" id="importCredBtn">Import URLs</button>
    </div>
  </div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();

    const serverListEl = document.getElementById('serverList');
    const credFormEl = document.getElementById('credForm');
    const credServerEl = document.getElementById('credServer');
    const credIdEl = document.getElementById('credId');
    const credTokenEl = document.getElementById('credToken');
    const credLoginEl = document.getElementById('credLogin');
    const loginStatusEl = document.getElementById('loginStatus');
    const credPasteSingleEl = document.getElementById('credPasteSingle');

    let servers = []; // [{ host, credentials: [{ id, token, index }] }]
    let editingIndex = -1; // credential index, or -1 for new

    function parseCredentialUrl(url) {
      if (!url) return null;
      let rest = url.trim();
      let scheme = 'https';
      if (rest.startsWith('https://')) {
        rest = rest.slice(8);
        scheme = 'https';
      } else if (rest.startsWith('http://')) {
        rest = rest.slice(7);
        scheme = 'http';
      } else if (rest.includes('://')) {
        return null;
      }
      const atIdx = rest.lastIndexOf('@');
      if (atIdx < 0) return null;
      const userinfo = rest.slice(0, atIdx);
      const server = rest.slice(atIdx + 1);
      const colonIdx = userinfo.indexOf(':');
      if (colonIdx < 0) return null;
      const id = decodeURIComponent(userinfo.slice(0, colonIdx));
      const token = userinfo.slice(colonIdx + 1);
      if (!id || !token || !server) return null;
      return { scheme, server, id, token };
    }

    function debounce(fn, ms) {
      let timer;
      return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), ms); };
    }

    function renderServers() {
      serverListEl.innerHTML = '';

      if (servers.length === 0) {
        serverListEl.innerHTML = '<div class="empty-msg">No servers configured.<br>Add a credential to get started.</div>';
        return;
      }

      servers.forEach((server) => {
        const group = document.createElement('div');
        group.className = 'server-group';

        const header = document.createElement('div');
        header.className = 'server-header';
        const serverUrl = (server.scheme || 'https') + '://' + server.host;
        header.innerHTML =
          '<span>' + esc(serverUrl) + '</span>' +
          '<div class="server-actions">' +
            '<button class="btn-sm btn-secondary test-server-btn" data-url="' + esc(serverUrl) + '">Test</button>' +
          '</div>';
        group.appendChild(header);

        if ((server.scheme || 'https') === 'https') {
          const tls = document.createElement('div');
          tls.className = 'tls-block';
          tls.innerHTML =
            '<label class="tls-row">' +
              '<span class="tls-label">CA certificate</span>' +
              '<input type="text" class="ca-path" data-host="' + esc(server.host) + '"' +
                ' placeholder="~/certs/internal-ca.pem or a directory"' +
                ' value="' + esc(server.caCertPath || '') + '"' +
                (server.insecure ? ' disabled' : '') + '>' +
            '</label>' +
            '<label class="tls-toggle">' +
              '<input type="checkbox" class="insecure-cb" data-host="' + esc(server.host) + '"' +
                (server.insecure ? ' checked' : '') + '>' +
              '<span>Trust self-signed certificate (skip verification)</span>' +
            '</label>' +
            '<button class="btn-sm btn-secondary trust-cert-btn" data-url="' + esc(serverUrl) + '">Trust its certificate…</button>';
          tls.querySelector('.ca-path').title =
            'PEM file, or a directory of .pem/.crt files, added to the trust store ' +
            'for ' + server.host + '. Certificate verification stays on.';
          tls.querySelector('.insecure-cb').title =
            'Skip TLS certificate verification for ' + server.host + ' entirely.\\n' +
            'Only enable for servers you control — it removes protection against ' +
            'interception for this host, and overrides the CA certificate above.';
          group.appendChild(tls);
        }

        const zt = document.createElement('div');
        zt.className = 'tls-block';
        zt.innerHTML =
          '<label class="tls-row">' +
            '<span class="tls-label">zip-ties path</span>' +
            '<input type="text" class="zt-path" data-host="' + esc(server.host) + '"' +
              ' placeholder="/zip-ties (or discovered)"' +
              ' value="' + esc(server.ztPath || '') + '">' +
          '</label>';
        zt.querySelector('.zt-path').title =
          'Where zip-ties starts on this server, when discovery cannot find it (a path prefix, or off).';
        group.appendChild(zt);

        const statusDiv = document.createElement('div');
        statusDiv.className = 'hidden';
        statusDiv.setAttribute('data-status-for', server.host);
        group.appendChild(statusDiv);

        const body = document.createElement('div');
        body.className = 'server-body';
        server.credentials.forEach((cred) => {
          const item = document.createElement('div');
          item.className = 'cred-item';
          item.innerHTML =
            '<span class="cred-id">' + esc(cred.id) + '</span>' +
            '<div class="cred-actions">' +
              '<button class="btn-icon edit-btn" data-idx="' + cred.index + '" title="Edit"><span class="codicon codicon-edit"></span></button>' +
              '<button class="btn-icon del-btn" data-idx="' + cred.index + '" title="Delete"><span class="codicon codicon-trash"></span></button>' +
            '</div>';
          body.appendChild(item);
        });
        group.appendChild(body);

        serverListEl.appendChild(group);
      });

      serverListEl.querySelectorAll('.trust-cert-btn').forEach(btn => {
        btn.addEventListener('click', () => vscode.postMessage({ type: 'inspectCertificate', serverUrl: btn.getAttribute('data-url') }));
      });
      serverListEl.querySelectorAll('.test-server-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const url = btn.getAttribute('data-url');
          vscode.postMessage({ type: 'testServer', serverUrl: url });
        });
      });
      serverListEl.querySelectorAll('.edit-btn').forEach(btn => {
        btn.addEventListener('click', () => startEdit(parseInt(btn.getAttribute('data-idx'), 10)));
      });
      serverListEl.querySelectorAll('.del-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          vscode.postMessage({ type: 'deleteCredential', index: parseInt(btn.getAttribute('data-idx'), 10) });
        });
      });
      serverListEl.querySelectorAll('.insecure-cb').forEach(cb => {
        cb.addEventListener('change', () => {
          vscode.postMessage({
            type: 'setServerInsecure',
            host: cb.getAttribute('data-host'),
            insecure: cb.checked,
          });
        });
      });
      serverListEl.querySelectorAll('.zt-path').forEach(input => {
        const send = () => {
          vscode.postMessage({ type: 'setServerZtPath', host: input.getAttribute('data-host'), ztPath: input.value });
        };
        input.addEventListener('blur', send);
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') send(); });
      });
      serverListEl.querySelectorAll('.ca-path').forEach(input => {
        const send = () => {
          vscode.postMessage({
            type: 'setServerCaCertPath',
            host: input.getAttribute('data-host'),
            caCertPath: input.value,
          });
        };
        input.addEventListener('input', debounce(send, 600));
        input.addEventListener('blur', send);
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') send(); });
      });
    }

    function esc(s) {
      const d = document.createElement('div');
      d.textContent = s;
      return d.innerHTML;
    }

    const importFormEl = document.getElementById('importForm');
    const credPasteEl = document.getElementById('credPaste');
    const importStatusEl = document.getElementById('importStatus');
    const addBtnsEl = document.getElementById('addBtns');

    function startEdit(idx) {
      editingIndex = idx;
      if (idx >= 0) {
        for (const s of servers) {
          for (const c of s.credentials) {
            if (c.index === idx) {
              credServerEl.value = (s.scheme || 'https') + '://' + s.host;
              credIdEl.value = c.id;
              credTokenEl.value = c.token;
            }
          }
        }
      } else {
        credServerEl.value = '';
        credIdEl.value = '';
        credTokenEl.value = '';
        credPasteSingleEl.value = '';
        credPasteSingleEl.classList.remove('invalid');
      }
      credFormEl.classList.remove('hidden');
      importFormEl.classList.add('hidden');
      addBtnsEl.classList.add('hidden');
      credServerEl.focus();
    }

    function showImportForm() {
      credPasteEl.value = '';
      importStatusEl.classList.add('hidden');
      importFormEl.classList.remove('hidden');
      credFormEl.classList.add('hidden');
      addBtnsEl.classList.add('hidden');
      credPasteEl.focus();
    }

    function hideForm() {
      credFormEl.classList.add('hidden');
      importFormEl.classList.add('hidden');
      addBtnsEl.classList.remove('hidden');
      importStatusEl.classList.add('hidden');
      editingIndex = -1;
    }

    credPasteSingleEl.addEventListener('input', () => {
      const parsed = parseCredentialUrl(credPasteSingleEl.value);
      if (parsed) {
        credServerEl.value = parsed.scheme + '://' + parsed.server;
        credIdEl.value = parsed.id;
        credTokenEl.value = parsed.token;
        credPasteSingleEl.value = '';
        credPasteSingleEl.classList.remove('invalid');
      }
    });
    credPasteSingleEl.addEventListener('paste', () => {
      setTimeout(() => {
        const parsed = parseCredentialUrl(credPasteSingleEl.value);
        if (parsed) {
          credServerEl.value = parsed.scheme + '://' + parsed.server;
          credIdEl.value = parsed.id;
          credTokenEl.value = parsed.token;
          credPasteSingleEl.value = '';
          credPasteSingleEl.classList.remove('invalid');
        }
      }, 0);
    });

    const signinUrlEl = document.getElementById('signinUrl');
    const signinBtnEl = document.getElementById('signinBtn');
    const signinStatusEl = document.getElementById('signinStatus');
    signinBtnEl.addEventListener('click', () => {
      const serverUrl = signinUrlEl.value.trim();
      if (!serverUrl) {
        signinUrlEl.classList.add('invalid');
        return;
      }
      signinUrlEl.classList.remove('invalid');
      const picked = document.querySelector('input[name="signinScope"]:checked');
      signinBtnEl.disabled = true;
      signinBtnEl.textContent = 'Waiting for the browser…';
      waitingForBrowser(true);
      signinStatusEl.className = 'status-msg hidden';
      vscode.postMessage({ type: 'login', serverUrl, scope: picked ? picked.value : 'all' });
    });
    signinUrlEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') signinBtnEl.click(); });
    const signinCancelEl = document.getElementById('signinCancel');
    signinCancelEl.addEventListener('click', () => vscode.postMessage({ type: 'cancelLogin' }));
    const signinPasteEl = document.getElementById('signinPaste');
    const signinCodeEl = document.getElementById('signinCode');
    function waitingForBrowser(on) {
      signinCancelEl.classList.toggle('hidden', !on);
      signinPasteEl.classList.toggle('hidden', !on);
      if (!on) signinCodeEl.value = '';
    }
    document.getElementById('signinCodeBtn').addEventListener('click', () => {
      const code = signinCodeEl.value.trim();
      if (code) vscode.postMessage({ type: 'signinCode', code });
    });
    signinCodeEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') document.getElementById('signinCodeBtn').click(); });
    const signinTrustEl = document.getElementById('signinTrust');
    function showTrust(view, label, onTrust) {
      signinTrustEl.innerHTML =
        '<div><b>' + esc(view.host) + '</b>: this computer does not trust its certificate' + (view.reason ? ' (' + esc(view.reason) + ')' : '') + '.</div>' +
        '<div>Issued to ' + esc(view.subject || '(no name)') + ' by ' + esc(view.issuer || '(unknown)') + ', valid until ' + esc(view.validTo) + '.</div>' +
        '<div class="fp">SHA-256 ' + esc(view.fingerprint) + '</div>' +
        '<div class="hint">Trust it only if this is the certificate you expect (ask whoever runs the server for the fingerprint). Verification stays on: a different certificate later is refused.</div>' +
        '<div class="field-row"><button class="btn-primary" id="trustYes"></button><button class="btn-secondary" id="trustNo">Cancel</button></div>';
      document.getElementById('trustYes').textContent = label;
      document.getElementById('trustYes').addEventListener('click', () => { signinTrustEl.classList.add('hidden'); onTrust(); });
      document.getElementById('trustNo').addEventListener('click', () => signinTrustEl.classList.add('hidden'));
      signinTrustEl.classList.remove('hidden');
    }

    credLoginEl.addEventListener('click', () => {
      const serverUrl = credServerEl.value.trim();
      if (!serverUrl) {
        credServerEl.classList.add('invalid');
        return;
      }
      credServerEl.classList.remove('invalid');
      credLoginEl.disabled = true;
      credLoginEl.textContent = 'Waiting for the browser…';
      loginStatusEl.className = 'status-msg hidden';
      vscode.postMessage({ type: 'login', serverUrl });
    });

    document.getElementById('addCredBtn').addEventListener('click', () => startEdit(-1));
    document.getElementById('importCredBtn').addEventListener('click', showImportForm);
    document.getElementById('credCancel').addEventListener('click', hideForm);
    document.getElementById('credCancelImport').addEventListener('click', hideForm);

    document.getElementById('credImport').addEventListener('click', () => {
      const text = credPasteEl.value.trim();
      if (!text) {
        credPasteEl.classList.add('invalid');
        return;
      }
      credPasteEl.classList.remove('invalid');
      vscode.postMessage({ type: 'importCredentials', lines: text });
    });

    document.getElementById('credSave').addEventListener('click', () => {
      const fields = [
        { el: credServerEl, val: credServerEl.value.trim() },
        { el: credIdEl, val: credIdEl.value.trim() },
        { el: credTokenEl, val: credTokenEl.value.trim() },
      ];
      let valid = true;
      for (const f of fields) {
        if (!f.val) {
          f.el.classList.add('invalid');
          valid = false;
        } else {
          f.el.classList.remove('invalid');
        }
      }
      if (!valid) return;

      let serverUrl = fields[0].val;
      if (serverUrl && !serverUrl.startsWith('http://') && !serverUrl.startsWith('https://')) {
        serverUrl = 'https://' + serverUrl;
        credServerEl.value = serverUrl;
      }

      let parsed;
      try {
        parsed = new URL(serverUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error();
        if (!parsed.host) throw new Error();
      } catch {
        credServerEl.classList.add('invalid');
        return;
      }

      const scheme = parsed.protocol === 'http:' ? 'http' : 'https';
      const host = parsed.host;

      const cred = {
        scheme,
        server: host,
        id: fields[1].val,
        token: fields[2].val,
      };

      if (editingIndex >= 0) {
        vscode.postMessage({ type: 'updateCredential', index: editingIndex, credential: cred });
      } else {
        vscode.postMessage({ type: 'addCredential', credential: cred });
      }
      hideForm();
    });

    const toggleBtn = document.getElementById('toggleToken');
    toggleBtn.addEventListener('click', () => {
      const show = credTokenEl.type === 'password';
      credTokenEl.type = show ? 'text' : 'password';
      const icon = toggleBtn.querySelector('.codicon');
      icon.className = show ? 'codicon codicon-eye-closed' : 'codicon codicon-eye';
    });

    window.addEventListener('message', (event) => {
      const msg = event.data;
      switch (msg.type) {
        case 'state':
          servers = msg.servers || [];
          renderServers();
          break;
        case 'importResult': {
          const el = importStatusEl;
          if (msg.added > 0) {
            el.className = 'status-msg status-success';
            el.textContent = 'Added ' + msg.added + ' credential' + (msg.added === 1 ? '' : 's');
            credPasteEl.value = '';
            setTimeout(hideForm, 1500);
          } else {
            el.className = 'status-msg status-error';
            el.textContent = 'No new credentials found (duplicates or invalid lines)';
          }
          el.classList.remove('hidden');
          break;
        }
        case 'loginUrl':
          window.open(msg.url, '_blank', 'noopener');
          break;
        case 'loginResult': {
          credLoginEl.disabled = false;
          credLoginEl.textContent = 'Login';
          signinBtnEl.disabled = false;
          signinBtnEl.textContent = 'Sign in';
          waitingForBrowser(false);
          if (msg.untrusted) {
            signinStatusEl.className = 'status-msg hidden';
            showTrust(msg.untrusted, 'Trust it and sign in', () => {
              signinBtnEl.disabled = true;
              signinBtnEl.textContent = 'Waiting for the browser…';
              waitingForBrowser(true);
              vscode.postMessage({ type: 'login', serverUrl: msg.serverUrl, scope: msg.scope || 'all', trust: true });
            });
            break;
          }
          signinStatusEl.className = 'status-msg ' + (msg.success ? 'status-success' : 'status-error');
          signinStatusEl.textContent = msg.message || (msg.success ? 'Connected' : 'Sign-in failed');
          if (msg.success) signinUrlEl.value = '';
          loginStatusEl.className = 'status-msg ' + (msg.success ? 'status-success' : 'status-error');
          loginStatusEl.textContent = msg.message || (msg.success ? 'Connected' : 'Sign-in failed');
          if (msg.success) setTimeout(hideForm, 1200);
          break;
        }
        case 'certificate': {
          if (msg.view.trusted) {
            signinStatusEl.className = 'status-msg status-success';
            signinStatusEl.textContent = msg.view.host + ': this computer already trusts its certificate.';
            break;
          }
          showTrust(msg.view, 'Trust it', () => vscode.postMessage({ type: 'trustServerCertificate', serverUrl: msg.serverUrl }));
          break;
        }
        case 'trustResult': {
          signinStatusEl.className = 'status-msg ' + (msg.success ? 'status-success' : 'status-error');
          signinStatusEl.textContent = msg.message;
          break;
        }
        case 'testResult': {
          let host = '';
          try { host = new URL(msg.serverUrl).host; } catch { host = msg.serverUrl; }
          const el = document.querySelector('[data-status-for="' + host + '"]');
          if (el) {
            el.className = 'status-msg ' + (msg.success ? 'status-success' : 'status-error');
            el.textContent = msg.message;
            el.classList.remove('hidden');
          }
          break;
        }
      }
    });

    vscode.postMessage({ type: 'getState' });
  </script>
</body>
</html>`;
}
