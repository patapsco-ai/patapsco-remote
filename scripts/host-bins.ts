// zip-ties-client binaries for the extension (docs/zip-ties-client-backend.md "Packaging"). Bundled and run by `just`.
//   manifest <build-dir|SHA256SUMS|oci> <tag> [channel]  → bin/manifest.json
//   drop <build-dir|oci> <out-dir> <tag> [channel]        → an offline folder for patapscoRemote.backend.directory
//   stage <drop-dir> <vsce-target> <bin-dir>              → one platform VSIX's bin/: every target's manifest, its own binary
import * as fs from 'node:fs';
import * as path from 'node:path';
import { binaryName, sha256, TARGETS, VSIX_TARGETS } from '../src/core/backend/binary.js';
import { CHANNELS, pullBinary } from '../src/core/backend/oci.js';

const OS: Record<string, string> = { darwin: 'darwin', macos: 'darwin', linux: 'linux', windows: 'win32', win32: 'win32' };
const ARCH: Record<string, string> = { amd64: 'x64', x86_64: 'x64', x64: 'x64', arm64: 'arm64', aarch64: 'arm64' };

function keyOf(words: string[]): string | undefined {
  const os = words.map((w) => OS[w]).find(Boolean);
  const arch = words.map((w) => ARCH[w]).find(Boolean);
  return os && arch ? `${os}-${arch}` : undefined;
}

function fromBuild(dir: string): Record<string, Uint8Array> {
  const found: Record<string, Uint8Array> = {};
  const walk = (d: string, parts: string[]): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, [...parts, e.name]);
      else if (e.name === 'zip-ties-client' || e.name === 'zip-ties-client.exe') {
        const key = keyOf(parts.flatMap((x) => x.toLowerCase().split('-')));
        if (key) found[key] = fs.readFileSync(p);
      }
    }
  };
  walk(dir, []);
  return found;
}

async function fromRegistry(tag: string, channel: string): Promise<Record<string, Uint8Array>> {
  const where = channelOf(channel);
  const found: Record<string, Uint8Array> = {};
  for (const key of TARGETS) {
    const [os, arch] = key.split('-');
    process.stdout.write(`pulling ${where.registry}/${where.repository}:${tag} ${key}… `);
    found[key] = await pullBinary({ ...where, ref: tag, os, arch, auth: process.env.REGISTRY_AUTH });
    console.log(`${found[key].length} bytes`);
  }
  return found;
}

function fromSums(file: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line.trim());
    const key = m && keyOf(m[2].toLowerCase().split(/[/\\_.-]/));
    if (m && key) files[key] = m[1].toLowerCase();
  }
  return files;
}

function channelOf(channel: string): { registry: string; repository: string } {
  const where = CHANNELS[channel];
  if (!where) throw new Error(`channel ${channel}: one of ${Object.keys(CHANNELS).join(', ')}`);
  return where;
}

async function binaries(from: string, tag: string, channel: string): Promise<Record<string, Uint8Array>> {
  return from === 'oci' ? fromRegistry(tag, channel) : fromBuild(from);
}

function manifestOf(tag: string, channel: string, files: Record<string, string>): string {
  if (/^latest$/i.test(tag)) throw new Error('pin an immutable tag (0.1.0-<sha>), not latest');
  if (!Object.keys(files).length) throw new Error('no zip-ties-client binaries found');
  const doc = { version: tag.split('-')[0], channel, ...channelOf(channel), tag, files };
  return JSON.stringify(doc, null, 2) + '\n';
}

async function main(): Promise<void> {
  const [cmd, from, a, b, c] = process.argv.slice(2);
  if (cmd === 'manifest' && from && a) {
    const channel = b || 'dev';
    const files = from !== 'oci' && fs.statSync(from).isFile()
      ? fromSums(from)
      : Object.fromEntries(Object.entries(await binaries(from, a, channel)).map(([k, v]) => [k, sha256(v)]));
    fs.mkdirSync('bin', { recursive: true });
    fs.writeFileSync('bin/manifest.json', manifestOf(a, channel, files));
    console.log(`bin/manifest.json: zip-ties-client ${a} (${channel}): ${Object.keys(files).sort().join(' ')}`);
  } else if (cmd === 'drop' && from && a && b) {
    const channel = c || 'dev';
    const files: Record<string, string> = {};
    for (const [key, bytes] of Object.entries(await binaries(from, b, channel))) {
      const dest = path.join(a, key, binaryName(key.split('-')[0]));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, bytes, { mode: 0o755 });
      files[key] = sha256(bytes);
    }
    fs.writeFileSync(path.join(a, 'manifest.json'), manifestOf(b, channel, files));
    console.log(`${a}: ${Object.keys(files).sort().join(' ')} (zip-ties-client ${b}, ${channel})`);
  } else if (cmd === 'stage' && from && a && b) {
    const key = VSIX_TARGETS[a];
    if (!key) throw new Error(`target ${a}: one of ${Object.keys(VSIX_TARGETS).join(', ')}`);
    const file = binaryName(key.split('-')[0]);
    const bytes = fs.readFileSync(path.join(from, key, file));
    const manifest = JSON.parse(fs.readFileSync(path.join(from, 'manifest.json'), 'utf8')) as { files: Record<string, string> };
    if (manifest.files[key] !== sha256(bytes)) throw new Error(`${from}/${key}/${file} is not the binary ${from}/manifest.json lists`);
    fs.rmSync(b, { recursive: true, force: true });
    fs.mkdirSync(path.join(b, key), { recursive: true });
    fs.writeFileSync(path.join(b, 'manifest.json'), fs.readFileSync(path.join(from, 'manifest.json')));
    fs.writeFileSync(path.join(b, key, file), bytes, { mode: 0o755 });
    console.log(`${b}: ${key} for ${a} (${bytes.length} bytes)`);
  } else {
    console.error('usage: host-bins manifest <build-dir|SHA256SUMS|oci> <tag> [dev|internal|prod] | drop <build-dir|oci> <out-dir> <tag> [channel] | stage <drop-dir> <vsce-target> <bin-dir>');
    process.exit(2);
  }
}

main().catch((err: unknown) => { console.error(`host-bins: ${err instanceof Error ? err.message : String(err)}`); process.exit(1); });
