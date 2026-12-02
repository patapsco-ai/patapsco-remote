import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import * as tls from 'node:tls';
import type { AddressInfo } from 'node:net';
import { httpFetch, describeError, expandHome, loadCaCerts, tlsOptionsFor } from './http.js';

/**
 * The insecure transport is exercised over plain HTTP here: `insecure: true`
 * selects the `node:http`/`node:https` path regardless of scheme, so every
 * branch (redirects, streaming, bodies, abort) is covered without shipping a
 * test certificate and private key in the repo. The TLS flag itself is a single
 * `rejectUnauthorized` option on that same path.
 */

const servers: http.Server[] = [];

afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

async function serve(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

describe('httpFetch', () => {
  it('delegates to the platform fetch when not marked insecure', async () => {
    const base = await serve((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
    const resp = await httpFetch(`${base}/`);
    expect(resp.ok).toBe(true);
    expect(resp.status).toBe(200);
    await expect(resp.json()).resolves.toEqual({ ok: true });
  });

  it('reads status, headers and json on the insecure path', async () => {
    const base = await serve((_req, res) => {
      res.writeHead(201, { 'Content-Type': 'application/json', 'X-Trace': 'abc' });
      res.end('{"pods":[]}');
    });
    const resp = await httpFetch(`${base}/`, { insecure: true });
    expect(resp.ok).toBe(true);
    expect(resp.status).toBe(201);
    expect(resp.headers.get('x-trace')).toBe('abc');
    expect(resp.headers.get('X-Trace')).toBe('abc');
    expect(resp.headers.get('nope')).toBeNull();
    await expect(resp.json()).resolves.toEqual({ pods: [] });
  });

  it('sends a POST body with an explicit Content-Length', async () => {
    let seen = '';
    let contentLength: string | undefined;
    const base = await serve((req, res) => {
      contentLength = req.headers['content-length'];
      req.on('data', (c: Buffer) => { seen += c.toString('utf8'); });
      req.on('end', () => { res.writeHead(200); res.end('{}'); });
    });
    const body = JSON.stringify({ name: 'pod-1' });
    const resp = await httpFetch(`${base}/`, { method: 'POST', body, insecure: true });
    expect(resp.status).toBe(200);
    expect(seen).toBe(body);
    expect(contentLength).toBe(String(Buffer.byteLength(body)));
  });

  it('marks non-2xx as not ok and still exposes the body', async () => {
    const base = await serve((_req, res) => {
      res.writeHead(503);
      res.end('upstream is down');
    });
    const resp = await httpFetch(`${base}/`, { insecure: true });
    expect(resp.ok).toBe(false);
    expect(resp.status).toBe(503);
    await expect(resp.text()).resolves.toBe('upstream is down');
  });

  it('follows redirects by default', async () => {
    const base = await serve((req, res) => {
      if (req.url === '/start') {
        res.writeHead(302, { Location: '/end' });
        res.end();
        return;
      }
      res.writeHead(200);
      res.end('arrived');
    });
    const resp = await httpFetch(`${base}/start`, { insecure: true });
    expect(resp.status).toBe(200);
    await expect(resp.text()).resolves.toBe('arrived');
  });

  it('downgrades POST to GET and drops the body across a 302', async () => {
    let method = '';
    let received = '';
    const base = await serve((req, res) => {
      if (req.url === '/start') {
        res.writeHead(302, { Location: '/end' });
        res.end();
        return;
      }
      method = req.method ?? '';
      req.on('data', (c: Buffer) => { received += c.toString('utf8'); });
      req.on('end', () => { res.writeHead(200); res.end('ok'); });
    });
    await httpFetch(`${base}/start`, { method: 'POST', body: 'payload', insecure: true });
    expect(method).toBe('GET');
    expect(received).toBe('');
  });

  it('preserves method and body across a 307', async () => {
    let method = '';
    let received = '';
    const base = await serve((req, res) => {
      if (req.url === '/start') {
        res.writeHead(307, { Location: '/end' });
        res.end();
        return;
      }
      method = req.method ?? '';
      req.on('data', (c: Buffer) => { received += c.toString('utf8'); });
      req.on('end', () => { res.writeHead(200); res.end('ok'); });
    });
    await httpFetch(`${base}/start`, { method: 'POST', body: 'payload', insecure: true });
    expect(method).toBe('POST');
    expect(received).toBe('payload');
  });

  it('surfaces the redirect instead of following it when redirect is manual', async () => {
    let endHits = 0;
    const base = await serve((req, res) => {
      if (req.url === '/start') {
        res.writeHead(302, { Location: '/end' });
        res.end();
        return;
      }
      endHits++;
      res.writeHead(200);
      res.end('ok');
    });
    // This is what the native-upload path depends on: an auth proxy bouncing
    // the POST must fail loudly, not silently succeed as a followed GET.
    const resp = await httpFetch(`${base}/start`, { redirect: 'manual', insecure: true });
    expect(resp.status).toBe(302);
    expect(resp.headers.get('location')).toBe('/end');
    expect(endHits).toBe(0);
  });

  it('streams the body incrementally for SSE', async () => {
    const base = await serve((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: one\n\n');
      setTimeout(() => {
        res.write('data: two\n\n');
        res.end();
      }, 10);
    });
    const resp = await httpFetch(`${base}/`, { insecure: true });
    expect(resp.body).not.toBeNull();

    const reader = resp.body!.getReader();
    const decoder = new TextDecoder();
    const frames: string[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) frames.push(decoder.decode(value));
    }
    expect(frames.join('')).toBe('data: one\n\ndata: two\n\n');
    // The SSE caller reads `.body` twice — a null check, then getReader().
    expect(frames.length).toBeGreaterThan(1);
  });

  it('rejects with AbortError when the signal fires', async () => {
    const base = await serve((_req, res) => {
      res.writeHead(200);
      // Never ends — only the abort can settle this.
      res.write('partial');
    });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 10);
    await expect(
      httpFetch(`${base}/`, { insecure: true, signal: controller.signal })
        .then((r) => r.text()),
    ).rejects.toThrow(/abort/i);
  });

  it('rejects immediately when the signal is already aborted', async () => {
    const base = await serve((_req, res) => { res.writeHead(200); res.end('never'); });
    await expect(
      httpFetch(`${base}/`, { insecure: true, signal: AbortSignal.abort() }),
    ).rejects.toThrow(/abort/i);
  });
});

describe('describeError', () => {
  it('unwraps the cause that Node fetch hides behind "fetch failed"', () => {
    // Exactly the shape Node produces for a self-signed server, which is what
    // the tree used to render as a bare, undiagnosable "fetch failed".
    const cause = Object.assign(new Error('self signed certificate'), {
      code: 'DEPTH_ZERO_SELF_SIGNED_CERT',
    });
    const err = new TypeError('fetch failed', { cause });
    expect(describeError(err)).toBe('fetch failed: DEPTH_ZERO_SELF_SIGNED_CERT');
  });

  it('prefers the code over the message at every level', () => {
    const cause = Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:443'), {
      code: 'ECONNREFUSED',
    });
    expect(describeError(new TypeError('fetch failed', { cause }))).toBe('fetch failed: ECONNREFUSED');
  });

  it('falls back to the message when there is no cause', () => {
    expect(describeError(new Error('No credential'))).toBe('No credential');
  });

  it('does not repeat an identical message down the chain', () => {
    const cause = new Error('boom');
    expect(describeError(new Error('boom', { cause }))).toBe('boom');
  });

  it('terminates on a cyclic cause chain', () => {
    const a = new Error('a');
    const b = new Error('b');
    (a as { cause?: unknown }).cause = b;
    (b as { cause?: unknown }).cause = a;
    expect(describeError(a)).toBe('a: b');
  });

  it('stringifies non-Error rejections', () => {
    expect(describeError('plain string')).toBe('plain string');
  });
});

/**
 * PEM parsing and trust-store assembly. The certificates here only need the
 * BEGIN/END framing that `loadCaCerts` splits on — the handshake itself is
 * Node's job and is covered by the live checks, not by fixture certs in git.
 */
describe('CA bundles', () => {
  const pem = (name: string): string =>
    `-----BEGIN CERTIFICATE-----\n${Buffer.from(name).toString('base64')}\n-----END CERTIFICATE-----`;

  let dir = '';
  const tmp = async (): Promise<string> => {
    dir ||= await fs.mkdtemp(path.join(os.tmpdir(), 'ca-test-'));
    return dir;
  };
  afterEach(async () => {
    if (dir) await fs.rm(dir, { recursive: true, force: true });
    dir = '';
  });

  it('reads a single-certificate PEM file', async () => {
    const d = await tmp();
    const file = path.join(d, 'ca.pem');
    await fs.writeFile(file, pem('root-a'));
    await expect(loadCaCerts(file)).resolves.toEqual([pem('root-a')]);
  });

  it('splits a concatenated bundle into discrete certificates', async () => {
    const d = await tmp();
    const file = path.join(d, 'bundle.pem');
    await fs.writeFile(file, `${pem('root-a')}\n${pem('root-b')}\n`);
    await expect(loadCaCerts(file)).resolves.toEqual([pem('root-a'), pem('root-b')]);
  });

  it('reads every certificate in a directory, ignoring unrelated files', async () => {
    const d = await tmp();
    await fs.writeFile(path.join(d, 'a.pem'), pem('root-a'));
    await fs.writeFile(path.join(d, 'b.crt'), pem('root-b'));
    await fs.writeFile(path.join(d, 'notes.txt'), 'not a certificate');
    await expect(loadCaCerts(d)).resolves.toEqual([pem('root-a'), pem('root-b')]);
  });

  it('re-reads when the file changes on disk', async () => {
    const d = await tmp();
    const file = path.join(d, 'ca.pem');
    await fs.writeFile(file, pem('root-a'));
    await expect(loadCaCerts(file)).resolves.toEqual([pem('root-a')]);

    // Rotate the cert; mtime must invalidate the cache without a reload.
    await fs.writeFile(file, pem('root-rotated'));
    await fs.utimes(file, new Date(Date.now() + 2000), new Date(Date.now() + 2000));
    await expect(loadCaCerts(file)).resolves.toEqual([pem('root-rotated')]);
  });

  it('fails loudly on a missing path or a file with no certificates', async () => {
    const d = await tmp();
    await expect(loadCaCerts(path.join(d, 'absent.pem'))).rejects.toThrow();
    const junk = path.join(d, 'junk.pem');
    await fs.writeFile(junk, 'just some text');
    await expect(loadCaCerts(junk)).rejects.toThrow(/No PEM certificates/);
  });

  it('expands a leading ~', () => {
    expect(expandHome('~')).toBe(os.homedir());
    expect(expandHome('~/certs/ca.pem')).toBe(path.join(os.homedir(), 'certs/ca.pem'));
    expect(expandHome('/abs/ca.pem')).toBe('/abs/ca.pem');
    expect(expandHome('rel/ca.pem')).toBe('rel/ca.pem');
  });
});

describe('tlsOptionsFor', () => {
  it('is empty for a server with no TLS overrides', async () => {
    await expect(tlsOptionsFor({})).resolves.toEqual({});
  });

  it('disables verification when insecure is set', async () => {
    await expect(tlsOptionsFor({ insecure: true })).resolves.toEqual({ rejectUnauthorized: false });
  });

  it('adds the CA to the default roots instead of replacing them', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ca-opts-'));
    const file = path.join(dir, 'ca.pem');
    const cert = '-----BEGIN CERTIFICATE-----\nQ0E=\n-----END CERTIFICATE-----';
    await fs.writeFile(file, cert);
    try {
      const opts = await tlsOptionsFor({ caCertPath: file });
      // Verification stays on — this is the whole point of the CA route.
      expect(opts.rejectUnauthorized).toBeUndefined();
      expect(opts.ca).toContain(cert);
      // Node's `ca` REPLACES the defaults, so the public roots must be re-seeded
      // or every normally-valid server would start failing.
      expect(opts.ca!.length).toBe(tls.rootCertificates.length + 1);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('takes the CA as PEM text, so a host without the file never writes one', async () => {
    const cert = '-----BEGIN CERTIFICATE-----\nQ0E=\n-----END CERTIFICATE-----';
    const opts = await tlsOptionsFor({ caPem: cert });
    expect(opts.rejectUnauthorized).toBeUndefined();
    expect(opts.ca).toContain(cert);
    expect(opts.ca!.length).toBe(tls.rootCertificates.length + 1);
    await expect(tlsOptionsFor({ caPem: 'not a certificate' })).rejects.toThrow(/No PEM certificates/);
  });

  it('lets insecure win over a CA path', async () => {
    await expect(
      tlsOptionsFor({ insecure: true, caCertPath: '/does/not/exist.pem' }),
    ).resolves.toEqual({ rejectUnauthorized: false });
  });
});
