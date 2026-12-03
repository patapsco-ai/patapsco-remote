import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { binaryName, parseManifest, platformKey, verifyBinary, type Manifest } from '../../core/backend/binary.js';
import { parseRegistry, pullBinary, type OciPull } from '../../core/backend/oci.js';

export interface Target {
  os: string;
  arch: string;
}

export interface Bundle {
  dir: string;
  manifest?: Manifest;
}

export interface BinarySources {
  manifest?: Manifest;
  /** `patapscoRemote.backend.path`: a binary used as is (local only). */
  explicitPath?: string;
  /** Binaries a platform VSIX carries, this extension's or another installed beside it; each checked by its own manifest. */
  bundled?: Bundle[];
  /** `patapscoRemote.backend.directory`: an offline drop laid out `<os>-<arch>/zip-ties-client[.exe]`. */
  directory?: string;
  /** Verified binaries are kept here as `<tag>/<os>-<arch>/<file>`. */
  cacheDir: string;
  /** Bytes from the other side of the window (the UI extension, for a remote), tried before pulling. */
  peer?: () => Promise<Uint8Array | undefined>;
  /** Pull from the manifest's registry (or `registry`, a mirror) when nothing else has the binary. */
  pull?: boolean;
  /** `patapscoRemote.backend.registry`: `<registry>/<repository>` instead of the manifest's. */
  registry?: string;
  /** `user:password` for a private registry. */
  registryAuth?: string;
  fetch?: typeof fetch;
  /** Wraps a download, for a progress notification. */
  downloading?: <T>(what: string, task: () => Promise<T>) => Promise<T>;
}

export interface Found {
  bytes: Uint8Array;
  manifest: Manifest;
  from: 'bundled' | 'directory' | 'cache' | 'peer' | 'pull';
}

export class BinaryUnavailable extends Error {
  constructor(message: string, readonly problems: string[] = []) {
    super(message);
    this.name = 'BinaryUnavailable';
  }
}

export async function readManifest(file: string): Promise<Manifest | undefined> {
  try {
    return parseManifest(JSON.parse(await fs.readFile(file, 'utf8')));
  } catch {
    return undefined;
  }
}

export async function readBundle(extensionPath: string): Promise<Bundle | undefined> {
  const dir = path.join(extensionPath, 'bin');
  const manifest = await readManifest(path.join(dir, 'manifest.json'));
  return manifest ? { dir, manifest } : undefined;
}

/** Bundles of this extension's builds installed beside `extensionPath` (the UI one or the workspace one, any version). */
export async function siblingBundles(extensionPath: string, pattern = /^patapscoai\.(remote|(patapsco-)?remote-workspace)-\d/i): Promise<Bundle[]> {
  const root = path.dirname(extensionPath);
  const names = await fs.readdir(root).catch(() => [] as string[]);
  const found: Bundle[] = [];
  for (const n of [path.basename(extensionPath), ...names.filter((x) => pattern.test(x) && x !== path.basename(extensionPath))]) {
    const b = await readBundle(path.join(root, n));
    if (b) found.push(b);
  }
  return found;
}

/** Where `manifest`'s binaries are pulled from, `registry` overriding it; undefined when it names none. */
export function pullFrom(manifest: Manifest, registry?: string): Omit<OciPull, 'os' | 'arch'> | undefined {
  const over = registry ? parseRegistry(registry) : undefined;
  const reg = over?.registry ?? manifest.registry;
  const repo = over?.repository ?? manifest.repository;
  return reg && repo && manifest.tag ? { registry: reg, repository: repo, ref: manifest.tag } : undefined;
}

function dirOf(directory: string): string {
  return directory.startsWith('file:') ? fileURLToPath(directory) : directory;
}

async function exists(p: string): Promise<boolean> {
  try { await fs.access(p); return true; } catch { return false; }
}

export function cachePath(cacheDir: string, manifest: Manifest, target: Target): string {
  return path.join(cacheDir, manifest.tag ?? manifest.version, platformKey(target.os, target.arch), binaryName(target.os));
}

/**
 * The first checked binary for `target`: bundled, the drop folder, the cache, the other side, then a pull.
 * docs/zip-ties-client-backend.md "Where the host runs".
 */
export async function findBinary(target: Target, src: BinarySources, problems: string[] = []): Promise<Found | undefined> {
  const key = platformKey(target.os, target.arch);
  const file = binaryName(target.os);
  const check = (m: Manifest, bytes: Uint8Array, where: string): boolean => {
    const bad = verifyBinary(m, key, bytes);
    if (bad) problems.push(`${where}: ${bad}`);
    return !bad;
  };
  for (const b of src.bundled ?? []) {
    const p = path.join(b.dir, key, file);
    if (b.manifest && await exists(p)) {
      const bytes = await fs.readFile(p);
      if (check(b.manifest, bytes, p)) return { bytes, manifest: b.manifest, from: 'bundled' };
    }
  }
  const manifest = src.manifest;
  if (!manifest) {
    problems.push('the extension has no bin/manifest.json to check a binary against');
    return undefined;
  }
  if (src.directory) {
    const dropped = path.join(dirOf(src.directory), key, file);
    if (await exists(dropped)) {
      const bytes = await fs.readFile(dropped);
      if (check(manifest, bytes, dropped)) return { bytes, manifest, from: 'directory' };
    } else {
      problems.push(`${dropped} does not exist`);
    }
  }
  const cached = cachePath(src.cacheDir, manifest, target);
  if (await exists(cached)) {
    const bytes = await fs.readFile(cached);
    if (check(manifest, bytes, cached)) return { bytes, manifest, from: 'cache' };
  }
  if (src.peer) {
    try {
      const bytes = await src.peer();
      if (bytes && check(manifest, bytes, 'the editor')) return { bytes, manifest, from: 'peer' };
    } catch (err) {
      problems.push(`the editor: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const from = src.pull ? pullFrom(manifest, src.registry) : undefined;
  if (src.pull && !from) problems.push('bin/manifest.json names no registry and tag to pull from');
  if (from) {
    const ref = `${from.registry}/${from.repository}:${from.ref}`;
    const get = (): Promise<Uint8Array> => pullBinary({ ...from, os: target.os, arch: target.arch, auth: src.registryAuth, fetch: src.fetch });
    try {
      const bytes = src.downloading ? await src.downloading(`zip-ties-client ${manifest.tag ?? manifest.version} (${key})`, get) : await get();
      if (check(manifest, bytes, ref)) return { bytes, manifest, from: 'pull' };
    } catch (err) {
      problems.push(`${ref}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return undefined;
}

export async function verifiedBytes(target: Target, src: BinarySources, problems: string[] = []): Promise<Uint8Array | undefined> {
  return (await findBinary(target, src, problems))?.bytes;
}

export async function cacheBinary(cacheDir: string, found: Pick<Found, 'bytes' | 'manifest'>, target: Target): Promise<string> {
  const dest = cachePath(cacheDir, found.manifest, target);
  const key = platformKey(target.os, target.arch);
  if (!(await exists(dest)) || verifyBinary(found.manifest, key, await fs.readFile(dest))) {
    await fs.mkdir(path.dirname(dest), { recursive: true });
    const tmp = `${dest}.${process.pid}.tmp`;
    await fs.writeFile(tmp, found.bytes, { mode: 0o755 });
    await fs.rename(tmp, dest);
  }
  await fs.chmod(dest, 0o755).catch(() => undefined);
  return dest;
}

/** A runnable path for `target`: the explicit binary, else the first checked one, written into the cache. */
export async function resolveBinary(target: Target, src: BinarySources): Promise<string> {
  if (src.explicitPath) {
    if (await exists(src.explicitPath)) return src.explicitPath;
    throw new BinaryUnavailable(`patapscoRemote.backend.path names ${src.explicitPath}, which does not exist`);
  }
  const problems: string[] = [];
  const found = await findBinary(target, src, problems);
  if (!found) {
    const key = platformKey(target.os, target.arch);
    throw new BinaryUnavailable(
      `no zip-ties-client for ${key}: set patapscoRemote.backend.directory (an offline drop), patapscoRemote.backend.registry (a mirror) or patapscoRemote.backend.path`
      + (problems.length ? ` (${problems.join('; ')})` : ''),
      problems,
    );
  }
  return cacheBinary(src.cacheDir, found, target);
}
