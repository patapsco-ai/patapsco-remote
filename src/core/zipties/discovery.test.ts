import { describe, expect, it } from 'vitest';
import { apiUrl, authUrl, discoveryRoot, parseDiscovery } from './discovery.js';

const PLATFORM = {
  service: 'zip-ties', hosted_by: 'patapsco', api: '/zip-ties/api/v1',
  auth: { authorize: '/api/v1/platform/api-tokens/authorize', redeem: '/api/v1/platform/api-tokens/redeem', consent: '/#authorize' },
};
const GATEWAY = {
  service: 'zip-ties', api: '/api/v1',
  auth: { authorize: '/api/v1/access-tokens/authorize', redeem: '/api/v1/access-tokens/redeem', consent: '/#authorize' },
};

describe('discovery', () => {
  it('a platform URL given with its /zip-ties prefix resolves to the origin, as the bare origin does', () => {
    for (const server of ['https://pai.example.com/zip-ties', 'https://pai.example.com']) {
      const e = parseDiscovery(server, PLATFORM, 'https://pai.example.com/zip-ties/api/v1/discovery')!;
      expect(e.via).toBe('platform');
      expect(apiUrl(e, '/deployments')).toBe('https://pai.example.com/zip-ties/api/v1/deployments');
      expect(authUrl(e, e.auth.consent)).toBe('https://pai.example.com/#authorize');
    }
  });

  it('a gateway behind a proxy that does not know about it keeps the proxy prefix', () => {
    const e = parseDiscovery('https://h.example.com/zt', GATEWAY, 'https://h.example.com/zt/api/v1/discovery')!;
    expect(apiUrl(e, '/whoami')).toBe('https://h.example.com/zt/api/v1/whoami');
    expect(e.via).toBe('direct');
  });

  it('a document served somewhere its api does not explain falls back to the server as given', () => {
    expect(discoveryRoot('https://pai.example.com/api/v1/discovery', '/zip-ties/api/v1')).toBeUndefined();
    expect(parseDiscovery('https://h.example.com', GATEWAY, 'https://elsewhere/x')!.server).toBe('https://h.example.com');
  });
});
