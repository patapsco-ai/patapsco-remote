import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as https from 'node:https';
import * as os from 'node:os';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import * as tls from 'node:tls';

/**
 * HTTP transport with opt-in TLS trust for self-signed servers.
 *
 * Node's global `fetch` exposes no per-request TLS knob — the only handle is a
 * `dispatcher`, which needs the `undici` package (a WASM HTTP parser that does
 * not survive the esbuild bundle). So the insecure path drops to `node:https`,
 * where `rejectUnauthorized` is a plain request option.
 *
 * The secure path stays on the platform `fetch` verbatim. Servers with real
 * certs — which is every server until someone ticks the box — take exactly the
 * code path they took before this module existed.
 *
 * `process.env.NODE_TLS_REJECT_UNAUTHORIZED` is deliberately NOT used: the
 * extension host is shared with every other installed extension, so flipping it
 * would silently disable certificate checking process-wide.
 */

/**
 * The slice of the `Response` contract this codebase consumes: ok/status for
 * control flow, json()/text() for bodies, a streaming `body` for the chat SSE
 * reader, and headers.get()/type for the native-upload redirect check.
 *
 * A real `Response` is structurally assignable to this, which is what lets the
 * secure path hand back the platform object untouched.
 */
export interface HttpResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly statusText: string;
  readonly type: string;
  readonly headers: { get(name: string): string | null };
  readonly body: ReadableStream<Uint8Array> | null;
  json(): Promise<unknown>;
  text(): Promise<string>;
}

export interface HttpInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  signal?: AbortSignal;
  redirect?: 'follow' | 'manual';
  /** Skip TLS certificate verification for this request. */
  insecure?: boolean;
  /**
   * Extra CA to trust: a PEM file, or a directory of `.pem`/`.crt` files.
   * Verification stays on — this only widens the trust store. Ignored when
   * `insecure` is set.
   */
  caCertPath?: string;
  caPem?: string;
}

/** Expand a leading `~` so hand-typed paths from the settings panel resolve. */
export function expandHome(p: string): string {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2));
  return p;
}

/**
 * Cached CA bundles, keyed by path. Re-read when the file's mtime moves so
 * rotating a cert doesn't need a window reload, but a steady state costs one
 * stat rather than a full read per request.
 */
const caCache = new Map<string, { stamp: number; certs: string[] }>();

function splitPems(text: string): string[] {
  // Node accepts an array of PEMs; splitting a concatenated bundle keeps each
  // certificate discrete instead of relying on Node's own parsing of a blob.
  return text
    .split(/(?=-----BEGIN CERTIFICATE-----)/)
    .map((s) => s.trim())
    .filter((s) => s.startsWith('-----BEGIN CERTIFICATE-----'));
}

/**
 * Read a CA bundle from a file or a directory of certificates.
 * Throws with the offending path if it can't be read — a silently ignored CA
 * would look exactly like a misconfigured server.
 */
export async function loadCaCerts(rawPath: string): Promise<string[]> {
  const target = expandHome(rawPath);
  const stat = await fs.stat(target);
  const stamp = stat.mtimeMs;

  const cached = caCache.get(target);
  if (cached && cached.stamp === stamp) return cached.certs;

  let certs: string[];
  if (stat.isDirectory()) {
    const entries = (await fs.readdir(target))
      .filter((f) => /\.(pem|crt|cer)$/i.test(f))
      .sort();
    const blobs = await Promise.all(entries.map((f) => fs.readFile(path.join(target, f), 'utf8')));
    certs = blobs.flatMap(splitPems);
  } else {
    certs = splitPems(await fs.readFile(target, 'utf8'));
  }

  if (certs.length === 0) {
    throw new Error(`No PEM certificates found at ${target}`);
  }
  caCache.set(target, { stamp, certs });
  return certs;
}

/**
 * Human-readable reason for a failed request.
 *
 * Node's fetch reports every transport failure as the bare string "fetch
 * failed" and hides the real reason on `cause` — so a self-signed certificate,
 * a refused connection and a bad hostname all render identically. Unwrap the
 * cause chain so callers can name the actual problem (e.g.
 * SELF_SIGNED_CERT_IN_CHAIN), which is the difference between a dead end and a
 * fix the user can act on.
 */
export function describeError(reason: unknown): string {
  if (!(reason instanceof Error)) return String(reason);

  const parts: string[] = [];
  const seen = new Set<unknown>();
  for (let e: unknown = reason; e instanceof Error && !seen.has(e); e = e.cause) {
    seen.add(e);
    // `code` carries the OpenSSL/libuv identifier (SELF_SIGNED_CERT_IN_CHAIN,
    // ECONNREFUSED, ENOTFOUND) and is far more actionable than the message.
    const code = (e as { code?: unknown }).code;
    const text = typeof code === 'string' && code ? code : e.message;
    if (text && !parts.includes(text)) parts.push(text);
  }
  return parts.join(': ') || reason.message;
}

/** TLS options shared by the HTTP transport and the `ws` client. */
export interface TlsOptions {
  rejectUnauthorized?: boolean;
  ca?: string[];
}

/**
 * Resolve a server's TLS settings into options both `node:https` and `ws`
 * understand. Kept here so the WebSocket paths can't drift from the HTTP one.
 */
export async function tlsOptionsFor(
  server: { insecure?: boolean; caCertPath?: string; caPem?: string },
): Promise<TlsOptions> {
  if (server.insecure) return { rejectUnauthorized: false };
  const extra = server.caPem ? splitPems(server.caPem) : server.caCertPath ? await loadCaCerts(server.caCertPath) : [];
  if (extra.length === 0) {
    if (server.caPem) throw new Error('No PEM certificates in the trusted certificate');
    return {};
  }
  // A trusted file may hold only what the server presented (no root): its own certificates are the anchors.
  return { ca: [...tls.rootCertificates, ...extra], allowPartialTrustChain: true } as TlsOptions;
}

/** Matches fetch's own ceiling. */
const MAX_REDIRECTS = 20;

/** Internal init for the node path: TLS already resolved to concrete options. */
type NodeInit = Omit<HttpInit, 'insecure' | 'caCertPath' | 'caPem'> & { tls: TlsOptions };

export async function httpFetch(url: string, init: HttpInit = {}): Promise<HttpResponse> {
  const { insecure, caCertPath, caPem, ...rest } = init;
  // Default servers keep the platform fetch verbatim; only a server with a TLS
  // override configured takes the node path.
  if (!insecure && !caCertPath && !caPem) return fetch(url, rest as RequestInit);
  return nodeFetch(url, { ...rest, tls: await tlsOptionsFor({ insecure, caCertPath, caPem }) }, MAX_REDIRECTS);
}

function abortError(): Error {
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

function headerAccessor(raw: http.IncomingHttpHeaders): { get(name: string): string | null } {
  return {
    get(name: string): string | null {
      const v = raw[name.toLowerCase()];
      if (v === undefined) return null;
      return Array.isArray(v) ? v.join(', ') : String(v);
    },
  };
}

/**
 * Per fetch's redirect handling: 303 always downgrades to GET, 301/302 downgrade
 * anything that isn't GET/HEAD, and 307/308 preserve both method and body.
 */
function redirectMethod(status: number, method: string): { method: string; keepBody: boolean } {
  if (status === 303) return { method: 'GET', keepBody: false };
  if ((status === 301 || status === 302) && method !== 'GET' && method !== 'HEAD') {
    return { method: 'GET', keepBody: false };
  }
  return { method, keepBody: true };
}

function nodeFetch(url: string, init: NodeInit, redirectsLeft: number): Promise<HttpResponse> {
  return new Promise<HttpResponse>((resolve, reject) => {
    if (init.signal?.aborted) {
      reject(abortError());
      return;
    }

    const target = new URL(url);
    const isHttps = target.protocol === 'https:';
    const method = (init.method ?? 'GET').toUpperCase();

    const headers: Record<string, string> = { ...(init.headers ?? {}) };
    let payload: Buffer | undefined;
    if (init.body !== undefined && method !== 'GET' && method !== 'HEAD') {
      payload = typeof init.body === 'string' ? Buffer.from(init.body, 'utf8') : Buffer.from(init.body);
      // Set this explicitly: without it Node falls back to chunked encoding,
      // which some auth proxies reject on upload routes.
      if (!Object.keys(headers).some((h) => h.toLowerCase() === 'content-length')) {
        headers['Content-Length'] = String(payload.byteLength);
      }
    }

    const req = (isHttps ? https : http).request(
      target,
      {
        method,
        headers,
        // Either `rejectUnauthorized: false` or an extended `ca` — see
        // tlsOptionsFor. Meaningless over plain http, so omitted there.
        ...(isHttps ? init.tls : {}),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const location = res.headers.location;

        const following =
          init.redirect !== 'manual' &&
          location !== undefined &&
          status >= 300 &&
          status < 400 &&
          status !== 304;

        if (following) {
          if (redirectsLeft <= 0) {
            res.resume();
            cleanup();
            reject(new Error('Too many redirects'));
            return;
          }
          res.resume(); // drain so the socket can be reused
          cleanup();
          const next = redirectMethod(status, method);
          nodeFetch(
            new URL(location, target).toString(),
            {
              ...init,
              method: next.method,
              body: next.keepBody ? init.body : undefined,
            },
            redirectsLeft - 1,
          ).then(resolve, reject);
          return;
        }

        // Convert once and cache: the SSE path reads `body` twice (a null check
        // then getReader()) and must get the same stream both times.
        let web: ReadableStream<Uint8Array> | undefined;
        const stream = (): ReadableStream<Uint8Array> =>
          (web ??= Readable.toWeb(res) as ReadableStream<Uint8Array>);

        const text = async (): Promise<string> => {
          const chunks: Uint8Array[] = [];
          const reader = stream().getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) chunks.push(value);
          }
          return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
        };

        resolve({
          ok: status >= 200 && status < 300,
          status,
          statusText: res.statusMessage ?? '',
          type: 'default',
          headers: headerAccessor(res.headers),
          get body() {
            return stream();
          },
          text,
          json: async () => JSON.parse(await text()) as unknown,
        });
      },
    );

    // Function declarations, not consts: both are referenced from the response
    // callback above, which is lexically earlier but always runs later.
    function onAbort(): void {
      req.destroy(abortError());
    }
    function cleanup(): void {
      init.signal?.removeEventListener('abort', onAbort);
    }
    // Left attached on the success path on purpose — aborting mid-stream has to
    // tear down the request, which the chat SSE reader relies on.
    init.signal?.addEventListener('abort', onAbort, { once: true });

    req.on('error', (err) => {
      cleanup();
      reject(err);
    });

    if (payload) req.write(payload);
    req.end();
  });
}
