import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

/** Where a channel's binaries are published (cicd-components-artefacts `distribute`, artefact-type `bins`). */
export const CHANNELS: Record<string, { registry: string; repository: string }> = {
  dev: { registry: 'harbor.tools.basedweights.com', repository: 'patapsco.ai-bins-snapshots/zip-ties-client' },
  internal: { registry: 'harbor.tools.basedweights.com', repository: 'patapsco.ai-bins/zip-ties-client' },
  prod: { registry: 'ghcr.io', repository: 'patapsco-ai/bins/zip-ties-client' },
};

export interface OciRef {
  registry: string;
  repository: string;
  /** A tag, or a `sha256:` digest that the index must hash to. */
  ref: string;
}

export interface OciPull extends OciRef {
  os: string;
  arch: string;
  /** `user:password` for the registry's token endpoint; anonymous otherwise. */
  auth?: string;
  fetch?: typeof fetch;
}

const ACCEPT = 'application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, '
  + 'application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json';

type Annotations = Record<string, string>;

interface Manifest {
  mediaType?: string;
  annotations?: Annotations;
  manifests?: Array<{ digest: string; platform?: { os?: string; architecture?: string }; annotations?: Annotations }>;
  layers?: Array<{ digest: string; mediaType?: string; annotations?: Annotations }>;
}

const OS_KEY = 'org.opencontainers.image.platform.os';
const ARCH_KEY = 'org.opencontainers.image.platform.architecture';
const TITLE = 'org.opencontainers.image.title';

/** `registry/repo/sub` as one override string, the way a mirror is named. */
export function parseRegistry(spec: string): { registry: string; repository: string } | undefined {
  const s = spec.trim().replace(/^oci:\/\//, '').replace(/\/+$/, '');
  const scheme = /^https?:\/\//.exec(s)?.[0] ?? '';
  const rest = s.slice(scheme.length);
  const slash = rest.indexOf('/');
  if (slash <= 0 || slash === rest.length - 1) return undefined;
  return { registry: scheme + rest.slice(0, slash), repository: rest.slice(slash + 1) };
}

/** Go's names, which the distribute component's index uses. */
export function ociPlatform(os: string, arch: string): { os: string; architecture: string } {
  return { os: os === 'win32' ? 'windows' : os, architecture: arch === 'x64' ? 'amd64' : arch };
}

function base(registry: string): string {
  return /^https?:\/\//.test(registry) ? registry : `https://${registry}`;
}

function verifyDigest(digest: string, bytes: Uint8Array, what: string): void {
  const [algo, want] = digest.split(':');
  if (algo !== 'sha256' || !want) throw new Error(`${what}: digest ${digest} is not sha256, refusing to skip verification`);
  const got = createHash('sha256').update(bytes).digest('hex');
  if (got !== want.toLowerCase()) throw new Error(`${what} hashes sha256:${got}, not ${digest}`);
}

class Registry {
  private token?: string;

  constructor(private readonly p: OciPull) {}

  private get fetch(): typeof fetch { return this.p.fetch ?? fetch; }

  async get(path: string, accept?: string): Promise<Uint8Array> {
    const url = `${base(this.p.registry)}/v2/${this.p.repository}/${path}`;
    for (let attempt = 0; attempt < 2; attempt++) {
      const headers: Record<string, string> = {};
      if (accept) headers.Accept = accept;
      if (this.token) headers.Authorization = `Bearer ${this.token}`;
      else if (this.p.auth) headers.Authorization = `Basic ${Buffer.from(this.p.auth).toString('base64')}`;
      const resp = await this.fetch(url, { headers });
      if (resp.status === 401 && attempt === 0) {
        await this.authenticate(resp.headers.get('www-authenticate') ?? '');
        continue;
      }
      if (resp.status !== 200) throw new Error(`GET ${url} → ${resp.status}`);
      return new Uint8Array(await resp.arrayBuffer());
    }
    throw new Error(`GET ${url}: the registry kept refusing its own token`);
  }

  private async authenticate(challenge: string): Promise<void> {
    const fields: Record<string, string> = {};
    for (const m of challenge.matchAll(/(\w+)="([^"]*)"/g)) fields[m[1]] = m[2];
    if (!fields.realm) throw new Error(`${this.p.registry} sent no bearer challenge (${challenge || 'none'})`);
    const url = new URL(fields.realm);
    if (fields.service) url.searchParams.set('service', fields.service);
    if (fields.scope) url.searchParams.set('scope', fields.scope);
    const headers: Record<string, string> = {};
    if (this.p.auth) headers.Authorization = `Basic ${Buffer.from(this.p.auth).toString('base64')}`;
    const resp = await this.fetch(url.toString(), { headers });
    if (resp.status !== 200) throw new Error(`token request to ${fields.realm} → ${resp.status}`);
    const body = await resp.json() as { token?: string; access_token?: string };
    this.token = body.token || body.access_token;
    if (!this.token) throw new Error(`${fields.realm} answered without a token`);
  }

  async manifest(ref: string): Promise<Manifest> {
    const raw = await this.get(`manifests/${ref}`, ACCEPT);
    if (ref.startsWith('sha256:')) verifyDigest(ref, raw, `manifest ${ref}`);
    return JSON.parse(Buffer.from(raw).toString('utf8')) as Manifest;
  }
}

const BINARIES = new Set(['zip-ties-client', 'zip-ties-client.exe']);

/** The `zip-ties-client[.exe]` in a tar (`zip-ties-client-<os>-<arch>.tar.gz`), or the bytes as they are. */
export function unpackLayer(bytes: Uint8Array): Uint8Array {
  let data = Buffer.from(bytes);
  if (data[0] === 0x1f && data[1] === 0x8b) data = gunzipSync(data);
  if (data.length < 512 || data.subarray(257, 262).toString('latin1') !== 'ustar') return new Uint8Array(data);
  for (let at = 0; at + 512 <= data.length;) {
    const header = data.subarray(at, at + 512);
    if (header.every((b) => b === 0)) break;
    const size = parseInt(header.subarray(124, 136).toString('latin1').replace(/\0.*$/, '').trim() || '0', 8);
    const type = String.fromCharCode(header[156] || 0x30);
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '');
    const body = at + 512;
    if ((type === '0' || type === '\0') && BINARIES.has(name.split('/').pop() ?? '')) return new Uint8Array(data.subarray(body, body + size));
    at = body + Math.ceil(size / 512) * 512;
  }
  throw new Error('the layer is a tar with no zip-ties-client in it');
}

function platformOf(doc: Manifest, entry?: { platform?: { os?: string; architecture?: string } }): string | undefined {
  const os = doc.annotations?.[OS_KEY] ?? entry?.platform?.os;
  const arch = doc.annotations?.[ARCH_KEY] ?? entry?.platform?.architecture;
  return os && arch ? `${os}/${arch}` : undefined;
}

/** index → the `<os>/<arch>` manifest → its `.tar.gz` layer, each checked against the digest that names it. */
export async function pullBinary(p: OciPull): Promise<Uint8Array> {
  const reg = new Registry(p);
  const where = `${p.registry}/${p.repository}:${p.ref}`;
  const want = ociPlatform(p.os, p.arch);
  const key = `${want.os}/${want.architecture}`;
  const root = await reg.manifest(p.ref);
  let target: Manifest | undefined;
  if (root.layers) {
    if (platformOf(root) && platformOf(root) !== key) throw new Error(`${where} is ${platformOf(root)}, not ${key}`);
    target = root;
  } else {
    const entries = root.manifests ?? [];
    const named = entries.find((m) => m.platform?.os === want.os && m.platform?.architecture === want.architecture);
    for (const m of named ? [named] : entries.filter((e) => !e.platform?.os)) {
      const doc = await reg.manifest(m.digest);
      if (platformOf(doc, m) === key) { target = doc; break; }
    }
  }
  if (!target) throw new Error(`${where} has no ${key} binary`);
  const layer = target.layers?.find((l) => l.annotations?.[TITLE]?.endsWith('.tar.gz')) ?? target.layers?.[0];
  if (!layer) throw new Error(`${where}: the ${key} manifest has no layers`);
  const blob = await reg.get(`blobs/${layer.digest}`);
  verifyDigest(layer.digest, blob, `${where} ${key} layer`);
  return unpackLayer(blob);
}
