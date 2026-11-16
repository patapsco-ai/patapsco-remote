import { isRunningRemotely } from './proposedApi.js';
import * as vscode from 'vscode';
import {
  getAllCredentials,
  addCredential,
  updateCredential,
  deleteCredential,
  importCredentials,
  findCredential,
  setServerInsecure,
  setServerCaCertPath,
  setServerZtPath,
} from './credentials.js';
import { DevPodListClient } from './api.js';
import { reachZipTies } from './zipties/resolve.js';
import { signIn, normalizeServerUrl } from './zipties/login.js';
import { inspectForTrust, trustFor } from './zipties/trust.js';
import { describeError } from './http.js';
import type { PatapscoRemoteTreeProvider } from './tree.js';
import { getSettingsHtml } from './settingsHtml.js';
import { info, error as logError, debug } from './log.js';

export class SettingsViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'patapscoRemote.settings';
  private view?: vscode.WebviewView;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly treeProvider: PatapscoRemoteTreeProvider,
    private readonly certDir: string,
  ) {}

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ): void {
    this.view = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };

    const nonce = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
    const codiconCss = webviewView.webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'out', 'codicon.css')
    );
    const codiconFont = webviewView.webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'out', 'codicon.ttf')
    );
    webviewView.webview.html = getSettingsHtml(webviewView.webview, nonce, codiconCss.toString(), codiconFont.toString());

    webviewView.webview.onDidReceiveMessage(async (msg) => {
      debug(`Settings webview message: ${msg.type}`);
      switch (msg.type) {
        case 'getState':
          await this.sendState();
          break;

        case 'updateSetting':
          info(`Setting ${msg.key} = ${msg.value || '(empty)'}`);
          await vscode.workspace
            .getConfiguration('patapscoRemote')
            .update(msg.key, msg.value || undefined, vscode.ConfigurationTarget.Global);
          this.treeProvider.refresh();
          break;

        case 'addCredential':
          info(`Adding credential ${msg.credential.id}@${msg.credential.server}`);
          await addCredential(msg.credential);
          await this.sendState();
          this.treeProvider.refresh();
          break;

        case 'updateCredential':
          info(`Updating credential #${msg.index} → ${msg.credential.id}@${msg.credential.server}`);
          await updateCredential(msg.index, msg.credential);
          await this.sendState();
          this.treeProvider.refresh();
          break;

        case 'deleteCredential': {
          // The trash icon sits one click away from Edit and Test, and the token
          // it drops is unrecoverable — the user has to go get it again. Confirm
          // with a modal, naming exactly which credential is going.
          const before = await getAllCredentials();
          const target = before[msg.index];
          if (!target) {
            // Index came from a stale render. Re-sync rather than delete blind.
            await this.sendState();
            break;
          }
          const del = 'Delete';
          const choice = await vscode.window.showWarningMessage(
            `Delete credential “${target.id}” for ${target.scheme}://${target.server}?`,
            {
              modal: true,
              detail:
                'The stored token is removed from this machine and cannot be recovered. ' +
                'Connections to this server will stop working until you add it again.',
            },
            del,
          );
          if (choice !== del) {
            info(`Delete of credential #${msg.index} cancelled`);
            break;
          }
          // Re-resolve by identity: the list can shift while the modal is open
          // (another delete, an import, a config change), and deleting by a
          // stale index would take out the wrong credential.
          const after = await getAllCredentials();
          const index = after.findIndex(
            (c) => c.server === target.server && c.id === target.id && c.token === target.token,
          );
          if (index < 0) {
            info(`Credential ${target.id}@${target.server} already gone; nothing to delete`);
            await this.sendState();
            break;
          }
          info(`Deleting credential #${index} (${target.id}@${target.server})`);
          await deleteCredential(index);
          await this.sendState();
          this.treeProvider.refresh();
          break;
        }

        case 'importCredentials': {
          const added = await importCredentials(msg.lines);
          info(`Imported ${added} credential(s)`);
          this.view?.webview.postMessage({ type: 'importResult', added });
          await this.sendState();
          this.treeProvider.refresh();
          break;
        }

        case 'setServerInsecure':
          await setServerInsecure(msg.host, msg.insecure === true);
          await this.sendState();
          this.treeProvider.refresh();
          break;

        case 'setServerCaCertPath':
          await setServerCaCertPath(msg.host, String(msg.caCertPath ?? ''));
          await this.sendState();
          this.treeProvider.refresh();
          break;

        case 'setServerZtPath':
          if (!(await setServerZtPath(msg.host, String(msg.ztPath ?? '')))) {
            void vscode.window.showWarningMessage(`"${msg.ztPath}" is not a zip-ties path: give one starting with /, or off.`);
          }
          await this.sendState();
          this.treeProvider.refresh();
          break;

        case 'testServer':
          info(`Testing connection to ${msg.serverUrl}`);
          await this.testServer(msg.serverUrl);
          break;

        case 'login':
          await this.login(msg.serverUrl, msg.scope === 'agents' ? 'agents' : msg.scope === 'all' ? 'all' : undefined, msg.trust === true);
          break;

        case 'inspectCertificate':
          await this.inspect(msg.serverUrl);
          break;

        case 'trustServerCertificate':
          await this.trustServer(msg.serverUrl);
          break;

        case 'cancelLogin':
          this.signingIn?.abort();
          break;

        case 'signinCode':
          if (typeof msg.code === 'string') this.pasteCode?.(msg.code);
          break;
      }
    });

    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('patapscoRemote')) {
        void this.sendState();
      }
    });

    void this.sendState();
  }

  private async sendState(): Promise<void> {
    if (!this.view) return;

    const config = vscode.workspace.getConfiguration('patapscoRemote');
    const credentials = await getAllCredentials();

    // `insecure` and the CA are stored per credential but are properties of the host, so they OR across the group.
    const serverMap = new Map<string, { scheme: string; insecure: boolean; caCertPath: string; ztPath: string; creds: { id: string; token: string; index: number }[] }>();
    credentials.forEach((c, i) => {
      const existing = serverMap.get(c.server);
      if (existing) {
        existing.creds.push({ id: c.id, token: c.token, index: i });
        existing.insecure = existing.insecure || c.insecure === true;
        existing.caCertPath = existing.caCertPath || c.caCertPath || '';
        existing.ztPath = existing.ztPath || c.ztPath || '';
      } else {
        serverMap.set(c.server, {
          scheme: c.scheme,
          insecure: c.insecure === true,
          caCertPath: c.caCertPath || '',
          ztPath: c.ztPath || '',
          creds: [{ id: c.id, token: c.token, index: i }],
        });
      }
    });

    const servers = Array.from(serverMap.entries()).map(([host, { scheme, insecure, caCertPath, ztPath, creds }]) => ({
      host,
      scheme,
      insecure,
      caCertPath,
      ztPath,
      credentials: creds,
    }));

    this.view.webview.postMessage({
      type: 'state',
      settings: {
        defaultNamespace: config.get<string>('defaultNamespace') || '',
        defaultImage: config.get<string>('defaultImage') || '',
      },
      servers,
    });
  }

  private signingIn?: AbortController;
  private pasteCode?: (code: string) => void;

  private async inspect(serverUrl: string): Promise<void> {
    try {
      const seen = await inspectForTrust(serverUrl);
      this.view?.webview.postMessage({ type: 'certificate', serverUrl, view: seen });
    } catch (err) {
      this.view?.webview.postMessage({ type: 'trustResult', success: false, message: describeError(err) });
    }
  }

  private async trustServer(serverUrl: string): Promise<void> {
    try {
      const { caCertPath } = await trustFor(serverUrl, undefined, true, this.certDir);
      await setServerCaCertPath(new URL(serverUrl).host, caCertPath ?? '');
      await this.sendState();
      this.treeProvider.refresh();
      this.view?.webview.postMessage({ type: 'trustResult', success: true, message: `Trusting ${new URL(serverUrl).host}'s certificate${caCertPath ? '' : ' (this machine already did)'}` });
    } catch (err) {
      this.view?.webview.postMessage({ type: 'trustResult', success: false, message: describeError(err) });
    }
  }

  private async login(serverUrl: string, scope?: 'all' | 'agents', trust?: boolean): Promise<void> {
    this.signingIn?.abort();
    const signingIn = new AbortController();
    this.signingIn = signingIn;
    const pasted = new Promise<string>((resolve) => { this.pasteCode = resolve; });
    const target = normalizeServerUrl(serverUrl);
    if (!target) {
      this.view?.webview.postMessage({ type: 'loginResult', success: false, message: 'Enter a server URL' });
      return;
    }
    try {
      const existing = await findCredential(target);
      const trusted = await trustFor(target, existing, trust === true, this.certDir);
      if (trusted.untrusted) {
        this.view?.webview.postMessage({ type: 'loginResult', success: false, untrusted: trusted.untrusted, serverUrl: target, scope });
        return;
      }
      const cred = await signIn(target, {
        scope,
        signal: signingIn.signal,
        pasted,
        insecure: existing?.insecure,
        caCertPath: trusted.caCertPath ?? existing?.caCertPath,
        open: async (url) => { await vscode.env.openExternal(vscode.Uri.parse(url)); },
        // asExternalUri tunnels the remote's localhost even when called from the UI side: only a remote host may use it
        externalize: isRunningRemotely() ? async (url) => (await vscode.env.asExternalUri(vscode.Uri.parse(url))).toString(true) : undefined,
      });
      const all = await getAllCredentials();
      const at = all.findIndex((c) => c.server === cred.server && c.id === cred.id);
      if (at >= 0) await updateCredential(at, { ...all[at], ...cred });
      else await addCredential(cred);
      info(`Signed in to ${cred.server} as ${cred.id}`);
      await this.sendState();
      this.treeProvider.refresh();
      this.view?.webview.postMessage({
        type: 'loginResult',
        success: true,
        message: `Connected to ${cred.server} as ${cred.id}${cred.agent ? ` (agent ${cred.agent})` : ''}`,
      });
    } catch (err) {
      if (this.signingIn !== signingIn) return;
      const message = describeError(err);
      logError(`Sign-in to ${target} failed`, err);
      this.view?.webview.postMessage({ type: 'loginResult', success: false, message });
    }
  }

  private async testServer(serverUrl: string): Promise<void> {
    const cred = await findCredential(serverUrl);
    if (!cred) {
      this.view?.webview.postMessage({
        type: 'testResult',
        serverUrl,
        success: false,
        message: 'No matching credential found',
      });
      return;
    }

    try {
      const zt = await reachZipTies(serverUrl, cred, { fresh: true });
      const me = zt.client && zt.state !== 'broken' ? await zt.client.whoami() : undefined;
      const ztLine = me
        ? `zip-ties${zt.state === 'embedded' ? ` at ${new URL(zt.client!.baseUrl).pathname}` : ''} as ${me.display_name || me.id}`
        : zt.state === 'broken' ? `zip-ties unavailable: ${zt.reason}` : zt.state === 'off' ? 'zip-ties off' : 'no zip-ties found';
      if (me) {
        info(`Test ${serverUrl}: OK, ${ztLine}`);
        this.view?.webview.postMessage({ type: 'testResult', serverUrl, success: true, message: `Connected to ${ztLine}` });
        return;
      }
      const client = new DevPodListClient(serverUrl, cred);
      const ns = vscode.workspace.getConfiguration('patapscoRemote').get<string>('defaultNamespace');
      const pods = await client.list(ns || undefined);
      info(`Test ${serverUrl}: OK, ${pods.length} pods, ${ztLine}`);
      this.view?.webview.postMessage({
        type: 'testResult',
        serverUrl,
        success: true,
        message: `Connected! ${pods.length} pod${pods.length === 1 ? '' : 's'} · ${ztLine}`,
      });
    } catch (err) {
      // describeError, not err.message: a TLS failure otherwise reports the
      // useless "fetch failed" instead of naming the certificate problem the
      // checkbox below it exists to solve.
      const msg = describeError(err);
      logError(`Test ${serverUrl} failed`, err);
      this.view?.webview.postMessage({
        type: 'testResult',
        serverUrl,
        success: false,
        message: msg,
      });
    }
  }
}
