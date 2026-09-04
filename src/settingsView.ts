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
} from './credentials.js';
import { DevPodListClient } from './api.js';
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

        case 'testServer':
          info(`Testing connection to ${msg.serverUrl}`);
          await this.testServer(msg.serverUrl);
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

    // Group credentials by server. `insecure` is stored per credential but is a
    // property of the host, so it ORs across the group.
    const serverMap = new Map<string, { scheme: string; insecure: boolean; caCertPath: string; creds: { id: string; token: string; index: number }[] }>();
    credentials.forEach((c, i) => {
      const existing = serverMap.get(c.server);
      if (existing) {
        existing.creds.push({ id: c.id, token: c.token, index: i });
        existing.insecure = existing.insecure || c.insecure === true;
        existing.caCertPath = existing.caCertPath || c.caCertPath || '';
      } else {
        serverMap.set(c.server, {
          scheme: c.scheme,
          insecure: c.insecure === true,
          caCertPath: c.caCertPath || '',
          creds: [{ id: c.id, token: c.token, index: i }],
        });
      }
    });

    const servers = Array.from(serverMap.entries()).map(([host, { scheme, insecure, caCertPath, creds }]) => ({
      host,
      scheme,
      insecure,
      caCertPath,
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
      const client = new DevPodListClient(serverUrl, cred);
      const ns = vscode.workspace.getConfiguration('patapscoRemote').get<string>('defaultNamespace');
      const pods = await client.list(ns || undefined);
      info(`Test ${serverUrl}: OK, ${pods.length} pods`);
      this.view?.webview.postMessage({
        type: 'testResult',
        serverUrl,
        success: true,
        message: `Connected! ${pods.length} pod${pods.length === 1 ? '' : 's'}`,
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
