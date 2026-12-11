import * as os from 'node:os';
import * as path from 'node:path';
import { hostTarget } from '../core/backend/binary.js';
import { HostClient } from '../core/backend/hostClient.js';
import { loadCaCerts } from '../http.js';
import { debug, info, warn } from '../log.js';
import { readManifest, resolveBinary } from '../node/backend/binaries.js';
import { openHostSocket } from '../node/backend/hostSocket.js';
import { ensureHost } from '../node/backend/launcher.js';
import type { WebContext } from './config.js';

export interface Inbound {
  type: string;
  [key: string]: unknown;
}

type Out = Record<string, unknown>;

export interface RelayHostOptions {
    bin?: string;
  rootDir: string;
  configRoot: string;
}

const log = { debug, info, warn, error: (m: string) => warn(m) };

function stoppedState(why: string): Out {
  return {
    selected: null, selectedKey: null, sub: '', status: { kind: 'unreachable', detail: `zip-ties-client is not running: ${why}` },
    protocol: 'acp', commands: [], agents: [], sessions: [], sessionId: null, workspaceCwds: [], localAvailable: false,
    localAttached: false, workspaceOffer: null, tabs: [], localFolder: '', bypass: {}, messages: [], moreBefore: false,
    loadingEarlier: false, streaming: false, stopping: false, streamingSessionId: null, readOnly: true, reconnecting: false,
    banner: null, clients: [], clientId: null, capabilities: null, me: null, groupWork: true, agentInfo: null, usage: null,
    queue: [], asks: [], surfaces: { artifacts: false, terminal: false }, quietSeconds: null,
  };
}

export class WebChatSession {
  private host?: HostClient;
  private starting?: Promise<HostClient | undefined>;
  private problem?: string;
  private readonly panels = new Map<string, (out: Out) => void>();
  private n = 0;

  constructor(private readonly ctx: WebContext, private readonly opts: RelayHostOptions) {}

  start(): Promise<HostClient | undefined> {
    return (this.starting ??= this.boot());
  }

    attach(send: (out: Out) => void): { handle(msg: Inbound): Promise<void>; detach(): void } {
    const id = `web-${process.pid}-${++this.n}`;
    const post = (out: Out): void => {
      try { send(out); } catch (err) { debug(`dropping a closed client: ${String(err)}`); }
    };
    this.panels.set(id, post);
    void this.start().then((host) => (host?.ready ? this.attachPanel(host, id) : undefined));
    return {
      handle: async (msg) => {
        const host = await this.start();
        if (!host) { post({ type: 'state', state: stoppedState(this.problem ?? 'it did not start') }); return; }
        await host.request('chat/message', { panel: id, msg });
      },
      detach: () => {
        this.panels.delete(id);
        void this.host?.request('chat/detach', { panel: id }).catch(() => undefined);
      },
    };
  }

    credentialsChanged(): void {
    if (this.host?.ready) void this.pushServers(this.host).catch((err: unknown) => warn(`servers/set: ${String(err)}`));
  }

  dispose(): void {
    this.host?.close();
    this.host = undefined;
    this.panels.clear();
    info('chat session disposed');
  }

  private async attachPanel(host: HostClient, id: string): Promise<void> {
    await host.request('chat/attach', { panel: id });
    await host.request('chat/message', { panel: id, msg: { type: 'resync' } });
  }

  private async binary(): Promise<string> {
    const explicit = this.opts.bin || process.env.ZTC_BIN;
    if (explicit) return explicit;
    const target = hostTarget(process.platform, process.arch);
    if (!target) throw new Error(`zip-ties-client has no build for ${process.platform}-${process.arch}`);
    return resolveBinary(target, {
      manifest: await readManifest(path.join(this.opts.rootDir, 'bin', 'manifest.json')),
      cacheDir: path.join(this.opts.configRoot, 'bin'),
      pull: true,
    });
  }

  private async boot(): Promise<HostClient | undefined> {
    try {
      const bin = await this.binary();
      const host = new HostClient({
        dial: async () => {
          const st = await ensureHost(bin, info);
          return { socket: await openHostSocket(`ws://127.0.0.1:${st.port}/host`), token: st.token };
        },
        hello: () => ({ window: 'web-relay', client: { name: 'web', version: 'relay' }, folders: [], remote: { name: 'local', hostname: os.hostname() } }),
        log,
        onReady: async () => {
          await this.pushServers(host);
          await this.pushPolicy(host);
          for (const id of this.panels.keys()) await this.attachPanel(host, id).catch((err: unknown) => warn(`chat/attach: ${String(err)}`));
        },
      });
      host.on('chat/out', (p) => {
        const { panel, out } = (p ?? {}) as { panel?: string; out?: Out };
        if (panel && out) this.panels.get(panel)?.(out);
      });
      this.answerUi(host);
      this.host = host;
      await host.start();
      info(`zip-ties-client host ${host.info?.version ?? '?'} (pid ${host.info?.pid ?? '?'}) serves the relay`);
      return host;
    } catch (err) {
      this.problem = err instanceof Error ? err.message : String(err);
      warn(`zip-ties-client host: ${this.problem}`);
      this.host?.close();
      this.host = undefined;
      return undefined;
    }
  }

    private answerUi(host: HostClient): void {
    host.handle('ui/permission', () => ({ optionId: null }));
    host.handle('ui/consent', () => ({ allowed: false, policy: { bypass: {}, grants: {}, window: [] } }));
    host.handle('ui/confirm', () => ({ ok: true }));
    host.handle('ui/readOpen', () => ({ text: null }));
    host.handle('ui/notify', (p) => { warn(String((p as { message?: string })?.message ?? '')); return {}; });
    for (const quiet of ['ui/openText', 'ui/openExternal', 'ui/open', 'ui/workspace', 'ui/reveal', 'ui/state', 'ui/setBypass', 'ui/setShared']) {
      host.handle(quiet, () => ({}));
    }
  }

  private async pushServers(host: HostClient): Promise<void> {
    const servers = [];
    for (const url of await this.ctx.credentials.serverUrls()) {
      const cred = await this.ctx.credentials.getForServer(url);
      if (!cred) continue;
      const caPem = cred.caCertPath ? (await loadCaCerts(cred.caCertPath).catch(() => [])).join('\n') || undefined : undefined;
      servers.push({ url, host: cred.server, id: cred.id, token: cred.token, insecure: !!cred.insecure, caPem, ztPath: cred.ztPath, agent: cred.agent });
    }
    await host.request('servers/set', { servers });
  }

  private async pushPolicy(host: HostClient): Promise<void> {
    const settings = await this.ctx.settings.all();
    await host.request('policy/set', {
      permissionPolicy: settings.chatAcpPermissionPolicy === 'deny' ? 'deny' : 'allow_once',
      editorAccess: 'off',
      acpCwd: settings.chatAcpCwd || undefined,
      shared: {},
      detached: [],
      consent: { bypass: {}, grants: {}, window: [] },
    });
  }
}
