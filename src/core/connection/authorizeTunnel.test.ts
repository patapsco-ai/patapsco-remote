import { describe, it, expect } from 'vitest';
import { authorizeTunnel } from './authorizeTunnel';

describe('authorizeTunnel', () => {
  it('puts the PAT in both auth headers and the OTP in ?t=', () => {
    const r = authorizeTunnel('ws://host/connect', 'otp123', 'pat_abc');
    expect(r.url).toBe('ws://host/connect?t=otp123');
    expect(r.headers.Authorization).toBe('Bearer pat_abc');
    expect(r.headers['X-PatapscoAI-Token']).toBe('pat_abc');
  });

  it('appends with & when the base url already has a query string', () => {
    const r = authorizeTunnel('ws://host/connect?ns=default', 'otp', 'pat');
    expect(r.url).toBe('ws://host/connect?ns=default&t=otp');
  });

  it('url-encodes the otp', () => {
    const r = authorizeTunnel('ws://host/c', 'a b/c+d', 'pat');
    expect(r.url).toBe('ws://host/c?t=a%20b%2Fc%2Bd');
  });

  it('regression: never sends the OTP as the bearer (this was the connect bug)', () => {
    const r = authorizeTunnel('ws://host/c', 'theOtp', 'thePat');
    expect(r.headers.Authorization).toBe('Bearer thePat');
    expect(r.headers.Authorization).not.toContain('theOtp');
  });
});
