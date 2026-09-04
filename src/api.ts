import type { Credential } from './credentials.js';
import { httpFetch, tlsOptionsFor, type HttpInit, type HttpResponse, type TlsOptions } from './http.js';
import { info, warn, error as logError, debug } from './log.js';

export type WsTlsOptions = TlsOptions & { headers: Record<string, string> };
import type { WritabilityResult } from './core/install/installTarget.js';
import type { RemotePlatform } from './core/install/serverTarget.js';

export interface ProbeOutcome {
  results: WritabilityResult[];
  platform?: RemotePlatform;
}

export type TunnelKind = 'devpod' | 'workspace' | 'agent';
export type TunnelClass = 'vscode-remote' | 'port-forward' | 'pty';
export interface TunnelTarget {
  kind: TunnelKind;
  namespace: string;
  name: string;
}

export interface ChildPod {
  name: string;
  phase: string;
  pod_ip?: string;
  role?: string;
}

export interface DevPod {
  name: string;
  namespace: string;
  phase: string;
  pod_ip?: string;
  owner?: string;
  auth_key_id?: string;
  runtime_mode?: string;
  node_count?: number;
  gpus_per_node?: number;
  child_pods?: ChildPod[];
}

export interface AgentWorkspace {
  name: string;
  session_id: string;
  namespace?: string;
  phase?: string;
  status?: string;
  image?: string;
  runtime?: string;
  token_id?: string;
  createdBy?: string;
  createdByDisplayName?: string;
}

export interface AgentDeployment {
  name: string;
  namespace: string;
  id?: string;
  phase?: string;
  status?: string;
  runtime?: string;
  terminal_enabled?: boolean;
  terminal_disabled_reason?: string;
  gateway_url?: string;
  workspace_name?: string;
  workspace_namespace?: string;
  session_id?: string;
  session_name?: string;
  createdBy?: string;
  createdByDisplayName?: string;
  acp?: {
    protocol_version?: number;
    transports?: string[];
  };
}

export type {
  PanelMessage,
  ToolCallView,
  TrailEntry,
  TrailGroup,
} from './core/chat/types.js';

export interface CreateDevPodRequest {
  name?: string;
  namespace?: string;
  image?: string;
  gpu_count?: number;
  token_id?: string;
}

export interface CreateDevPodResponse {
  name: string;
  namespace: string;
  status: string;
  connect_url: string;
}

export interface UploadVSCodeServerResponse {
  name: string;
  namespace: string;
  commit?: string;
  status: string;
}

interface CreateVSCodeServerUploadSessionResponse {
  name: string;
  namespace: string;
  commit?: string;
  token: string;
  upload_path: string;
  expires_at: number;
}

abstract class BaseApiClient {
  constructor(
    protected readonly serverUrl: string,
    protected readonly credential: Credential
  ) {}

  protected get baseUrl(): string {
    return this.serverUrl.replace(/\/+$/, '');
  }

  protected headers(contentType: string | null = 'application/json'): Record<string, string> {
    const h: Record<string, string> = {
      Authorization: `Bearer ${this.credential.token}`,
      'X-PatapscoAI-Token': this.credential.token,
    };
    if (contentType) h['Content-Type'] = contentType;
    return h;
  }

  protected sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  protected fetch(url: string, init: HttpInit = {}): Promise<HttpResponse> {
    return httpFetch(url, {
      ...init,
      insecure: this.credential.insecure,
      caCertPath: this.credential.caCertPath,
    });
  }

  async wsOptions(): Promise<WsTlsOptions> {
    return {
      headers: this.wsAuthHeaders(),
      ...(await tlsOptionsFor(this.credential)),
    };
  }

  protected toAbsoluteUrl(pathOrUrl: string): string {
    if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
    if (pathOrUrl.startsWith('/')) return `${this.baseUrl}${pathOrUrl}`;
    return `${this.baseUrl}/${pathOrUrl}`;
  }

  protected abstract tunnelTarget(): TunnelTarget;

  wsAuthHeaders(): Record<string, string> {
    return this.headers(null);
  }

  connectUrl(): string {
    return `${this.baseUrl.replace(/^http/, 'ws')}/api/v1/remote-dev/tunnels/connect`;
  }

  portForwardUrl(port: number): string {
    return `${this.connectUrl()}?port=${port}`;
  }

  async mintOTP(tunnelClass: string, commit?: string, base?: string, maxRetries = 3): Promise<string> {
    const target = this.tunnelTarget();
    const url = `${this.baseUrl}/api/v1/remote-dev/tunnels/otp`;
    const body = JSON.stringify({
      kind: target.kind,
      namespace: target.namespace,
      name: target.name,
      class: tunnelClass,
      ...(commit ? { commit } : {}),
      ...(base ? { base } : {}),
    });
    const attempt = async (retryCount: number, delayMs: number): Promise<string> => {
      debug(`POST ${url} {kind:${target.kind}, class:${tunnelClass}} (attempt ${retryCount + 1})`);
      try {
        const resp = await this.fetch(url, { method: 'POST', headers: this.headers(), body });
        if (!resp.ok) {
          if ((resp.status === 401 || resp.status === 403) && retryCount < maxRetries) {
            warn(`OTP mint failed (${resp.status}), retrying in ${delayMs}ms...`);
            await this.sleep(delayMs);
            return attempt(retryCount + 1, Math.min(delayMs * 2, 10000));
          }
          const errBody = await resp.json().catch(() => ({}));
          const msg = (errBody as { error?: string }).error || `Failed to mint OTP: ${resp.status}`;
          logError(`POST ${url} → ${resp.status}`, new Error(msg));
          throw new Error(msg);
        }
        const data = (await resp.json()) as { token: string; expires_in: number };
        info(`Minted OTP (kind=${target.kind}, class=${tunnelClass}), expires in ${data.expires_in}s`);
        return data.token;
      } catch (err) {
        if (retryCount < maxRetries) {
          warn(`OTP mint network error, retrying in ${delayMs}ms: ${err}`);
          await this.sleep(delayMs);
          return attempt(retryCount + 1, Math.min(delayMs * 2, 10000));
        }
        throw err;
      }
    };
    return attempt(0, 100);
  }

  clearCachedOTP(): void { /* no-op */ }

  async probeWritable(paths: string[]): Promise<ProbeOutcome | null> {
    const target = this.tunnelTarget();
    const url = `${this.baseUrl}/api/v1/remote-dev/tunnels/probe`;
    const body = JSON.stringify({ kind: target.kind, namespace: target.namespace, name: target.name, paths });
    debug(`POST ${url} {kind:${target.kind}, paths:${paths.length}}`);
    let resp: HttpResponse;
    try {
      resp = await this.fetch(url, { method: 'POST', headers: this.headers(), body });
    } catch (err) {
      warn(`tunnels/probe network error; using server-default base: ${err}`);
      return null;
    }
    if (resp.status === 404 || resp.status === 501) {
      debug(`tunnels/probe unsupported (${resp.status}); using server-default base`);
      return null;
    }
    if (!resp.ok) {
      warn(`tunnels/probe failed (${resp.status}); using server-default base`);
      return null;
    }
    const data = (await resp.json().catch(() => null)) as
      { results?: WritabilityResult[]; platform?: RemotePlatform } | null;
    if (!data || !Array.isArray(data.results)) {
      warn('tunnels/probe returned no results; using server-default base');
      return null;
    }
    const plat = data.platform;
    info(
      `tunnels/probe: ${data.results.filter((r) => r.writable).length}/${data.results.length} dirs writable`
      + (plat ? `, remote is ${plat.os || '?'}/${plat.arch || '?'}${plat.libc ? ` (${plat.libc})` : ''}` : ''),
    );
    return { results: data.results, platform: plat };
  }
}

interface VSCodeRemoteSurface {
  probeWritable(paths: string[]): Promise<ProbeOutcome | null>;
  checkVSCodeServer(commit: string, base?: string): Promise<boolean>;
  uploadVSCodeServer(archive: Uint8Array, commit?: string, base?: string): Promise<UploadVSCodeServerResponse>;
  connectUrl(): string;
  portForwardUrl(port: number): string;
}

export class DevPodClient extends BaseApiClient implements VSCodeRemoteSurface {
  constructor(serverUrl: string, credential: Credential, private readonly podName: string, private readonly namespace: string) {
    super(serverUrl, credential);
  }

  protected tunnelTarget(): TunnelTarget {
    return { kind: 'devpod', namespace: this.namespace, name: this.podName };
  }

  async checkVSCodeServer(commit: string, base?: string): Promise<boolean> {
    let url = `${this.baseUrl}/api/v1/remote-dev/${encodeURIComponent(this.podName)}/vscode-server/status?namespace=${encodeURIComponent(this.namespace)}&commit=${encodeURIComponent(commit)}`;
    if (base) url += `&base=${encodeURIComponent(base)}`;
    debug(`GET ${url}`);
    try {
      const resp = await this.fetch(url, { headers: this.headers() });
      if (!resp.ok) return false;
      const data = (await resp.json()) as { installed: boolean };
      return data.installed === true;
    } catch {
      return false;
    }
  }

  async uploadVSCodeServer(archive: Uint8Array, commit?: string, base?: string): Promise<UploadVSCodeServerResponse> {
    const sessionUrl = `${this.baseUrl}/api/v1/remote-dev/${encodeURIComponent(this.podName)}/vscode-server/upload-session?namespace=${encodeURIComponent(this.namespace)}`;
    return uploadVSCodeServerViaSession(this.toAbsoluteUrl.bind(this), this.headers.bind(this), this.fetch.bind(this), sessionUrl, this.podName, this.namespace, archive, commit, base);
  }
}

export class DevPodListClient extends BaseApiClient {
  protected tunnelTarget(): TunnelTarget {
    throw new Error('DevPodListClient does not mint OTPs');
  }

  async list(namespace?: string): Promise<DevPod[]> {
    let url = `${this.baseUrl}/api/v1/remote-dev`;
    if (namespace) url += `?namespace=${encodeURIComponent(namespace)}`;
    debug(`GET ${url}`);
    const resp = await this.fetch(url, { headers: this.headers() });
    if (!resp.ok) {
      const body = await resp.text().catch(() => '');
      logError(`GET ${url} → ${resp.status}`, body ? new Error(body.slice(0, 200)) : undefined);
      throw new Error(`Failed to list pods: ${resp.status}`);
    }
    const data = (await resp.json()) as { pods: DevPod[] };
    info(`Listed ${(data.pods || []).length} dev pods`);
    return data.pods || [];
  }

  async create(req: CreateDevPodRequest): Promise<CreateDevPodResponse> {
    const url = `${this.baseUrl}/api/v1/remote-dev`;
    debug(`POST ${url} ${JSON.stringify(req)}`);
    const resp = await this.fetch(url, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(req),
    });
    if (!resp.ok) {
      const body = await resp.json().catch(() => ({}));
      const msg = (body as { error?: string }).error || `Failed to create pod: ${resp.status}`;
      logError(`POST ${url} → ${resp.status}`, new Error(msg));
      throw new Error(msg);
    }
    return (await resp.json()) as CreateDevPodResponse;
  }

  async delete(name: string, namespace: string): Promise<void> {
    const url = `${this.baseUrl}/api/v1/remote-dev/${encodeURIComponent(name)}?namespace=${encodeURIComponent(namespace)}`;
    debug(`DELETE ${url}`);
    const resp = await this.fetch(url, { method: 'DELETE', headers: this.headers() });
    if (!resp.ok && resp.status !== 204) {
      throw new Error(`Failed to delete pod: ${resp.status}`);
    }
  }

  async getStatus(name: string, namespace: string): Promise<DevPod> {
    const url = `${this.baseUrl}/api/v1/remote-dev/${encodeURIComponent(name)}/status?namespace=${encodeURIComponent(namespace)}`;
    debug(`GET ${url}`);
    const resp = await this.fetch(url, { headers: this.headers() });
    if (!resp.ok) {
      throw new Error(`Pod not found: ${resp.status}`);
    }
    return (await resp.json()) as DevPod;
  }
}

export class WorkspaceClient extends BaseApiClient implements VSCodeRemoteSurface {
  constructor(serverUrl: string, credential: Credential, private readonly sessionID: string, private readonly name: string) {
    super(serverUrl, credential);
  }

  private get id(): string {
    return `${encodeURIComponent(this.sessionID)}:${encodeURIComponent(this.name)}`;
  }

  protected tunnelTarget(): TunnelTarget {
    return { kind: 'workspace', namespace: 'default', name: `${this.sessionID}:${this.name}` };
  }

  async checkVSCodeServer(commit: string, base?: string): Promise<boolean> {
    let url = `${this.baseUrl}/api/v1/remote-dev/workspaces/${this.id}/vscode-server/status?commit=${encodeURIComponent(commit)}`;
    if (base) url += `&base=${encodeURIComponent(base)}`;
    debug(`GET ${url}`);
    try {
      const resp = await this.fetch(url, { headers: this.headers() });
      if (!resp.ok) return false;
      const data = (await resp.json()) as { installed: boolean };
      return data.installed === true;
    } catch {
      return false;
    }
  }

  async uploadVSCodeServer(archive: Uint8Array, commit?: string, base?: string): Promise<UploadVSCodeServerResponse> {
    const sessionUrl = `${this.baseUrl}/api/v1/remote-dev/workspaces/${this.id}/vscode-server/upload-session`;
    return uploadVSCodeServerViaSession(this.toAbsoluteUrl.bind(this), this.headers.bind(this), this.fetch.bind(this), sessionUrl, this.name, /* namespace */ '', archive, commit, base);
  }
}

export class WorkspaceListClient extends BaseApiClient {
  protected tunnelTarget(): TunnelTarget {
    throw new Error('WorkspaceListClient does not mint OTPs');
  }

  async list(): Promise<AgentWorkspace[]> {
    const url = `${this.baseUrl}/api/v1/remote-dev/workspaces`;
    debug(`GET ${url}`);
    const resp = await this.fetch(url, { headers: this.headers() });
    if (!resp.ok) {
      throw new Error(`Failed to list workspaces: ${resp.status}`);
    }
    const data = (await resp.json()) as { workspaces: AgentWorkspace[] };
    info(`Listed ${(data.workspaces || []).length} agent workspaces`);
    return data.workspaces || [];
  }
}

export class AgentDeploymentClient extends BaseApiClient {
  constructor(
    serverUrl: string,
    credential: Credential,
    private readonly namespace: string,
    private readonly name: string,
  ) {
    super(serverUrl, credential);
  }

  protected tunnelTarget(): TunnelTarget {
    return { kind: 'agent', namespace: this.namespace, name: this.name };
  }

  async mintTerminalOTP(): Promise<string> {
    return this.mintOTP('pty');
  }

  terminalConnectUrl(otp: string, replayBytes?: number): string {
    let url = `${this.connectUrl()}?t=${encodeURIComponent(otp)}`;
    if (typeof replayBytes === 'number' && Number.isFinite(replayBytes) && replayBytes > 0) {
      url += `&replay=${Math.floor(replayBytes)}`;
    }
    return url;
  }

}


export class AgentDeploymentListClient extends BaseApiClient {
  protected tunnelTarget(): TunnelTarget {
    throw new Error('AgentDeploymentListClient does not mint OTPs');
  }

  async list(filter?: { workspaceNamespace?: string; workspaceName?: string }): Promise<AgentDeployment[]> {
    let url = `${this.baseUrl}/api/v1/remote-dev/agents/deployments`;
    if (filter?.workspaceName) {
      const ws = filter.workspaceNamespace
        ? `${filter.workspaceNamespace}/${filter.workspaceName}`
        : filter.workspaceName;
      url += `?workspace=${encodeURIComponent(ws)}`;
    }
    debug(`GET ${url}`);
    const resp = await this.fetch(url, { headers: this.headers() });
    if (!resp.ok) {
      throw new Error(`Failed to list agent deployments: ${resp.status}`);
    }
    const data = (await resp.json()) as { deployments: AgentDeployment[] };
    info(`Listed ${(data.deployments || []).length} agent deployments${filter?.workspaceName ? ` (workspace=${filter.workspaceName})` : ''}`);
    return data.deployments || [];
  }
}

async function uploadVSCodeServerViaSession(
  toAbsoluteUrl: (p: string) => string,
  headers: (contentType?: string | null) => Record<string, string>,
  fetchImpl: (url: string, init?: HttpInit) => Promise<HttpResponse>,
  sessionUrl: string,
  name: string,
  namespace: string,
  archive: Uint8Array,
  commit?: string,
  base?: string,
): Promise<UploadVSCodeServerResponse> {
  debug(`POST ${sessionUrl}`);
  const sessionResp = await fetchImpl(sessionUrl, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ namespace, commit, restart: true, ...(base ? { base } : {}) }),
  });
  if (!sessionResp.ok) {
    const body = await sessionResp.json().catch(() => ({}));
    const msg = (body as { error?: string }).error || `Failed to create upload session: ${sessionResp.status}`;
    logError(`POST ${sessionUrl} → ${sessionResp.status}`, new Error(msg));
    throw new Error(msg);
  }
  const session = (await sessionResp.json()) as CreateVSCodeServerUploadSessionResponse;
  const uploadUrl = toAbsoluteUrl(session.upload_path);
  debug(`POST ${uploadUrl} bytes=${archive.byteLength}`);

  const uploadResp = await fetchImpl(uploadUrl, {
    method: 'POST',
    headers: headers('application/octet-stream'),
    body: archive,
    redirect: 'manual',
  });
  if (uploadResp.status === 0 || uploadResp.type === 'opaqueredirect' || (uploadResp.status >= 300 && uploadResp.status < 400)) {
    const loc = uploadResp.headers.get('location') || '';
    const msg = `Native upload was redirected (HTTP ${uploadResp.status || 'opaque'}${loc ? ` → ${loc.slice(0, 60)}…` : ''}) — `
      + `the /api/v1/native-upload route is not allowlisted in the auth proxy, so the bundle never reached the pod. `
      + `Server/proxy config issue.`;
    logError(`POST ${uploadUrl} → redirect`, new Error(msg));
    throw new Error(msg);
  }
  if (!uploadResp.ok) {
    const body = await uploadResp.json().catch(() => ({}));
    const msg = (body as { error?: string }).error || `Native upload failed: ${uploadResp.status}`;
    logError(`POST ${uploadUrl} → ${uploadResp.status}`, new Error(msg));
    throw new Error(msg);
  }
  const result: UploadVSCodeServerResponse = {
    name: session.name,
    namespace: session.namespace,
    commit: session.commit,
    status: 'installed',
  };
  info(`Uploaded VS Code Server to ${result.name} (${result.status})`);
  return result;
}
