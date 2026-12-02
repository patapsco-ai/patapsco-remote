import type { HttpInit, HttpResponse } from '../http.js';
import { debug } from '../log.js';
import type { ZtEndpoint, ZtVia } from '../core/zipties/discovery.js';
import { hostFetch, hostTransport } from './hostTransport.js';

export interface ZtPrincipal {
  id: string;
  display_name?: string | null;
  roles?: string[];
}

export interface ZtDeployment {
  id: string;
  name: string;
  entry_id: string;
  status: string;
  status_detail?: string | null;
  description?: string | null;
  color?: string | null;
  avatar?: string | null;
  owner?: ZtPrincipal;
  shared?: boolean;
  live_sessions?: number;
  policy?: Record<string, unknown>;
}

export interface ZtSessionMeta {
  title?: string | null;
  unread?: boolean;
  archived?: boolean;
  pinned?: boolean;
  trashed_at?: string | null;
  last_output_at?: string | null;
  read_at?: string | null;
  /** The windows attached now (zip-ties keeps the compact roster here for listings). */
  clients?: ZtAttachedWindow[];
  /** The agent's last context report, kept at every turn's end. */
  context?: { used?: number; size?: number; cost?: { amount?: number; currency?: string } } | null;
}

export interface ZtAttachedWindow {
  name?: string | null;
  workspace?: string | null;
  editor?: boolean;
  person?: string | null;
}

/** "VS Code · zip-ties", "web · Ann": what a listing shows for one attached window. */
export function windowLabel(w: ZtAttachedWindow): string {
  const folder = (w.workspace || '').split(/[\\/]/).filter(Boolean).pop();
  return [w.name || 'client', folder, w.person].filter(Boolean).join(' · ');
}

export interface ZtSession {
  id: string;
  root_id?: string;
  parent_id?: string | null;
  state: string;
  purpose?: string;
  owner?: ZtPrincipal;
  target?: { kind?: string; deployment_id?: string | null; agent?: string | null };
  created_at?: string;
  opened_at?: string | null;
  closed_at?: string | null;
  closed_reason?: string | null;
  meta?: ZtSessionMeta;
  attached?: boolean;
  detached_at?: string | null;
}

export interface ZtThread {
  id: string;
  deployment_id: string;
  head_session_id: string;
  session_ids: string[];
  chain?: Array<{ id: string; state: string }>;
}

export interface ZtGroupMember {
  deployment_id: string;
  session_id: string;
  handle: string;
  owner_id?: string;
  owner_name?: string;
  agent_name?: string;
  seat?: string;
}

export interface ZtGroup {
  id: string;
  name: string;
  owner?: ZtPrincipal;
  people?: ZtPrincipal[];
  parent_id?: string | null;
  members: ZtGroupMember[];
  settings?: Record<string, unknown>;
  round?: number;
  paused?: boolean;
  collab?: boolean;
  active_at?: string | null;
}

export interface ZtGroupMessage {
  id: string;
  group_id: string;
  seq: number;
  author_kind: 'human' | 'member' | 'system' | 'permission';
  author_id: string;
  author_name?: string;
  text: string;
  mentions?: string[];
  to?: string[];
  tools?: string[];
  thinking?: string;
  direct?: boolean;
  live?: boolean;
  created_at?: string;
  key?: string;
  kind?: string;
  params?: unknown;
}

export interface ZtCollab {
  id: string;
  requester: { id: string; display_name?: string };
  to_user_id: string;
  to_name?: string;
  group_id?: string | null;
  name?: string;
  deployment_id?: string;
  agent_name?: string;
  handle?: string;
  message?: string;
  status: 'pending' | 'approved' | 'denied';
  reply?: string;
  answer_agent_name?: string;
  result_group_id?: string;
  created_at?: string;
  decided_at?: string | null;
}

export interface ZtArtifact {
  id: string;
  session_id: string;
  root_session_id: string;
  owner_id: string;
  deployment_id?: string | null;
  lineage: string;
  rev: number;
  replaces?: string | null;
  kind: string;
  mime: string;
  filename: string;
  title: string;
  description?: string;
  size: number;
  sha256: string;
  meta?: Record<string, string>;
  url?: string;
  ref?: string;
  created_at?: string;
}

export interface ZtGroupFile {
  id: string;
  handle: string;
  agent_name?: string;
  deployment_id?: string;
  session_id: string;
  seat?: string;
  owner_id?: string;
  owner_name?: string;
  artifacts: ZtArtifact[];
}

export interface ZtProject {
  id: string;
  slug: string;
  title: string;
  description?: string;
  forge_kind?: string;
  owner?: ZtPrincipal;
  repos: string[];
  access?: string;
  shared?: boolean;
  members?: Array<Record<string, unknown>>;
  git?: Record<string, { people?: string; agents?: string }>;
}

export interface ZtProjectEntry {
  name: string;
  path: string;
  type: 'file' | 'dir' | 'link' | 'submodule';
  size?: number | null;
  lfs?: boolean;
}

export interface ZtProjectTree {
  commit: string;
  path: string;
  entries: ZtProjectEntry[];
  uri_base?: string;
}

export class ZipTiesError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'ZipTiesError';
  }
}

export class ZipTiesClient {
  readonly baseUrl: string;
  readonly via: ZtVia;

  constructor(readonly serverUrl: string, readonly endpoint: ZtEndpoint) {
    this.baseUrl = endpoint.server + endpoint.api;
    this.via = endpoint.via;
  }

  get host(): string {
    return new URL(this.serverUrl).host;
  }

  get key(): string {
    return this.serverUrl.replace(/\/+$/, '');
  }

  private fetch(path: string, init: HttpInit = {}): Promise<HttpResponse> {
    debug(`${init.method ?? 'GET'} ${this.baseUrl}${path}`);
    const host = hostTransport();
    if (!host) return Promise.reject(new ZipTiesError(503, 'zip-ties-client is not running'));
    return hostFetch(host, this.serverUrl, path, init);
  }

  private async json<T>(path: string, init: HttpInit = {}): Promise<T> {
    const resp = await this.fetch(path, init);
    if (!resp.ok) {
      const body = await resp.json().catch(() => undefined) as { error?: { message?: string; type?: string } } | undefined;
      throw new ZipTiesError(resp.status, body?.error?.message || `${init.method ?? 'GET'} ${path} → ${resp.status}`);
    }
    if (resp.status === 204) return undefined as T;
    return await resp.json() as T;
  }

  whoami(): Promise<ZtPrincipal & { actions?: string[] }> {
    return this.json('/whoami');
  }

  deployments(): Promise<ZtDeployment[]> {
    return this.json('/deployments');
  }

  sessions(): Promise<ZtSession[]> {
    return this.json('/sessions-with-meta');
  }

  session(id: string): Promise<ZtSession> {
    return this.json(`/sessions/${encodeURIComponent(id)}`);
  }

  thread(deploymentId: string): Promise<ZtThread> {
    return this.json(`/agents/${encodeURIComponent(deploymentId)}/thread`);
  }

  groups(): Promise<ZtGroup[]> {
    return this.json('/groups');
  }

  group(id: string): Promise<ZtGroup> {
    return this.json(`/groups/${encodeURIComponent(id)}`);
  }

  groupThreads(id: string): Promise<ZtGroup[]> {
    return this.json(`/groups/${encodeURIComponent(id)}/threads`);
  }

  groupMessages(id: string, after = 0): Promise<ZtGroupMessage[]> {
    return this.json(`/groups/${encodeURIComponent(id)}/messages${after ? `?after=${after}` : ''}`);
  }

  postGroupMessage(id: string, text: string, attachments: string[] = []): Promise<unknown> {
    return this.json(`/groups/${encodeURIComponent(id)}/messages`, {
      method: 'POST', body: JSON.stringify(attachments.length ? { text, attachments } : { text }),
    });
  }

  /** A file for the room's next post: kept with the room, posted by its id. */
  uploadGroupAttachment(id: string, name: string, mime: string, data: Uint8Array): Promise<{ id: string }> {
    return this.json(`/groups/${encodeURIComponent(id)}/attachments`, {
      method: 'POST', body: data,
      headers: { 'Content-Type': mime || 'application/octet-stream', 'X-Filename': encodeURIComponent(name) },
    });
  }

  collabs(): Promise<ZtCollab[]> {
    return this.json('/collabs');
  }

  artifacts(sessionId: string): Promise<ZtArtifact[]> {
    return this.json(`/sessions/${encodeURIComponent(sessionId)}/artifacts`);
  }

  artifact(id: string): Promise<ZtArtifact> {
    return this.json(`/artifacts/${encodeURIComponent(id)}`);
  }

  async artifactContent(id: string): Promise<{ mime: string; filename: string; bytes: Uint8Array }> {
    const resp = await this.fetch(`/artifacts/${encodeURIComponent(id)}/content`);
    if (!resp.ok) throw new ZipTiesError(resp.status, `artifact content → ${resp.status}`);
    return {
      mime: resp.headers.get('content-type') || 'application/octet-stream',
      filename: filenameOf(resp.headers.get('content-disposition')),
      bytes: await readBytes(resp),
    };
  }

  deleteArtifact(id: string): Promise<unknown> {
    return this.json(`/artifacts/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  async projects(): Promise<ZtProject[]> {
    const r = await this.json<{ projects: ZtProject[] }>('/projects');
    return r.projects ?? [];
  }

  async projectBranches(ref: string, repo: string): Promise<Array<{ name: string; commit: string }>> {
    const r = await this.json<{ branches: Array<{ name: string; commit: string }> }>(
      `/projects/${encodeURIComponent(ref)}/repos/${encodeURIComponent(repo)}/branches`,
    );
    return r.branches ?? [];
  }

  projectTree(ref: string, repo: string, branch: string, path = ''): Promise<ZtProjectTree> {
    const q = new URLSearchParams({ ref: branch, path });
    return this.json(`/projects/${encodeURIComponent(ref)}/repos/${encodeURIComponent(repo)}/tree?${q.toString()}`);
  }

  async projectRaw(ref: string, repo: string, branch: string, path: string): Promise<Uint8Array> {
    const q = new URLSearchParams({ ref: branch, path });
    const resp = await this.fetch(`/projects/${encodeURIComponent(ref)}/repos/${encodeURIComponent(repo)}/raw?${q.toString()}`);
    if (!resp.ok) throw new ZipTiesError(resp.status, `project file ${path} → ${resp.status}`);
    return await readBytes(resp);
  }

  groupFiles(id: string): Promise<ZtGroupFile[]> {
    return this.json(`/groups/${encodeURIComponent(id)}/files`);
  }

  answerGroupPermission(id: string, key: string, body: { option_id?: string | null; answer?: unknown }): Promise<unknown> {
    return this.json(`/groups/${encodeURIComponent(id)}/permissions/${encodeURIComponent(key)}`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  newGroupThread(id: string, name: string): Promise<ZtGroup> {
    return this.json(`/groups/${encodeURIComponent(id)}/threads`, { method: 'POST', body: JSON.stringify({ name }) });
  }

  stopGroup(id: string, handle?: string): Promise<{ stopped: string[] }> {
    return this.json(`/groups/${encodeURIComponent(id)}/stop`, {
      method: 'POST',
      body: JSON.stringify(handle ? { handle } : {}),
    });
  }

  releaseGroup(id: string): Promise<unknown> {
    return this.json(`/groups/${encodeURIComponent(id)}/release`, { method: 'POST', body: '{}' });
  }
}

function filenameOf(disposition: string | null): string {
  const m = /filename\*=UTF-8''([^;]+)/i.exec(disposition || '') ?? /filename="?([^";]+)"?/i.exec(disposition || '');
  return m ? decodeURIComponent(m[1]) : 'artifact';
}

async function readBytes(resp: HttpResponse): Promise<Uint8Array> {
  const reader = resp.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) chunks.push(value);
  }
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}

/** A chat worth listing: a root session someone talks to, not a seat, worker or automation run. */
/** What zip-ties' rail lists under an agent: its chats, not its threads, archived ones or sub-agents'. */
export function isListedChat(s: ZtSession): boolean {
  return (s.purpose || 'chat') === 'chat' && !s.parent_id && !s.meta?.archived && !s.meta?.trashed_at;
}

/** Newest activity first. */
export function byActivity(a: ZtSession, b: ZtSession): number {
  const at = (s: ZtSession) => s.meta?.last_output_at || s.opened_at || s.created_at || '';
  return at(b).localeCompare(at(a));
}

export function sessionTitle(s: ZtSession): string {
  return (s.meta?.title || '').trim() || `${s.purpose || 'chat'} · ${s.id.slice(0, 12)}`;
}
