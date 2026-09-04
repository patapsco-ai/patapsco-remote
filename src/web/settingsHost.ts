import { DevPodListClient } from '../api.js';
import type { Credential } from '../core/credentials/store.js';
import { describeError } from '../http.js';
import { debug, error as logError, info } from '../log.js';
import type { WebContext } from './config.js';

export interface SettingsInbound {
  type: string;
  key?: string;
  value?: string;
  index?: number;
  credential?: Credential;
  lines?: string;
  serverUrl?: string;
  insecure?: boolean;
  caCertPath?: string;
}

type Outbound = Record<string, unknown>;

export class WebSettingsHost {
  private clients = new Set<(e: Outbound) => void>();

  constructor(private readonly ctx: WebContext) {}

  attach(send: (e: Outbound) => void): () => void {
    this.clients.add(send);
    return () => { this.clients.delete(send); };
  }

  private broadcast(e: Outbound): void {
    for (const send of this.clients) {
      try { send(e); } catch (err) { debug(`dropping a closed settings client: ${String(err)}`); }
    }
  }

  async handle(msg: SettingsInbound): Promise<void> {
    switch (msg.type) {
      case 'getState':
        await this.sendState();
        return;
      case 'updateSetting':
        if (msg.key) await this.ctx.settings.set(msg.key, msg.value);
        await this.sendState();
        return;
      case 'addCredential':
        if (msg.credential) {
          info(`adding credential ${msg.credential.id}@${msg.credential.server}`);
          await this.ctx.credentials.add(msg.credential);
        }
        await this.sendState();
        return;
      case 'updateCredential':
        if (msg.credential && typeof msg.index === 'number') {
          await this.ctx.credentials.update(msg.index, msg.credential);
        }
        await this.sendState();
        return;
      case 'deleteCredential':
        if (typeof msg.index === 'number') await this.ctx.credentials.delete(msg.index);
        await this.sendState();
        return;
      case 'importCredentials': {
        const added = await this.ctx.credentials.import(msg.lines || '');
        info(`imported ${added} credential(s)`);
        this.broadcast({ type: 'importResult', added });
        await this.sendState();
        return;
      }
      case 'setServerInsecure':
        if (msg.serverUrl) await this.ctx.credentials.setInsecure(msg.serverUrl, !!msg.insecure);
        await this.sendState();
        return;
      case 'setServerCaCertPath':
        if (msg.serverUrl) await this.ctx.credentials.setCaCertPath(msg.serverUrl, msg.caCertPath || '');
        await this.sendState();
        return;
      case 'testServer':
        if (msg.serverUrl) await this.testServer(msg.serverUrl);
        return;
      default:
        debug(`settingsHost: unknown message type ${msg.type}`);
    }
  }

  async sendState(): Promise<void> {
    const settings = await this.ctx.settings.all();
    const credentials = await this.ctx.credentials.getAll();

    const byHost = new Map<string, { scheme: string; insecure: boolean; caCertPath: string; creds: Array<{ id: string; token: string; index: number }> }>();
    credentials.forEach((c, i) => {
      const existing = byHost.get(c.server);
      if (existing) {
        existing.creds.push({ id: c.id, token: c.token, index: i });
        existing.insecure = existing.insecure || c.insecure === true;
        existing.caCertPath = existing.caCertPath || c.caCertPath || '';
        return;
      }
      byHost.set(c.server, {
        scheme: c.scheme,
        insecure: c.insecure === true,
        caCertPath: c.caCertPath || '',
        creds: [{ id: c.id, token: c.token, index: i }],
      });
    });

    this.broadcast({
      type: 'state',
      settings: {
        defaultNamespace: settings.defaultNamespace,
        defaultImage: settings.defaultImage,
      },
      servers: [...byHost.entries()].map(([host, v]) => ({
        host, scheme: v.scheme, insecure: v.insecure, caCertPath: v.caCertPath, credentials: v.creds,
      })),
    });
  }

  private async testServer(serverUrl: string): Promise<void> {
    const cred = await this.ctx.credentials.getForServer(serverUrl);
    if (!cred) {
      this.broadcast({ type: 'testResult', serverUrl, success: false, message: 'No matching credential found' });
      return;
    }
    try {
      const settings = await this.ctx.settings.all();
      const pods = await new DevPodListClient(serverUrl, cred).list(settings.defaultNamespace || undefined);
      info(`test ${serverUrl}: OK, ${pods.length} pods`);
      this.broadcast({
        type: 'testResult', serverUrl, success: true,
        message: `Connected! ${pods.length} pod${pods.length === 1 ? '' : 's'}`,
      });
    } catch (err) {
      const message = describeError(err);
      logError(`test ${serverUrl} failed`, err);
      this.broadcast({ type: 'testResult', serverUrl, success: false, message });
    }
  }
}
