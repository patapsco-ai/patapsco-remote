import { authorizeTunnel } from './authorizeTunnel.js';
import { TunnelAuthError, type Clock, type Logger, type TunnelChannel, type TunnelTransport } from '../ports.js';

export interface OpenTunnelOptions {
  /** Base WS URL for the tunnel (may already carry query params, e.g. `?ns=`). */
  baseUrl: string;
  /** Tunnel class to mint the OTP for (e.g. `terminal`, `port-forward`). */
  tunnelClass: string;
  /** The caller's PAT — authenticates the principal. */
  token: string;
  /** Mint a fresh single-use OTP for the given tunnel class. */
  mintOTP: (tunnelClass: string) => Promise<string>;
  /** Drop any cached OTP before a retry (the cached one may be stale/raced). */
  clearCachedOTP?: () => void;
  transport: TunnelTransport;
  logger: Logger;
  clock: Clock;
  /** Total attempts before giving up. Default 3. */
  maxRetries?: number;
  /** Human label for logs. */
  label?: string;
}

/**
 * Orchestrate a single authenticated tunnel open, retrying on auth failure.
 *
 * Each attempt mints a fresh OTP, authorizes the request (PAT in headers, OTP
 * in `?t=`), and opens the transport. A {@link TunnelAuthError} (stale/raced
 * OTP, 401/403, closed-before-open) triggers an exponential-backoff retry;
 * any other error aborts immediately. All side effects are injected, so this
 * is fully unit-testable with a fake transport + clock.
 */
export async function openTunnel(opts: OpenTunnelOptions): Promise<TunnelChannel> {
  const { baseUrl, tunnelClass, token, mintOTP, transport, logger, clock } = opts;
  const maxRetries = opts.maxRetries ?? 3;
  const label = opts.label ?? 'remote';

  let lastError: Error | undefined;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    if (attempt > 0) {
      opts.clearCachedOTP?.();
      const delay = Math.min(100 * 2 ** attempt, 10_000);
      logger.warn(`Tunnel auth failed (attempt ${attempt + 1}/${maxRetries}), retrying in ${delay}ms...`);
      await clock.sleep(delay);
    }
    try {
      const otp = await mintOTP(tunnelClass);
      const { url, headers } = authorizeTunnel(baseUrl, otp, token);
      logger.info(`Opening tunnel (${tunnelClass}) to ${label}`);
      return await transport.open(url, headers);
    } catch (err) {
      lastError = err as Error;
      if (!(err instanceof TunnelAuthError)) {
        throw lastError;
      }
    }
  }
  throw lastError ?? new Error('Tunnel connection failed after retries');
}
