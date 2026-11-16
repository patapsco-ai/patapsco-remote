import { describe, expect, it } from 'vitest';
import type { Credential } from '../core/credentials/store.js';
import { discoverZipTies } from './discovery.js';
import { ZipTiesClient } from './api.js';
import { ZtChat, type ZtChatEvents } from './chat.js';
import { feedFor } from './feed.js';

// Opt-in proof against a REAL server: ZT_LIVE_SERVER + ZT_LIVE_TOKEN (and ZT_LIVE_AGENT optionally).
// ZT_LIVE_API + ZT_LIVE_VIA skip discovery for a server whose deployed build predates it.
const SERVER = process.env.ZT_LIVE_SERVER;
const TOKEN = process.env.ZT_LIVE_TOKEN;
const AGENT = process.env.ZT_LIVE_AGENT;
const API = process.env.ZT_LIVE_API;
const VIA = (process.env.ZT_LIVE_VIA as 'direct' | 'platform' | undefined) ?? 'direct';

const credential = (): Credential => ({
  id: 'live',
  token: TOKEN!,
  server: SERVER!,
  scheme: SERVER!.startsWith('https') ? 'https' : 'http',
  insecure: process.env.ZT_LIVE_INSECURE === '1',
});

async function resolve(): Promise<ZipTiesClient> {
  if (API) {
    return new ZipTiesClient(SERVER!, credential(), {
      server: SERVER!.replace(/\/+$/, ''),
      api: API,
      via: VIA,
      auth: { authorize: '/api/v1/access-tokens/authorize', redeem: '/api/v1/access-tokens/redeem', consent: '/#authorize' },
    });
  }
  const found = await discoverZipTies(SERVER!, credential());
  expect(found.endpoint).toBeTruthy();
  console.log('endpoint:', JSON.stringify(found.endpoint));
  return new ZipTiesClient(SERVER!, credential(), found.endpoint!);
}

function chat(api: ZipTiesClient, dep: string, sessionId?: string): ZtChat {
  const events: ZtChatEvents = { onState: () => {}, onPatch: () => {} };
  return new ZtChat({ api, cwd: '/tmp', permissionPolicy: 'allow_once' }, events, dep, sessionId);
}

describe.skipIf(!SERVER || !TOKEN)('a real zip-ties server', () => {
  it('discovers, lists agents, and follows the feed', async () => {
    const api = await resolve();
    expect((await api.whoami()).id).toBeTruthy();
    const deps = await api.deployments();
    console.log('deployments:', deps.map((d) => `${d.id} ${d.entry_id ?? ''} ${d.status}`).join(', '));
    expect(deps.length).toBeGreaterThan(0);
    const ids = await new Promise<string[]>((resolve) => {
      const stop = feedFor(api).subscribe('deployments', (items) => {
        stop();
        resolve((items as Array<{ id: string }>).map((x) => x.id));
      });
    });
    expect(ids).toContain(deps[0]!.id);
  }, 60_000);

  it.skipIf(!AGENT)('opens a chat, prompts, and replays it on reattach', async () => {
    const api = await resolve();
    const a = chat(api, AGENT!);
    await a.send('Reply with the single word: ping', []);
    const transcript = a.messages.map((m) => [m.role, m.content.trim()]);
    console.log('transcript:', JSON.stringify(transcript));
    expect(transcript[0]).toEqual(['user', 'Reply with the single word: ping']);
    expect(a.messages.some((m) => m.role === 'assistant' && m.content.trim().length > 0)).toBe(true);
    const sid = a.sessionId!;
    a.close();
    const b = chat(api, AGENT!, sid);
    await b.ensureOpen();
    expect(b.messages.some((m) => m.role === 'assistant')).toBe(true);
    b.close();
  }, 120_000);
});
