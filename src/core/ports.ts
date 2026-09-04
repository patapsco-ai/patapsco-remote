/**
 * Core ports (hexagonal boundary).
 *
 * Everything in `src/core/**` is pure business logic and MUST NOT import
 * `vscode` or any host API. Side effects (sockets, clocks, logging, the VS
 * Code window) are reached only through these interfaces, which the
 * `src/vscode/**` adapters (and the CLI harness) implement. This is what
 * makes the connect/tunnel logic unit-testable with fakes.
 */

export interface Logger {
  debug(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string, err?: unknown): void;
}

export interface Clock {
  /** Resolve after `ms` milliseconds. Injected so retry backoff is testable. */
  sleep(ms: number): Promise<void>;
}

/** A single open, bidirectional binary tunnel (one WebSocket's worth). */
export interface TunnelChannel {
  onMessage(cb: (data: Uint8Array) => void): void;
  /** Fired on abnormal close or transport error after the channel opened. */
  onClose(cb: (err?: Error) => void): void;
  /** Fired on clean close (code 1000). */
  onEnd(cb: () => void): void;
  send(data: Uint8Array): void;
  close(): void;
}

/** Opens an already-authorized tunnel channel to `url` with `headers`. */
export interface TunnelTransport {
  open(url: string, headers: Record<string, string>): Promise<TunnelChannel>;
}

/**
 * Thrown by a {@link TunnelTransport} when the handshake is rejected for auth
 * reasons (401/403, or closed-before-open). The orchestrator retries on this
 * (the OTP may have been stale/raced); any other error aborts immediately.
 */
export class TunnelAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TunnelAuthError';
  }
}
