import { randomUUID } from 'node:crypto';
import type { PermissionPolicy } from '../core/acp/client.js';
import type { AvailableCommand } from '../core/acp/protocol.js';
import type { Attachment, PanelMessage } from '../core/chat/types.js';
import { debug, info, warn } from '../log.js';
import type { WebContext } from './config.js';
import { reachZipTies } from '../zipties/resolve.js';
import { deploymentsOf } from '../zipties/feed.js';
import { AskQueue } from '../zipties/asks.js';
import { ZtChatController } from '../zipties/controller.js';
import type { ZtDeployment } from '../zipties/api.js';

const RELAY_WINDOW = randomUUID();

interface ResolvedAgent {
  dep: ZtDeployment;
  serverUrl: string;
  serverHost: string;
}

type Outbound =
  | { type: 'state'; state: Record<string, unknown> }
  | { type: 'patch'; sessionId?: string; message: PanelMessage };

export interface Inbound {
  type: string;
  text?: string;
  id?: string;
  title?: string;
  attachments?: Attachment[];
  answer?: { action?: string; content?: Record<string, unknown> };
}

const agentKey = (a: ResolvedAgent): string => `${a.serverHost}/zt/${a.dep.id}`;
const canChat = (a: ResolvedAgent): boolean => a.dep.status === 'ready' || a.dep.status === 'degraded';

export class WebChatSession {
  private selected?: ResolvedAgent;
  private candidates: ResolvedAgent[] = [];
  private zt?: ZtChatController;
  private readonly asks = new AskQueue(() => this.emitState());
  private clients = new Set<(e: Outbound) => void>();

  constructor(private readonly ctx: WebContext) {}

  attach(send: (e: Outbound) => void): () => void {
    this.clients.add(send);
    return () => { this.clients.delete(send); };
  }

  private broadcast(e: Outbound): void {
    for (const send of this.clients) {
      try { send(e); } catch (err) { debug(`dropping a closed client: ${String(err)}`); }
    }
  }

  private emitState(): void {
    this.broadcast({ type: 'state', state: this.snapshot() });
  }

  private snapshot(): Record<string, unknown> {
    const zt = this.zt?.snapshot();
    return {
      selected: this.selected?.dep.name ?? null,
      selectedKey: this.selected ? agentKey(this.selected) : null,
      sub: this.selected ? `${this.selected.dep.entry_id} @ ${this.selected.serverHost}` : '',
      status: zt?.status ?? { kind: this.selected ? 'pending' : 'probing' },
      protocol: 'acp',
      commands: zt?.commands ?? [],
      agents: this.candidates.map((c) => ({
        key: agentKey(c), name: c.dep.name, namespace: c.dep.entry_id, serverHost: c.serverHost,
        chat: canChat(c), phase: c.dep.status,
      })),
      sessions: zt?.sessions ?? [],
      sessionId: zt?.sessionId ?? null,
      workspaceCwds: [],
      localAvailable: false,
      bypass: {},
      messages: zt?.messages ?? [],
      streaming: zt?.streaming ?? false,
      stopping: zt?.stopping ?? false,
      streamingSessionId: zt?.streamingSessionId ?? null,
      readOnly: zt?.readOnly ?? false,
      reconnecting: zt?.reconnecting ?? false,
      banner: zt?.banner ?? null,
      clients: zt?.clients ?? [],
      clientId: zt?.clientId ?? null,
      capabilities: zt?.capabilities ?? null,
      me: zt?.me ?? null,
      groupWork: zt?.groupWork ?? true,
      agentInfo: zt?.agentInfo ?? null,
      usage: zt?.usage ?? null,
      asks: this.asks.list(),
      surfaces: { artifacts: false, terminal: false },
      quietSeconds: null,
    };
  }

  async handle(msg: Inbound): Promise<void> {
    switch (msg.type) {
      case 'ready':
        if (!this.candidates.length) await this.refreshAgents();
        else this.emitState();
        return;
      case 'refreshAgents':
      case 'switchAgent':
        await this.refreshAgents();
        return;
      case 'chooseAgent': {
        const a = this.candidates.find((c) => agentKey(c) === msg.id);
        if (a) await this.select(a);
        return;
      }
      case 'newChat': this.zt?.startNew(); return;
      case 'switchSession': if (msg.id) await this.zt?.openSession(msg.id); return;
      case 'syncSessions': await this.zt?.refreshSessions(); return;
      case 'renameSession': if (msg.id) await this.zt?.rename(msg.id, (msg.title || '').trim()); return;
      case 'deleteSession': if (msg.id) await this.zt?.trash(msg.id).catch((err: unknown) => warn(`trash failed: ${String(err)}`)); return;
      case 'stop': this.zt?.stop(); return;
      case 'answerAsk': this.asks.answer(msg.id, msg.answer); return;
      case 'revokeEditor': await this.zt?.revokeEditor().catch((err: unknown) => warn(`revoke failed: ${String(err)}`)); return;
      case 'send': {
        const text = (msg.text || '').trim();
        if (!text && !(msg.attachments && msg.attachments.length)) return;
        await this.zt?.send(text, msg.attachments || []).catch((err: unknown) => warn(`send failed: ${String(err)}`));
        return;
      }
      default:
        warn(`chatHost: unknown message type ${msg.type}`);
    }
  }

  private agentsTimer?: ReturnType<typeof setTimeout>;
  private readonly agentsChanged = (): void => {
    clearTimeout(this.agentsTimer);
    this.agentsTimer = setTimeout(() => { void this.refreshAgents(); }, 200);
  };

  async refreshAgents(): Promise<void> {
    const all: ResolvedAgent[] = [];
    for (const serverUrl of await this.ctx.credentials.serverUrls()) {
      const cred = await this.ctx.credentials.getForServer(serverUrl);
      if (!cred) continue;
      const host = new URL(serverUrl).host;
      const previous = this.candidates.filter((c) => c.serverHost === host);  // kept while the server does not answer
      try {
        const zt = await reachZipTies(serverUrl, cred);
        if (!zt.client) { all.push(...previous); continue; }
        for (const dep of await deploymentsOf(zt.client, this.agentsChanged)) all.push({ dep, serverUrl, serverHost: host });
      } catch (err) {
        warn(`listing agents on ${host} failed: ${err instanceof Error ? err.message : String(err)}`);
        all.push(...previous);
      }
    }
    this.candidates = all;
    if (this.selected) {
      const key = agentKey(this.selected);
      const still = all.find((a) => agentKey(a) === key);
      if (still) { this.selected = still; this.emitState(); return; }
      this.selected = undefined;
    }
    const chatable = all.filter(canChat);
    if (chatable.length === 1) { await this.select(chatable[0]); return; }
    this.emitState();
  }

  private async select(a: ResolvedAgent): Promise<void> {
    if (!canChat(a)) { warn(`${a.dep.name} is ${a.dep.status}, not chat-capable yet`); return; }
    const { client, reason } = await reachZipTies(a.serverUrl, await this.ctx.credentials.getForServer(a.serverUrl));
    if (!client) { warn(`zip-ties is not reachable on ${a.serverHost}${reason ? `: ${reason}` : ''}`); return; }
    this.zt?.dispose();
    this.selected = a;
    const settings = await this.ctx.settings.all();
    this.zt = new ZtChatController(client, a.dep, () => ({
      cwd: settings.chatAcpCwd || '/workspace',
      permissionPolicy: (settings.chatAcpPermissionPolicy === 'deny' ? 'deny' : 'allow_once') as PermissionPolicy,
      windowId: RELAY_WINDOW,
      askElicitation: (req, _rid, gone) => this.asks.ask(a.dep.name, req, gone),
    }), {
      onState: () => this.emitState(),
      onPatch: (sid, m) => this.broadcast({ type: 'patch', sessionId: sid, message: m }),
      onCommands: (commands: AvailableCommand[]) => { void commands; this.emitState(); },
    });
    info(`chat with ${a.dep.name} on ${a.serverHost}`);
    this.emitState();
  }

  dispose(): void {
    this.zt?.dispose();
    this.zt = undefined;
    this.candidates = [];
    info('chat session disposed');
  }
}
