import { describe, it, expect, vi } from 'vitest';
import { openTunnel } from './openTunnel';
import { TunnelAuthError, type Clock, type Logger, type TunnelChannel, type TunnelTransport } from '../ports';

const noopLogger: Logger = { debug() {}, info() {}, warn() {}, error() {} };
const instantClock: Clock = { sleep: async () => {} };
const fakeChannel = (): TunnelChannel => ({
  onMessage() {}, onClose() {}, onEnd() {}, send() {}, close() {},
});

const base = {
  baseUrl: 'ws://host/connect',
  tunnelClass: 'terminal',
  token: 'pat',
  logger: noopLogger,
  clock: instantClock,
};

describe('openTunnel', () => {
  it('mints an OTP, authorizes (PAT header + ?t=otp), and opens once on success', async () => {
    const open = vi.fn(async () => fakeChannel());
    const mintOTP = vi.fn(async () => 'otp1');
    const transport: TunnelTransport = { open };

    const ch = await openTunnel({ ...base, mintOTP, transport });

    expect(ch).toBeDefined();
    expect(mintOTP).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledTimes(1);
    const [url, headers] = open.mock.calls[0];
    expect(url).toBe('ws://host/connect?t=otp1');
    expect(headers.Authorization).toBe('Bearer pat');
    expect(headers['X-PatapscoAI-Token']).toBe('pat');
  });

  it('retries on TunnelAuthError with a fresh OTP, clearing the cache, then succeeds', async () => {
    let attempt = 0;
    const open = vi.fn(async () => {
      if (attempt++ === 0) throw new TunnelAuthError('closed before open: 401');
      return fakeChannel();
    });
    const mintOTP = vi.fn(async () => `otp${attempt}`);
    const clearCachedOTP = vi.fn();

    const ch = await openTunnel({ ...base, mintOTP, clearCachedOTP, transport: { open }, maxRetries: 3 });

    expect(ch).toBeDefined();
    expect(open).toHaveBeenCalledTimes(2);
    expect(mintOTP).toHaveBeenCalledTimes(2); // fresh OTP per attempt
    expect(clearCachedOTP).toHaveBeenCalledTimes(1);
  });

  it('does NOT retry on a non-auth error', async () => {
    const open = vi.fn(async () => { throw new Error('network down'); });
    const mintOTP = vi.fn(async () => 'otp');

    await expect(openTunnel({ ...base, mintOTP, transport: { open } })).rejects.toThrow('network down');
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('gives up after maxRetries consecutive auth failures', async () => {
    const open = vi.fn(async () => { throw new TunnelAuthError('401'); });
    const mintOTP = vi.fn(async () => 'otp');

    await expect(
      openTunnel({ ...base, mintOTP, transport: { open }, maxRetries: 3 }),
    ).rejects.toBeInstanceOf(TunnelAuthError);
    expect(open).toHaveBeenCalledTimes(3);
  });
});
