import { createServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { Socket } from 'node:net';
import { tlsOptionsFor, type TlsOptions } from '../../http.js';

/**
 * Serve the sign-in page over loopback with the server's certificate unverified: a browser cannot read the
 * extension's `caCertPath` and refuses a self-signed certificate.
 */

const MAX_BODY = 64 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 30_000;

const HOP_BY_HOP = new Set([
  'host',
  'content-length',
  'connection',
  'keep-alive',
  'proxy-connection',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

export interface BrowserProxyOptions {
  insecure?: boolean;
  caCertPath?: string;
}

export interface BrowserProxy {
  /** Where this listens, on this machine. */
  readonly bindOrigin: string;
  /** Where the browser reaches it: `bindOrigin` unless `useOrigin` set a forwarded address. */
  readonly localOrigin: string;
  readonly remoteOrigin: string;
  /** The extension host is remote (a devcontainer): the browser sees this proxy at a forwarded address. */
  useOrigin(origin: string): void;
  rewrite(url: string): string;
  close(): Promise<void>;
}

/** The proxy for a browser sign-in, or none when verification is on. */
export async function startBrowserProxy(
  server: string,
  opts: BrowserProxyOptions,
): Promise<BrowserProxy | undefined> {
  if (!opts.insecure && !opts.caCertPath) return undefined;

  const remoteOrigin = origin(server);
  const tls = await tlsOptionsFor(opts);
  const sockets = new Set<Socket>();
  let localOrigin = '';

  const listener = createServer((req, res) => {
    void forward(req, res, remoteOrigin, localOrigin, tls).catch((err: unknown) => {
      respondWithError(res, err);
    });
  });
  listener.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  // Refused at once: a hanging upgrade holds one of the browser's few connections to this origin.
  listener.on('upgrade', (_req, socket) => { socket.end('HTTP/1.1 501 Not Implemented\r\nConnection: close\r\n\r\n'); });
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', () => {
      listener.off('error', reject);
      resolve();
    });
  });
  const address = listener.address();
  if (!address || typeof address === 'string') {
    listener.close();
    throw new Error('the sign-in proxy needs a TCP listener');
  }
  const bindOrigin = `http://127.0.0.1:${address.port}`;
  localOrigin = bindOrigin;

  let closed = false;
  return {
    bindOrigin,
    get localOrigin() { return localOrigin; },
    remoteOrigin,
    useOrigin: (o) => { localOrigin = o.replace(/\/+$/, ''); },
    rewrite: (url) => rewriteOrigin(url, remoteOrigin, localOrigin),
    close: () =>
      new Promise<void>((resolve) => {
        if (closed) return resolve();
        closed = true;
        for (const socket of sockets) socket.destroy();
        listener.close(() => resolve());
      }),
  };
}

function origin(url: string): string {
  const parsed = new URL(url);
  return `${parsed.protocol}//${parsed.host}`;
}

export function rewriteOrigin(value: string, remote: string, local: string): string {
  return value.split(remote).join(local);
}

async function forward(
  req: IncomingMessage,
  res: ServerResponse,
  remote: string,
  local: string,
  tls: TlsOptions,
): Promise<void> {
  const body = await readBody(req);
  const headers = outgoingHeaders(req.headers, remote, local);
  if (req.method !== 'GET' && req.method !== 'HEAD') headers['content-length'] = String(body.length);
  const url = `${remote}${req.url || '/'}`;
  const isHttps = url.startsWith('https:');

  await new Promise<void>((resolve, reject) => {
    const upstream = (isHttps ? httpsRequest : httpRequest)(
      url,
      {
        method: req.method,
        headers,
        ...(isHttps ? tls : {}),
      },
      (answer) => {
        void relayAnswer(answer, res, remote, local).then(resolve, reject);
      },
    );
    upstream.setTimeout(UPSTREAM_TIMEOUT_MS, () => {
      upstream.destroy(new Error('the sign-in server did not answer in time'));
    });
    upstream.on('error', reject);
    upstream.end(body);
  });
}

function outgoingHeaders(
  raw: IncomingHttpHeaders,
  remote: string,
  local: string,
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower)) continue;
    // Ask for the page uncompressed: the proxy has to rewrite origins inside it.
    if (lower === 'accept-encoding') continue;
    out[name] =
      lower === 'origin' || lower === 'referer'
        ? rewriteOriginOne(value, local, remote)
        : value;
  }
  return out;
}

function rewriteOriginOne(value: string | string[], from: string, to: string): string | string[] {
  return Array.isArray(value) ? value.map((v) => rewriteOrigin(v, from, to)) : rewriteOrigin(value, from, to);
}

async function relayAnswer(
  answer: IncomingMessage,
  res: ServerResponse,
  remote: string,
  local: string,
): Promise<void> {
  const status = answer.statusCode ?? 502;
  const headers: Record<string, string | string[]> = {};
  let contentType: string | undefined;

  for (let i = 0; i < answer.rawHeaders.length; i += 2) {
    const name = answer.rawHeaders[i];
    const value = answer.rawHeaders[i + 1];
    const lower = name.toLowerCase();
    if (lower === 'content-length' || lower === 'transfer-encoding' || lower === 'connection') continue;
    if (lower === 'content-type') contentType = value;
    let rewritten = value;
    if (lower === 'location' || lower === 'content-security-policy') {
      rewritten = rewriteOrigin(value, remote, local);
    } else if (lower === 'set-cookie') {
      rewritten = localizeCookie(value);
    }
    appendHeader(headers, lower, rewritten);
  }

  if (contentType?.toLowerCase().startsWith('text/event-stream')) {
    res.writeHead(status, headers);
    answer.pipe(res);
    await new Promise<void>((resolve) => { answer.on('end', resolve); res.on('close', resolve); });
    return;
  }
  let body = await readBody(answer);
  const type = contentType?.toLowerCase() ?? '';
  if (textual(type)) {
    const text = body.toString('utf8');
    if (text.includes(remote)) body = Buffer.from(rewriteOrigin(text, remote, local), 'utf8');
  }
  res.writeHead(status, headers);
  res.end(body);
}

function appendHeader(headers: Record<string, string | string[]>, name: string, value: string): void {
  const previous = headers[name];
  if (previous === undefined) headers[name] = value;
  else if (Array.isArray(previous)) previous.push(value);
  else headers[name] = [previous, value];
}

function respondWithError(res: ServerResponse, err: unknown): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const message = err instanceof Error ? err.message : String(err);
  res.writeHead(502, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><title>sign-in proxy</title><p>${escapeHtml(message)}</p>`);
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);
}

function readBody(stream: IncomingMessage): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    stream.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        stream.destroy(new Error('the sign-in proxy refuses a body over 64 MB'));
        reject(new Error('the sign-in proxy refuses a body over 64 MB'));
        return;
      }
      chunks.push(chunk);
    });
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

/**
 * A cookie for the proxy's host: `Domain` and `Secure` are dropped, and `SameSite=None` becomes `Lax` because
 * plain HTTP refuses it.
 */
export function localizeCookie(raw: string): string {
  const [first = '', ...attributes] = raw.split(';');
  const kept = [first.trim()];
  for (const rawAttribute of attributes) {
    const attribute = rawAttribute.trim();
    if (!attribute) continue;
    const key = attribute.split('=')[0]?.trim().toLowerCase() ?? '';
    if (key === 'domain' || key === 'secure') continue;
    if (key === 'samesite' && attribute.split('=')[1]?.trim().toLowerCase() === 'none') {
      kept.push('SameSite=Lax');
      continue;
    }
    kept.push(attribute);
  }
  return kept.join('; ');
}

function textual(contentType: string): boolean {
  return (
    contentType.startsWith('text/') ||
    contentType.includes('json') ||
    contentType.includes('javascript') ||
    contentType.includes('xml')
  );
}
