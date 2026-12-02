import { createHash } from 'node:crypto';

export type HostOs = 'darwin' | 'linux' | 'win32';
export type HostArch = 'x64' | 'arm64';

/** `bin/manifest.json`: the host binaries this extension build was made with, by `<os>-<arch>`, and where they are published. */
export interface Manifest {
  version: string;
  files: Record<string, string>;
  channel?: string;
  registry?: string;
  repository?: string;
  /** An immutable tag (`0.1.0-<sha>`), never `latest`. */
  tag?: string;
}

export const TARGETS = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-x64'] as const;

/** `vsce package --target` → the binary that VSIX carries; the Linux builds are static musl, so Alpine shares them. */
export const VSIX_TARGETS: Record<string, string> = {
  'darwin-arm64': 'darwin-arm64',
  'darwin-x64': 'darwin-x64',
  'linux-arm64': 'linux-arm64',
  'linux-x64': 'linux-x64',
  'alpine-arm64': 'linux-arm64',
  'alpine-x64': 'linux-x64',
  'win32-x64': 'win32-x64',
};

export function platformKey(os: string, arch: string): string {
  return `${os}-${arch}`;
}

/** Node's `process.platform` / `process.arch`, or `uname -m`, as the manifest names them; undefined when unsupported. */
export function hostTarget(platform: string, arch: string): { os: HostOs; arch: HostArch } | undefined {
  const os = platform === 'darwin' || platform === 'linux' || platform === 'win32' ? platform : undefined;
  const a = arch === 'x64' || arch === 'x86_64' || arch === 'amd64' ? 'x64'
    : arch === 'arm64' || arch === 'aarch64' ? 'arm64' : undefined;
  return os && a ? { os, arch: a } : undefined;
}

export function binaryName(os: string): string {
  return os === 'win32' ? 'zip-ties-client.exe' : 'zip-ties-client';
}

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function parseManifest(raw: unknown): Manifest | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const m = raw as { version?: unknown; files?: unknown; channel?: unknown; registry?: unknown; repository?: unknown; tag?: unknown };
  if (typeof m.version !== 'string' || !m.version || !m.files || typeof m.files !== 'object') return undefined;
  const files: Record<string, string> = {};
  for (const [k, v] of Object.entries(m.files as Record<string, unknown>)) {
    if (typeof v === 'string' && /^[0-9a-f]{64}$/i.test(v)) files[k] = v.toLowerCase();
  }
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
  return { version: m.version, files, channel: str(m.channel), registry: str(m.registry), repository: str(m.repository), tag: str(m.tag) };
}

/** Why `bytes` are not the `<os>-<arch>` binary the manifest names, or undefined when they are. */
export function verifyBinary(manifest: Manifest, key: string, bytes: Uint8Array): string | undefined {
  const want = manifest.files[key];
  if (!want) return `bin/manifest.json lists no ${key} binary for zip-ties-client ${manifest.version}`;
  const got = sha256(bytes);
  return got === want ? undefined : `the ${key} binary's sha256 is ${got}, not ${want} as bin/manifest.json says`;
}

/** The window's identity to the host: the same folders after a reload are the same window. */
export function windowKey(folders: string[], workspaceFile: string | undefined, sessionId: string): string {
  const id = workspaceFile ? [workspaceFile] : folders;
  if (!id.length) return `session:${sessionId}`;
  return `ws:${createHash('sha256').update(id.join('\n')).digest('hex').slice(0, 24)}`;
}
