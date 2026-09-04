import { describe, expect, it } from 'vitest';
import { AcpAvailability, acpCandidates, declaredAcp, primaryFailure, probeAcp, toWsUrl, transportOrder, type ProbeFailure } from './discover.js';
import type { JsonRpcTransport } from './jsonRpc.js';

const noop: JsonRpcTransport = {
  send: () => {}, onMessage: () => {}, onClose: () => {}, close: () => {},
};

describe('toWsUrl', () => {
  it('maps http schemes onto ws schemes', () => {
    expect(toWsUrl('https://h.test/acp')).toBe('wss://h.test/acp');
    expect(toWsUrl('http://h.test/acp')).toBe('ws://h.test/acp');
  });
  it('leaves a ws URL alone', () => {
    expect(toWsUrl('wss://h.test/acp')).toBe('wss://h.test/acp');
  });
});

describe('acpCandidates', () => {
  it('routes through the BFF deployment path', () => {
    expect(acpCandidates({ serverUrl: 'https://p.test/', namespace: 'ns', name: 'hermes' })).toEqual([
      { url: 'wss://p.test/api/v1/remote-dev/agents/deployments/ns/hermes/acp', source: 'bff', transport: 'websocket' },
    ]);
  });

  it('prefers a pinned URL', () => {
    const c = acpCandidates({ serverUrl: 'https://p.test', namespace: 'ns', name: 'a', configuredUrl: 'https://direct.test/acp' });
    expect(c.map((x) => x.source)).toEqual(['configured', 'bff']);
    expect(c[0].url).toBe('wss://direct.test/acp');
  });

  it('ignores a blank pinned URL', () => {
    expect(acpCandidates({ serverUrl: 'https://p.test', namespace: 'n', name: 'a', configuredUrl: '   ' })).toHaveLength(1);
  });

  it('escapes namespace and name', () => {
    const [c] = acpCandidates({ serverUrl: 'https://p.test', namespace: 'a/b', name: 'c d' });
    expect(c.url).toContain('/deployments/a%2Fb/c%20d/acp');
  });
});

describe('transportOrder', () => {
  it('defaults to WebSocket when nothing is declared', () => {
    expect(transportOrder(undefined)).toEqual(['websocket']);
    expect(transportOrder([])).toEqual(['websocket']);
  });

  it('follows declaration order', () => {
    expect(transportOrder(['http', 'websocket'])).toEqual(['http', 'websocket']);
  });

  it('drops a transport it does not speak but keeps the rest', () => {
    expect(transportOrder(['grpc', 'http'])).toEqual(['http']);
  });

  it('returns nothing when the agent declares only transports it cannot speak', () => {
    expect(transportOrder(['grpc'])).toEqual([]);
    expect(acpCandidates({ serverUrl: 'https://p.test', namespace: 'n', name: 'a', declaredTransports: ['grpc'] })).toEqual([]);
  });

  it('lets an explicit preference override the declaration', () => {
    expect(transportOrder(['websocket'], 'http')).toEqual(['http']);
    expect(transportOrder(['http'], 'websocket')).toEqual(['websocket']);
  });

  it('deduplicates a repeated declaration', () => {
    expect(transportOrder(['http', 'http'])).toEqual(['http']);
  });
});

describe('acpCandidates transports', () => {
  it('emits each declared transport with the matching scheme, in order', () => {
    const c = acpCandidates({
      serverUrl: 'https://p.test', namespace: 'n', name: 'a',
      declaredTransports: ['websocket', 'http'],
    });
    expect(c.map((x) => [x.transport, x.url])).toEqual([
      ['websocket', 'wss://p.test/api/v1/remote-dev/agents/deployments/n/a/acp'],
      ['http', 'https://p.test/api/v1/remote-dev/agents/deployments/n/a/acp'],
    ]);
  });

  it('rewrites a pinned ws URL for the HTTP transport', () => {
    const c = acpCandidates({
      serverUrl: 'https://p.test', namespace: 'n', name: 'a',
      configuredUrl: 'wss://direct.test/acp', preferred: 'http',
    });
    expect(c[0]).toEqual({ url: 'https://direct.test/acp', source: 'configured', transport: 'http' });
  });

  it('tries every candidate of one transport before the next', () => {
    const c = acpCandidates({
      serverUrl: 'https://p.test', namespace: 'n', name: 'a',
      configuredUrl: 'https://direct.test/acp', declaredTransports: ['websocket', 'http'],
    });
    expect(c.map((x) => `${x.transport}:${x.source}`)).toEqual([
      'websocket:configured', 'websocket:bff', 'http:configured', 'http:bff',
    ]);
  });
});

describe('probeAcp', () => {
  const cands = acpCandidates({ serverUrl: 'https://p.test', namespace: 'n', name: 'a', configuredUrl: 'wss://first.test' });

  it('returns the first candidate that connects and handshakes', async () => {
    const tried: string[] = [];
    const res = await probeAcp(cands, (c) => { tried.push(c.url); return Promise.resolve(noop); }, () => Promise.resolve());
    expect(res?.candidate.source).toBe('configured');
    expect(tried).toEqual(['wss://first.test']);
  });

  it('moves on when a candidate will not connect', async () => {
    const res = await probeAcp(
      cands,
      (c) => c.url.includes('first') ? Promise.reject(new Error('refused')) : Promise.resolve(noop),
      () => Promise.resolve(),
    );
    expect(res?.candidate.source).toBe('bff');
  });

  it('closes a transport that connects but is not ACP', async () => {
    let closed = 0;
    const res = await probeAcp(
      cands,
      () => Promise.resolve({ ...noop, close: () => { closed++; } }),
      () => Promise.reject(new Error('not acp')),
    );
    expect(res).toBeNull();
    expect(closed).toBe(cands.length);
  });

  it('returns null when nothing answers', async () => {
    expect(await probeAcp(cands, () => Promise.reject(new Error('down')), () => Promise.resolve())).toBeNull();
  });

  it('redials once after a transient gateway failure', async () => {
    const tried: string[] = [];
    let slept = 0;
    const res = await probeAcp(
      cands,
      (c) => { tried.push(c.url); return tried.length === 1 ? Promise.reject(new Error('Unexpected server response: 502')) : Promise.resolve(noop); },
      () => Promise.resolve(),
      undefined,
      undefined,
      { retryDelayMs: 1500, sleep: (ms) => { slept = ms; return Promise.resolve(); } },
    );
    expect(res?.candidate.source).toBe('configured');
    expect(tried).toEqual(['wss://first.test', 'wss://first.test']);
    expect(slept).toBe(1500);
  });

  it('does not redial a refusal', async () => {
    const tried: string[] = [];
    await probeAcp(cands, (c) => { tried.push(c.url); return Promise.reject(new Error('ECONNREFUSED')); }, () => Promise.resolve(), undefined, undefined, { sleep: () => Promise.resolve() });
    expect(tried).toEqual(cands.map((c) => c.url));
  });
});

describe('AcpAvailability', () => {
  it('is unknown before anything is recorded', () => {
    expect(new AcpAvailability().get('a')).toBeUndefined();
  });

  it('remembers both answers', () => {
    const a = new AcpAvailability();
    a.set('yes', true);
    a.set('no', false);
    expect([a.get('yes'), a.get('no')]).toEqual([true, false]);
  });

  it('expires so an agent that gains ACP is picked up', () => {
    let now = 1_000;
    const a = new AcpAvailability(60_000, () => now);
    a.set('k', false);
    now += 59_000;
    expect(a.get('k')).toBe(false);
    now += 2_000;
    expect(a.get('k')).toBeUndefined();
  });

  it('forgets on demand', () => {
    const a = new AcpAvailability();
    a.set('k', true);
    a.forget('k');
    expect(a.get('k')).toBeUndefined();
  });
});

describe('declaredAcp', () => {
  it('reads the deployment list signal', () => {
    expect(declaredAcp({ acp: { protocol_version: 1 } })).toEqual({ declared: true, protocolVersion: 1, transports: undefined });
  });

  it('treats an absent object as chat-completions only', () => {
    expect(declaredAcp({})).toEqual({ declared: false });
    expect(declaredAcp(undefined)).toEqual({ declared: false });
  });

  it('declares even with no version field', () => {
    expect(declaredAcp({ acp: {} })).toEqual({ declared: true, protocolVersion: undefined, transports: undefined });
  });

  it('carries the declared transports through', () => {
    expect(declaredAcp({ acp: { protocol_version: 1, transports: ['websocket', 'http'] } }))
      .toEqual({ declared: true, protocolVersion: 1, transports: ['websocket', 'http'] });
  });
});

describe('probeAcp diagnostics', () => {
  it('reports a version mismatch loudly, not as "not ACP"', async () => {
    const errors: string[] = [];
    const debugs: string[] = [];
    const mismatch = new Error('agent speaks ACP v2, this client speaks v1');
    mismatch.name = 'AcpVersionMismatchError';
    const res = await probeAcp(
      [{ url: 'wss://h.test/acp', source: 'bff' }],
      () => Promise.resolve(noop),
      () => Promise.reject(mismatch),
      { debug: (m) => debugs.push(m), info: () => {}, warn: () => {}, error: (m) => errors.push(m) },
    );
    expect(res).toBeNull();
    expect(errors.join(' ')).toMatch(/unusable.*ACP v2/);
    expect(debugs.join(' ')).not.toMatch(/is not ACP/);
  });

  it('still reports a plain non-ACP endpoint at debug', async () => {
    const errors: string[] = [];
    const debugs: string[] = [];
    await probeAcp(
      [{ url: 'wss://h.test/acp', source: 'bff' }],
      () => Promise.resolve(noop),
      () => Promise.reject(new Error('unexpected frame')),
      { debug: (m) => debugs.push(m), info: () => {}, warn: () => {}, error: (m) => errors.push(m) },
    );
    expect(debugs.join(' ')).toMatch(/is not ACP/);
    expect(errors).toEqual([]);
  });
});

describe('probeAcp failures', () => {
  const mismatch = (): Error => {
    const e = new Error('agent speaks ACP v2, this client speaks v1');
    e.name = 'AcpVersionMismatchError';
    return e;
  };

  it('marks a version mismatch fatal', async () => {
    const failures: ProbeFailure[] = [];
    await probeAcp([{ url: 'wss://h.test/acp', source: 'bff' }],
      () => Promise.resolve(noop), () => Promise.reject(mismatch()), undefined, failures);
    expect(failures).toEqual([{ url: 'wss://h.test/acp', fatal: true, message: 'agent speaks ACP v2, this client speaks v1' }]);
  });

  it('does not mark a connect failure fatal', async () => {
    const failures: ProbeFailure[] = [];
    await probeAcp([{ url: 'wss://h.test/acp', source: 'bff' }],
      () => Promise.reject(new Error('HTTP 409')), () => Promise.resolve(), undefined, failures);
    expect(failures[0]).toMatchObject({ fatal: false });
    expect(failures[0].message).toMatch(/did not connect \(HTTP 409\)/);
  });

  it('records one entry per candidate, in the order tried', async () => {
    const failures: ProbeFailure[] = [];
    await probeAcp(
      [{ url: 'wss://a/acp', source: 'configured' }, { url: 'wss://b/acp', source: 'bff' }],
      (url) => url.startsWith('wss://a/') ? Promise.reject(new Error('refused')) : Promise.resolve(noop),
      () => Promise.reject(mismatch()), undefined, failures,
    );
    expect(failures.map((f) => f.url)).toEqual(['wss://a/acp', 'wss://b/acp']);
  });

  it('records nothing when a candidate works', async () => {
    const failures: ProbeFailure[] = [];
    await probeAcp([{ url: 'wss://h.test/acp', source: 'bff' }],
      () => Promise.resolve(noop), () => Promise.resolve(), undefined, failures);
    expect(failures).toEqual([]);
  });
});

describe('primaryFailure', () => {
  it('prefers a fatal reason wherever it appears', () => {
    expect(primaryFailure([
      { url: 'a', fatal: false, message: 'a did not connect' },
      { url: 'b', fatal: true, message: 'agent speaks ACP v2' },
      { url: 'c', fatal: false, message: 'c did not connect' },
    ])).toBe('agent speaks ACP v2');
  });

  it('falls back to the first reason when none is fatal', () => {
    expect(primaryFailure([
      { url: 'a', fatal: false, message: 'a did not connect' },
      { url: 'b', fatal: false, message: 'b did not connect' },
    ])).toBe('a did not connect');
  });

  it('reports nothing when nothing failed', () => {
    expect(primaryFailure([])).toBeUndefined();
  });
});
