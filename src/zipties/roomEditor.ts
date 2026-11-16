import { AcpClient } from '../core/acp/client.js';
import type { LocalAccess } from '../core/acp/localAccess.js';
import { debug } from '../log.js';
import type { ZipTiesClient } from './api.js';
import { connectZtWs, type ZtTransport } from './wsTransport.js';

export interface RoomEditorEntry {
  id: string;
  name: string;
  workspace?: string | null;
  person?: { id?: string; name?: string } | null;
  verbs?: string[];
}

export interface RoomEditorEnv {
  cwd: string;
  windowId?: string;
  /** Undefined: only hear who lends the room an editor. */
  localAccess?: LocalAccess;
}

/** A file the gateway asks this window for goes up by HTTP through the same API client (zip-ties 16 §10). */
export function withUploads(access: LocalAccess | undefined, api: Pick<ZipTiesClient, 'putFile'>): LocalAccess | undefined {
  return access && { ...access, upload: (p, h, b) => api.putFile(p, h, b) };
}

const RETRY_MIN_MS = 1000;
const RETRY_MAX_MS = 30_000;
/** A gateway that lends editors to rooms sends the roster at once; an older one would stream the whole room here. */
const ROSTER_WAIT_MS = 3000;

/** zip-ties 22 §22: this window lends its folder to a huddle's agents over the room's ACP endpoint (`?editor=1`). */
export class RoomEditorLink {
  private transport?: ZtTransport;
  private timer?: ReturnType<typeof setTimeout>;
  private backoff = RETRY_MIN_MS;
  private disposed = false;
  clients: RoomEditorEntry[] = [];
  /** Undefined until the gateway answers; false: it cannot lend editors to rooms. */
  supported?: boolean;

  constructor(
    private readonly api: ZipTiesClient,
    private readonly groupId: string,
    private readonly env: () => RoomEditorEnv,
    private readonly onClients: (clients: RoomEditorEntry[]) => void,
  ) {}

  start(): void {
    void this.connect();
  }

  /** Reconnect with the current env (sharing switched on or off). */
  restart(): void {
    const t = this.transport;
    this.transport = undefined;
    t?.close();
    clearTimeout(this.timer);
    void this.connect();
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.transport?.close();
    this.transport = undefined;
  }

  private schedule(): void {
    if (this.disposed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.connect(), this.backoff);
    this.backoff = Math.min(this.backoff * 2, RETRY_MAX_MS);
  }

  private async connect(): Promise<void> {
    if (this.disposed || this.supported === false) return;
    const env = this.env();
    let transport: ZtTransport;
    try {
      const sock = await this.api.socket(`/groups/${encodeURIComponent(this.groupId)}/acp?editor=1`);
      transport = await connectZtWs(sock.url, { headers: sock.headers, tls: sock.tls });
    } catch (err) {
      debug(`huddle ${this.groupId}: editor link failed: ${err instanceof Error ? err.message : String(err)}`);
      this.schedule();
      return;
    }
    if (this.disposed) { transport.close(); return; }
    this.transport = transport;
    transport.onClose(() => {
      if (this.transport !== transport) return;
      this.transport = undefined;
      if (transport.closeInfo()?.reason === 'replaced') return;
      this.schedule();
    });
    let rostered: () => void = () => {};
    const roster = new Promise<void>((res) => { rostered = res; });
    const client = new AcpClient({
      transport,
      cwd: env.cwd,
      permissionPolicy: 'deny',
      localAccess: withUploads(env.localAccess, this.api),
      windowId: env.windowId,
      notifications: {
        '_zipties/session': () => {},
        '_zipties/clients': (p) => {
          this.supported = true;
          rostered();
          this.clients = ((p as { clients?: RoomEditorEntry[] })?.clients ?? []).slice();
          this.onClients(this.clients);
        },
      },
    });
    try {
      await client.initialize();
      await client.newSession();
      const answered = await Promise.race([roster.then(() => true), new Promise<boolean>((res) => setTimeout(() => res(false), ROSTER_WAIT_MS))]);
      if (!answered) {
        this.supported = false;
        this.transport = undefined;
        transport.close();
        this.onClients([]);
        return;
      }
      this.backoff = RETRY_MIN_MS;
    } catch (err) {
      debug(`huddle ${this.groupId}: editor link refused: ${err instanceof Error ? err.message : String(err)}`);
      transport.close();
    }
  }
}
