import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { sha256, type Manifest } from '../../core/backend/binary.js';
import { BinaryUnavailable, findBinary, pullFrom, resolveBinary, siblingBundles, verifiedBytes } from './binaries.js';

const good = Buffer.from('#!/bin/sh\necho good\n');
const manifest: Manifest = { version: '0.1.0', tag: '0.1.0-abc', registry: 'reg.example', repository: 'p/zip-ties-client', files: { 'linux-x64': sha256(good) } };
const target = { os: 'linux', arch: 'x64' };

async function tmp(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'ztc-bins-'));
}

describe('finding the host binary', () => {
  it('takes an explicit path as it is, and says so when it is missing', async () => {
    const dir = await tmp();
    const bin = path.join(dir, 'mine');
    await fs.writeFile(bin, 'anything');
    expect(await resolveBinary(target, { explicitPath: bin, cacheDir: dir })).toBe(bin);
    await expect(resolveBinary(target, { explicitPath: path.join(dir, 'gone'), cacheDir: dir })).rejects.toThrow(/does not exist/);
  });

  it('copies a checked binary from the offline drop into the cache, by path or file:// URL', async () => {
    const drop = await tmp();
    const cache = await tmp();
    await fs.mkdir(path.join(drop, 'linux-x64'));
    await fs.writeFile(path.join(drop, 'linux-x64', 'zip-ties-client'), good);
    const bin = await resolveBinary(target, { manifest, directory: pathToFileURL(drop).toString(), cacheDir: cache });
    expect(bin).toBe(path.join(cache, '0.1.0-abc', 'linux-x64', 'zip-ties-client'));
    expect((await fs.stat(bin)).mode & 0o111).toBeTruthy();
    expect(await fs.readFile(bin)).toEqual(good);
    await fs.rm(drop, { recursive: true });
    expect(await resolveBinary(target, { manifest, cacheDir: cache })).toBe(bin);
  });

  it('refuses a drop or a pull whose bytes the manifest does not list, naming what to set', async () => {
    const drop = await tmp();
    await fs.mkdir(path.join(drop, 'linux-x64'));
    await fs.writeFile(path.join(drop, 'linux-x64', 'zip-ties-client'), 'tampered');
    const pulled: string[] = [];
    const fetchFn = (async (url: string) => { pulled.push(String(url)); return new Response('', { status: 404 }); }) as unknown as typeof fetch;
    const err = await resolveBinary(target, { manifest, directory: drop, cacheDir: await tmp(), pull: true, fetch: fetchFn }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BinaryUnavailable);
    expect(String(err)).toMatch(/patapscoRemote\.backend\.directory/);
    expect(String(err)).toMatch(/sha256 is/);
    expect(pulled[0]).toBe('https://reg.example/v2/p/zip-ties-client/manifests/0.1.0-abc');
  });

  it('takes bytes from the editor, checked like any other', async () => {
    const problems: string[] = [];
    expect(await verifiedBytes(target, { manifest, cacheDir: await tmp(), peer: async () => good })).toEqual(good);
    expect(await verifiedBytes(target, { manifest, cacheDir: await tmp(), peer: async () => Buffer.from('bad') }, problems)).toBeUndefined();
    expect(problems.join()).toMatch(/the editor/);
    expect(await verifiedBytes(target, { cacheDir: await tmp(), peer: async () => good })).toBeUndefined();
  });

  it('a remote asks the editor before pulling itself, and pulls only when the editor has nothing', async () => {
    const pulled: string[] = [];
    const fetchFn = (async (url: string) => { pulled.push(String(url)); return new Response('', { status: 404 }); }) as unknown as typeof fetch;
    const asked: string[] = [];
    const viaEditor = await findBinary(target, { manifest, cacheDir: await tmp(), pull: true, fetch: fetchFn, peer: async () => { asked.push('peer'); return good; } });
    expect(viaEditor?.from).toBe('peer');
    expect(pulled).toEqual([]);
    const problems: string[] = [];
    const none = await findBinary(target, { manifest, cacheDir: await tmp(), pull: true, fetch: fetchFn, peer: async () => { throw new Error('offline'); } }, problems);
    expect(none).toBeUndefined();
    expect(pulled.length).toBeGreaterThan(0);
    expect(problems.join('\n')).toMatch(/the editor: offline/);
  });

  it('a binary a platform VSIX carries comes first, checked by that build\'s own manifest', async () => {
    const ext = await tmp();
    const other = Buffer.from('#!/bin/sh\necho other build\n');
    const own = path.join(ext, 'patapscoai.patapsco-remote-workspace-0.2.0');
    const sibling = path.join(ext, 'patapscoai.remote-0.3.0-linux-x64');
    await fs.mkdir(path.join(own, 'bin'), { recursive: true });
    await fs.writeFile(path.join(own, 'bin', 'manifest.json'), JSON.stringify(manifest));
    await fs.mkdir(path.join(sibling, 'bin', 'linux-x64'), { recursive: true });
    const theirs = { ...manifest, tag: '0.3.0-def', files: { 'linux-x64': sha256(other) } };
    await fs.writeFile(path.join(sibling, 'bin', 'manifest.json'), JSON.stringify(theirs));
    await fs.writeFile(path.join(sibling, 'bin', 'linux-x64', 'zip-ties-client'), other);
    await fs.mkdir(path.join(ext, 'someone.else-1.0.0', 'bin', 'linux-x64'), { recursive: true });
    const bundled = await siblingBundles(own);
    expect(bundled.map((b) => path.basename(path.dirname(b.dir)))).toEqual(['patapscoai.patapsco-remote-workspace-0.2.0', 'patapscoai.remote-0.3.0-linux-x64']);
    const peer = async (): Promise<Uint8Array> => { throw new Error('not asked'); };
    const found = await findBinary(target, { manifest, bundled, cacheDir: await tmp(), peer });
    expect(found?.from).toBe('bundled');
    expect(found?.manifest.tag).toBe('0.3.0-def');
    const cache = await tmp();
    const bin = await resolveBinary(target, { manifest, bundled, cacheDir: cache });
    expect(bin).toBe(path.join(cache, '0.3.0-def', 'linux-x64', 'zip-ties-client'));
  });

  it('locally: explicit path, then bundled, then the drop folder, then the cache', async () => {
    const ext = await tmp();
    await fs.mkdir(path.join(ext, 'bin', 'linux-x64'), { recursive: true });
    await fs.writeFile(path.join(ext, 'bin', 'manifest.json'), JSON.stringify(manifest));
    await fs.writeFile(path.join(ext, 'bin', 'linux-x64', 'zip-ties-client'), good);
    const drop = await tmp();
    await fs.mkdir(path.join(drop, 'linux-x64'));
    await fs.writeFile(path.join(drop, 'linux-x64', 'zip-ties-client'), good);
    const bundled = await siblingBundles(ext, /^$/);
    expect((await findBinary(target, { manifest, bundled, directory: drop, cacheDir: await tmp() }))?.from).toBe('bundled');
    expect((await findBinary(target, { manifest, directory: drop, cacheDir: await tmp() }))?.from).toBe('directory');
  });

  it('pulls from a mirror with the manifest\'s tag', () => {
    expect(pullFrom(manifest)).toEqual({ registry: 'reg.example', repository: 'p/zip-ties-client', ref: '0.1.0-abc' });
    expect(pullFrom(manifest, 'mirror.example/x/zip-ties-client')).toEqual({ registry: 'mirror.example', repository: 'x/zip-ties-client', ref: '0.1.0-abc' });
    expect(pullFrom({ ...manifest, tag: undefined })).toBeUndefined();
  });
});
