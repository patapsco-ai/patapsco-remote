import { mkdtempSync, rmSync } from 'node:fs';
import * as net from 'node:net';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { chromium, type Browser } from 'playwright';
import { afterAll, describe, expect, it } from 'vitest';
import { discoverZipTies } from './discovery.js';
import { ZipTiesClient } from './api.js';
import { ZtChat, type ZtChatEvents } from './chat.js';
import { feedFor } from './feed.js';
import { signIn } from './login.js';
import { trustFor } from './trust.js';

// Opt-in proof of the sign-in a person does from Settings, against a REAL platform with a staging certificate:
// ZT_PLATFORM_URL (e.g. https://platform.example.com/zip-ties), ZT_PLATFORM_USER, ZT_PLATFORM_PASS.
const URL_ = process.env.ZT_PLATFORM_URL;
const USER = process.env.ZT_PLATFORM_USER;
const PASS = process.env.ZT_PLATFORM_PASS;

describe.skipIf(!URL_ || !USER || !PASS)('signing in to a real platform with a URL', () => {
  let browser: Browser | undefined;
  afterAll(async () => { await browser?.close(); });

  /** What the person does in the browser: sign in to the platform if asked, then approve. */
  async function approve(url: string): Promise<void> {
    browser ??= await chromium.launch();
    const page = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
    await page.goto(url);
    const password = page.locator('input[type="password"]');
    const connect = page.getByRole('button', { name: 'Connect' });
    await Promise.race([password.first().waitFor({ timeout: 30_000 }), connect.waitFor({ timeout: 30_000 })]);
    if (await password.first().isVisible()) {
      await page.locator('input[name="username"], input[type="text"]').first().fill(USER!);
      await password.first().fill(PASS!);
      await password.first().press('Enter');
      await password.first().waitFor({ state: 'detached', timeout: 30_000 });
      await page.goto(url);
      await page.reload();
    }
    await connect.click({ timeout: 30_000 });
  }

  it('signs in with verification on, after the person trusts the certificate the platform presents', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'zt-trust-'));
    try {
      const asked = await trustFor(URL_!, undefined, false, dir);
      console.log('asked to trust:', JSON.stringify(asked.untrusted));
      expect(asked.untrusted?.fingerprint).toMatch(/^[0-9A-F:]+$/);
      const trusted = await trustFor(URL_!, undefined, true, dir);
      expect(trusted.caCertPath).toBeTruthy();
      const cred = await signIn(URL_!, { caCertPath: trusted.caCertPath, scope: 'all', name: 'patapsco-remote live test (trusted)', open: (u) => { void approve(u); } });
      expect(cred.caCertPath).toBe(trusted.caCertPath);
      expect(cred.insecure).toBeUndefined();
      const found = await discoverZipTies(`https://${cred.server}`, cred);
      expect((await new ZipTiesClient(`https://${cred.server}`, cred, found.endpoint!).whoami()).id).toBeTruthy();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 180_000);

  it('signs in when the extension host is remote: the browser reaches its listeners only through forwarded ports', async () => {
    const forwards = new Map<number, number>();
    const servers: net.Server[] = [];
    const forward = async (port: number): Promise<number> => {
      const known = forwards.get(port);
      if (known) return known;
      const server = net.createServer((sock) => { const up = net.connect(port, '127.0.0.1'); sock.pipe(up).pipe(sock); up.on('error', () => sock.destroy()); sock.on('error', () => up.destroy()); });
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      servers.push(server);
      const out = (server.address() as net.AddressInfo).port;
      forwards.set(port, out);
      return out;
    };
    const externalize = async (u: string): Promise<string> => {
      const url = new URL(u);
      url.hostname = 'localhost';
      url.port = String(await forward(Number(url.port)));
      return url.toString();
    };
    try {
      const cred = await signIn(URL_!, {
        insecure: true, scope: 'all', name: 'patapsco-remote live test (remote host)', externalize,
        open: (u) => {
          const loopback = /^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(u);
          void (loopback ? externalize(u) : Promise.resolve(u)).then((seen) => approve(seen)).catch((e: unknown) => console.error(`approving: ${String(e)}`));
        },
      });
      expect(cred.token).toBeTruthy();
      expect([...forwards.keys()].length).toBe(1);
    } finally {
      for (const server of servers) server.close();
    }
  }, 180_000);

  it('discovers the platform from its /zip-ties URL, approves in the browser, and reaches the agents', async () => {
    const cred = await signIn(URL_!, { insecure: true, scope: 'all', name: 'patapsco-remote live test', open: (u) => { approve(u).catch((e: unknown) => console.error(`approving in the browser: ${String(e)}`)); } });
    expect(cred.token).toBeTruthy();
    const found = await discoverZipTies(`https://${cred.server}`, cred);
    expect(found.endpoint?.via).toBe('platform');
    const api = new ZipTiesClient(`https://${cred.server}`, cred, found.endpoint!);
    expect((await api.whoami()).id).toBeTruthy();
    const deps = await api.deployments();
    console.log('agents:', deps.map((d) => `${d.name} (${d.status})`).join(', ') || 'none yet');

    if (process.env.ZT_PLATFORM_SOAK === '1') {
      const drops: number[] = [];
      const feed = feedFor(api);
      const stopState = feed.onState((open) => { if (!open) drops.push(Date.now()); });
      const stop = feed.subscribe('deployments', () => {});
      await new Promise((r) => setTimeout(r, 330_000));
      stop();
      stopState();
      expect(drops).toEqual([]);
    }

    if (process.env.ZT_PLATFORM_CHAT === '1') {
      const ready = deps.filter((d) => d.status === 'ready');
      expect(ready.length, 'a ready agent').toBeGreaterThan(0);
      for (const dep of ready) {
        const events: ZtChatEvents = { onState: () => {}, onPatch: () => {} };
        const count = async (): Promise<number> => (await api.sessions()).filter((x) => x.target?.deployment_id === dep!.id).length;
        const before = await count();
        const fresh = new ZtChat({ api, cwd: '/tmp', permissionPolicy: 'allow_once' }, events, dep!.id);
        expect(await count()).toBe(before);
        await fresh.send('Reply with the single word: pong', []);
        const answer = fresh.messages.filter((m) => m.role === 'assistant').map((m) => m.content).join(' ');
        console.log(`${dep!.name} (${fresh.agentInfo?.name ?? '?'} ${fresh.agentInfo?.version ?? ''}) answered: ${answer.slice(0, 200)}`);
        console.log(`accepts: ${JSON.stringify(fresh.capabilities?.promptCapabilities ?? {})}; here: ${fresh.clients.map((c) => `${c.name}#${c.id}`).join(', ')} (me #${fresh.clientId})`);
        expect(answer.toLowerCase()).toContain('pong');
        expect(await count()).toBe(before + 1);
        if (fresh.clientId !== undefined) expect(fresh.clients.some((c) => c.id === fresh.clientId)).toBe(true);
        const sid = fresh.sessionId!;
        fresh.close();
        const again = new ZtChat({ api, cwd: '/tmp', permissionPolicy: 'allow_once' }, events, dep!.id, sid);
        await again.preview();
        expect(again.messages.some((m) => m.content.toLowerCase().includes('pong'))).toBe(true);
        expect(await count()).toBe(before + 1);
        again.close();
        console.log(`chat ${sid} left on ${dep!.name} for you to look at`);
      }
    }

    const live = (await api.sessions()).find((s) => s.state === 'live' && s.target?.deployment_id);
    if (!live) return;
    const before = (await api.sessions()).length;
    const events: ZtChatEvents = { onState: () => {}, onPatch: () => {} };
    const c = new ZtChat({ api, cwd: '/tmp', permissionPolicy: 'allow_once' }, events, live.target!.deployment_id!, live.id);
    await c.preview();
    console.log(`opened ${live.id}: ${c.messages.length} messages, open=${c.open}, here: ${c.clients.map((x) => x.name).join(', ')}`);
    expect(c.messages.length).toBeGreaterThan(0);
    expect((await api.sessions()).length).toBe(before);
    c.close();
  }, 600_000);
});
