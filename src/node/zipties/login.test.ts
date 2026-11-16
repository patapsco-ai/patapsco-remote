import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { loginWithBrowser } from './login.js';

const endpoint = {
  server: 'http://127.0.0.1:9', api: '/api/v1', via: 'direct' as const,
  auth: { authorize: '/api/v1/access-tokens/authorize', redeem: '/api/v1/access-tokens/redeem', consent: '/#authorize' },
};

describe('loginWithBrowser', () => {
  it('stops waiting for the browser when cancelled, and frees its listener', async () => {
    const cancel = new AbortController();
    let callback = '';
    const login = loginWithBrowser({
      endpoint, name: 't', signal: cancel.signal,
      open: (u) => { callback = new URL(u.replace('/#authorize?', '/?')).searchParams.get('redirect_uri') ?? ''; },
    });
    await new Promise((r) => setTimeout(r, 50));
    cancel.abort();
    await expect(login).rejects.toThrow('sign-in cancelled');
    await expect(fetch(callback)).rejects.toThrow();
  });

  it('hands the browser a forwarded loopback address when the host is remote', async () => {
    const cancel = new AbortController();
    let opened = '';
    const login = loginWithBrowser({
      endpoint, name: 't', signal: cancel.signal,
      externalize: async (u) => u.replace('127.0.0.1', 'localhost').replace(/:\d+\//, ':45678/'),
      open: (u) => { opened = u; },
    });
    await new Promise((r) => setTimeout(r, 50));
    cancel.abort();
    await login.catch(() => {});
    expect(new URL(opened.replace('/#authorize?', '/?')).searchParams.get('redirect_uri')).toBe('http://127.0.0.1:45678/cb');
  });

  it('redeems a code the person pastes when the browser never reaches the listener', async () => {
    let redeemed: { code?: string; code_verifier?: string } = {};
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => { redeemed = JSON.parse(body); res.writeHead(201, { 'Content-Type': 'application/json' }).end('{"token":"ztk_pasted"}'); });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      let paste: (code: string) => void = () => {};
      const login = loginWithBrowser({
        endpoint: { ...endpoint, server: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }, name: 't',
        pasted: new Promise((r) => { paste = r; }),
        open: () => {},
      });
      await new Promise((r) => setTimeout(r, 50));
      paste('  abc123 \n');
      expect((await login).token).toBe('ztk_pasted');
      expect(redeemed.code).toBe('abc123');
      expect(redeemed.code_verifier).toBeTruthy();
    } finally {
      server.close();
    }
  });
});
