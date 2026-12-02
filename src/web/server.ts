import * as crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import type * as vscode from 'vscode';
import { getSettingsHtml } from '../settingsHtml.js';
import { debug, error as logError, info, warn } from '../log.js';
import { WebChatSession, type Inbound } from './chatHost.js';
import { WebSettingsHost, type SettingsInbound } from './settingsHost.js';
import type { WebContext } from './config.js';

export interface ServerOptions {
  ctx: WebContext;
  rootDir: string;
  configRoot: string;
  port: number;
  host: string;
  token?: string;
    hostBin?: string;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

export interface RunningServer {
  url: string;
  close(): Promise<void>;
}

export async function startWebServer(opts: ServerOptions): Promise<RunningServer> {
  const chat = new WebChatSession(opts.ctx, { bin: opts.hostBin, rootDir: opts.rootDir, configRoot: opts.configRoot });
  const settings = new WebSettingsHost(opts.ctx);
  const assetsDir = path.resolve(opts.rootDir, 'assets');
  const outDir = path.resolve(opts.rootDir, 'out');

  const authorized = (url: URL, req: http.IncomingMessage): boolean => {
    if (!opts.token) return true;
    if (url.searchParams.get('token') === opts.token) return true;
    const header = req.headers['x-patapsco-web-token'];
    if (typeof header === 'string' && header === opts.token) return true;
    const cookie = req.headers.cookie || '';
    return cookie.split(';').some((c) => c.trim() === `patapsco_web=${opts.token}`);
  };

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch((err) => {
      logError('request failed', err);
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('internal error');
    });
  });

  async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    if (!authorized(url, req)) {
      res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' })
        .end('unauthorized — open the URL the relay printed, token included\n');
      return;
    }
    if (opts.token && url.searchParams.get('token') === opts.token) {
      res.setHeader('Set-Cookie', `patapsco_web=${opts.token}; Path=/; HttpOnly; SameSite=Strict`);
    }

    switch (url.pathname) {
      case '/':
        await sendFile(res, path.join(assetsDir, 'web', 'shell.html'));
        return;
      case '/ui/chat':
        send(res, 200, 'text/html; charset=utf-8', chatDocument());
        return;
      case '/ui/settings':
        send(res, 200, 'text/html; charset=utf-8', settingsDocument());
        return;
      case '/healthz':
        send(res, 200, 'application/json; charset=utf-8', '{"ok":true}');
        return;
      default:
        break;
    }
    if (url.pathname.startsWith('/assets/')) {
      await sendConfined(res, assetsDir, url.pathname.slice('/assets/'.length));
      return;
    }
    if (url.pathname.startsWith('/out/')) {
      await sendConfined(res, outDir, url.pathname.slice('/out/'.length));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found');
  }

  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (url.pathname !== '/ws' || !authorized(url, req)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      bindSocket(ws, url.searchParams.get('surface') === 'settings' ? 'settings' : 'chat');
    });
  });

  function bindSocket(ws: WebSocket, surface: 'chat' | 'settings'): void {
    const send = (payload: unknown): void => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(payload));
    };
    const panel = surface === 'chat' ? chat.attach(send) : undefined;
    const detach = panel ? panel.detach : settings.attach(send);
    debug(`${surface} client attached`);

    ws.on('message', (raw) => {
      let msg: { type?: string } & Record<string, unknown>;
      try { msg = JSON.parse(String(raw)) as { type?: string } & Record<string, unknown>; }
      catch { warn(`${surface}: unparseable frame`); return; }
      if (typeof msg.type !== 'string') { warn(`${surface}: frame with no type`); return; }
      const handled = panel
        ? panel.handle(msg as Inbound)
        : settings.handle(msg as SettingsInbound).then(() => chat.credentialsChanged());
      handled.catch((err) => logError(`${surface} message ${String(msg.type)} failed`, err));
    });
    ws.on('close', () => { detach(); debug(`${surface} client detached`); });
    ws.on('error', (err) => { warn(`${surface} socket error: ${err.message}`); });
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        reject(new Error(`port ${opts.port} is already in use on ${opts.host} — stop what is holding it, or pass --port <n> (0 picks a free one)`));
        return;
      }
      if (err.code === 'EACCES') {
        reject(new Error(`not allowed to bind ${opts.host}:${opts.port} — ports below 1024 need privileges; pass --port <n>`));
        return;
      }
      reject(err);
    });
    server.listen(opts.port, opts.host, () => { server.removeAllListeners('error'); resolve(); });
  });
  const address = server.address();
  const boundPort = typeof address === 'object' && address ? address.port : opts.port;
  const displayHost = opts.host === '0.0.0.0' || opts.host === '::' ? 'localhost' : opts.host;
  const url = `http://${displayHost}:${boundPort}/${opts.token ? `?token=${opts.token}` : ''}`;
  info(`relay listening on ${opts.host}:${boundPort}`);

  return {
    url,
    close: async () => {
      chat.dispose();
      for (const client of wss.clients) client.terminate();
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function chatDocument(): string {
  const v = (f: string): string => `/assets/chat/vendor/${f}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src ws: wss:; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self';">
<title>Agents</title>
<link rel="stylesheet" href="/assets/web/theme.css">
<link rel="stylesheet" href="/assets/chat/chat.css">
<link rel="stylesheet" href="${v('highlight-github-dark.css')}">
</head>
<body data-surface="chat">
<div id="root"></div>
<script src="/assets/web/bridge.js"></script>
<script src="/assets/marked.min.js"></script>
<script src="${v('highlight.min.js')}"></script>
<script src="${v('hljs-dockerfile.min.js')}"></script>
<script src="${v('hljs-hcl.min.js')}"></script>
<script src="${v('hljs-properties.min.js')}"></script>
<script src="/assets/chat/wire.js"></script>
<script src="/assets/chat/chat.js"></script>
</body></html>`;
}

function settingsDocument(): string {
  const nonce = crypto.randomBytes(16).toString('hex');
  const webview = { cspSource: `'self'` } as unknown as vscode.Webview;
  const extraHead = [
    `<link rel="stylesheet" href="/assets/web/theme.css" nonce="${nonce}">`,
    `<script src="/assets/web/bridge.js" nonce="${nonce}" data-surface="settings"></script>`,
  ].join('\n');
  return getSettingsHtml(webview, nonce, '/out/codicon.css', '/out/codicon.ttf', {
    extraHead,
    extraCsp: `connect-src ws: wss:;`,
  })
    .replace('<body>', '<body data-surface="settings">');
}

function send(res: http.ServerResponse, status: number, type: string, body: string): void {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}

async function sendFile(res: http.ServerResponse, file: string): Promise<void> {
  try {
    const body = await fs.readFile(file);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found');
  }
}

async function sendConfined(res: http.ServerResponse, base: string, rel: string): Promise<void> {
  const target = path.resolve(base, decodeURIComponent(rel));
  const prefix = base.endsWith(path.sep) ? base : base + path.sep;
  if (target !== base && !target.startsWith(prefix)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' }).end('forbidden');
    return;
  }
  await sendFile(res, target);
}

export const _internals = { sendConfined };
