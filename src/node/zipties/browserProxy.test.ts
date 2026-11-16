import { afterEach, describe, expect, it } from 'vitest';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { localizeCookie, rewriteOrigin, startBrowserProxy } from './browserProxy.js';

const servers: http.Server[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

async function serve(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

describe('localizeCookie', () => {
  it('drops Domain and Secure, and turns SameSite=None into Lax', () => {
    expect(localizeCookie('zt=abc; Path=/; Domain=zt.example.com; Secure; HttpOnly')).toBe('zt=abc; Path=/; HttpOnly');
    expect(localizeCookie('zt=abc; SameSite=None; Secure')).toBe('zt=abc; SameSite=Lax');
  });
});

describe('rewriteOrigin', () => {
  it('moves a URL to the proxy origin', () => {
    expect(
      rewriteOrigin('https://zt.example.com:8443/#authorize?x=1', 'https://zt.example.com:8443', 'http://127.0.0.1:9999'),
    ).toBe('http://127.0.0.1:9999/#authorize?x=1');
  });
});

describe('startBrowserProxy', () => {
  it('stays out of the way when the browser can verify the server', async () => {
    expect(await startBrowserProxy('https://zt.example.com', {})).toBeUndefined();
  });

  it('forwards pages, cookies and origins through loopback', async () => {
    const seen: string[] = [];
    const remote = await serve((req, res) => {
      const base = `http://${req.headers.host}`;
      let body = '';
      req.on('data', (chunk: Buffer) => { body += chunk.toString('utf8'); });
      req.on('end', () => {
        seen.push(`${req.method} ${req.url} ${req.headers.origin ?? ''} ${body}`);
        if (req.url?.startsWith('/api/')) {
          res.writeHead(200, {
            'Content-Type': 'text/plain',
            Location: `${base}/after?x=1`,
            'Set-Cookie': 'zt=abc; Path=/; Domain=localhost; Secure',
          });
          res.end('ok');
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'text/html',
          'Content-Security-Policy': `default-src ${base}`,
        });
        res.end(`<script>fetch('${base}/api/x')</script>`);
      });
    });

    const proxy = (await startBrowserProxy(remote, { insecure: true }))!;
    const local = proxy.localOrigin;
    expect(proxy.remoteOrigin).toBe(remote);

    const page = await fetch(`${local}/`);
    expect(page.headers.get('content-security-policy')).toBe(`default-src ${local}`);
    expect(await page.text()).toContain(`${local}/api/x`);

    const answer = await fetch(`${local}/api/x`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', Origin: local },
      body: '{}',
    });
    expect(answer.headers.get('set-cookie')).toBe('zt=abc; Path=/');
    expect(answer.headers.get('location')).toBe(`${local}/after?x=1`);
    await answer.text();

    expect(seen[0]).toBe('GET /  ');
    expect(seen[1]).toBe(`POST /api/x ${remote} {}`);

    await proxy.close();
  });
});
