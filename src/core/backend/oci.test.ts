import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { parseRegistry, pullBinary, unpackLayer } from './oci.js';

const digest = (b: Uint8Array | string) => `sha256:${createHash('sha256').update(b).digest('hex')}`;

function tarOf(name: string, body: Buffer): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0, 'utf8');
  header.write('0000755\0', 100);
  header.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124);
  header.write('0', 156);
  header.write('ustar\0', 257);
  return Buffer.concat([header, body, Buffer.alloc((512 - (body.length % 512)) % 512), Buffer.alloc(1024)]);
}

/** A registry that wants a token, serving one index with linux/amd64 and darwin/arm64. */
function registry(opts: { tamper?: boolean; user?: string } = {}) {
  const blobs = new Map<string, Buffer>();
  const manifests = new Map<string, string>();
  const put = (os: string, arch: string, content: string) => {
    const layer = gzipSync(tarOf(`zip-ties-client-${os}-${arch}/zip-ties-client`, Buffer.from(content)));
    const d = digest(layer);
    blobs.set(d, opts.tamper ? Buffer.concat([layer, Buffer.from('x')]) : layer);
    const m = JSON.stringify({ mediaType: 'application/vnd.oci.image.manifest.v1+json', layers: [{ digest: d, annotations: { 'org.opencontainers.image.title': `zip-ties-client-${os}-${arch}.tar.gz` } }] });
    manifests.set(digest(m), m);
    return { digest: digest(m), platform: { os, architecture: arch } };
  };
  const index = JSON.stringify({ manifests: [put('linux', 'amd64', 'ELF linux'), put('darwin', 'arm64', 'MACHO darwin')] });
  manifests.set('0.1.0-abc', index);
  const seen: Array<{ url: string; auth?: string }> = [];
  const fetchFn = (async (input: string | URL, init?: { headers?: Record<string, string> }) => {
    const url = String(input);
    const auth = init?.headers?.Authorization;
    seen.push({ url, auth });
    if (url.startsWith('https://auth.example/token')) {
      const q = new URL(url).searchParams;
      if (q.get('scope') !== 'repository:p/zip-ties-client:pull') return new Response('', { status: 400 });
      if (opts.user && auth !== `Basic ${Buffer.from(opts.user).toString('base64')}`) return new Response('', { status: 401 });
      return Response.json({ token: 'tok' });
    }
    if (auth !== 'Bearer tok') {
      return new Response('', { status: 401, headers: { 'www-authenticate': 'Bearer realm="https://auth.example/token",service="reg",scope="repository:p/zip-ties-client:pull"' } });
    }
    const m = /\/v2\/p\/zip-ties-client\/(manifests|blobs)\/(.+)$/.exec(url);
    const body = m?.[1] === 'manifests' ? manifests.get(m[2]) : m ? blobs.get(m[2]) : undefined;
    return body === undefined ? new Response('', { status: 404 }) : new Response(body, { status: 200 });
  }) as typeof fetch;
  return { fetchFn, seen };
}

describe('pulling zip-ties-client from a registry', () => {
  it('takes the token the registry asks for, then index → platform → its tar.gz layer', async () => {
    const reg = registry();
    const bytes = await pullBinary({ registry: 'reg.example', repository: 'p/zip-ties-client', ref: '0.1.0-abc', os: 'darwin', arch: 'arm64', fetch: reg.fetchFn });
    expect(Buffer.from(bytes).toString()).toBe('MACHO darwin');
    expect(reg.seen.filter((s) => s.url.includes('/token')).length).toBe(1);
    const linux = await pullBinary({ registry: 'reg.example', repository: 'p/zip-ties-client', ref: '0.1.0-abc', os: 'linux', arch: 'x64', fetch: reg.fetchFn });
    expect(Buffer.from(linux).toString()).toBe('ELF linux');
  });

  it('refuses a blob that does not hash to its digest, and a platform that is not there', async () => {
    const reg = registry({ tamper: true });
    await expect(pullBinary({ registry: 'reg.example', repository: 'p/zip-ties-client', ref: '0.1.0-abc', os: 'linux', arch: 'x64', fetch: reg.fetchFn })).rejects.toThrow(/hashes/);
    await expect(pullBinary({ registry: 'reg.example', repository: 'p/zip-ties-client', ref: '0.1.0-abc', os: 'win32', arch: 'x64', fetch: registry().fetchFn })).rejects.toThrow(/no windows\/amd64/);
  });

  it('a manifest asked for by digest must hash to it', async () => {
    const reg = registry();
    await expect(pullBinary({ registry: 'reg.example', repository: 'p/zip-ties-client', ref: `sha256:${'0'.repeat(64)}`, os: 'linux', arch: 'x64', fetch: reg.fetchFn })).rejects.toThrow(/404/);
  });

  it('sends saved credentials to the token endpoint of a private registry', async () => {
    const reg = registry({ user: 'robot:secret' });
    await expect(pullBinary({ registry: 'reg.example', repository: 'p/zip-ties-client', ref: '0.1.0-abc', os: 'linux', arch: 'x64', fetch: reg.fetchFn })).rejects.toThrow(/token request/);
    const bytes = await pullBinary({ registry: 'reg.example', repository: 'p/zip-ties-client', ref: '0.1.0-abc', os: 'linux', arch: 'x64', auth: 'robot:secret', fetch: reg.fetchFn });
    expect(Buffer.from(bytes).toString()).toBe('ELF linux');
  });

  it('reads a mirror override and leaves a bare binary layer as it is', () => {
    expect(parseRegistry('mirror.example/team/zip-ties-client')).toEqual({ registry: 'mirror.example', repository: 'team/zip-ties-client' });
    expect(parseRegistry('http://127.0.0.1:5000/z')).toEqual({ registry: 'http://127.0.0.1:5000', repository: 'z' });
    expect(parseRegistry('just-a-host')).toBeUndefined();
    expect(Buffer.from(unpackLayer(Buffer.from('\x7fELF'))).toString()).toBe('\x7fELF');
  });
});
