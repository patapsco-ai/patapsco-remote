/**
 * Connect-probe CLI harness.
 *
 * Exercises the REAL core connect path (`openTunnel` → `authorizeTunnel` →
 * `WsTunnelTransport`) against a live server, outside VS Code. This replaces
 * the throwaway scripts we used to diagnose the OTP/WS auth bug.
 *
 * SCOPE: this does mint → connect ONLY — it does NOT run the vscode-server
 * install dance the real extension does. So for `vscode-remote` a 502
 * "code-server not installed at …/<commit>" is EXPECTED unless the pod already
 * has code-server installed at that commit; it means auth + connect succeeded
 * and only the (skipped) install is missing. A TunnelAuthError (401/403) is a
 * real auth failure. The full error envelope is now included in the message.
 *
 * Usage:
 *   npm run probe -- --server http://localhost:8081 --pat <PAT> --workspace <sid:name>
 *   npm run probe -- --server http://localhost:8081 --pat <PAT> --pod <name> [--ns default]
 *
 * The ws transport + system clock are host-free node adapters, so this binary
 * never touches the VS Code API.
 */
import { openTunnel } from '../core/connection/openTunnel.js';
import type { Logger } from '../core/ports.js';
import { WsTunnelTransport } from '../vscode/adapters/wsTunnelTransport.js';
import { systemClock } from '../vscode/adapters/systemClock.js';

interface ProbeArgs {
  server: string;
  pat: string;
  kind: 'workspace' | 'devpod';
  id: string;
  ns: string;
}

function parseArgs(argv: string[]): ProbeArgs {
  const get = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const server = get('--server');
  const pat = get('--pat');
  const workspace = get('--workspace');
  const pod = get('--pod');
  const ns = get('--ns') ?? 'default';
  if (!server || !pat || (!workspace && !pod)) {
    throw new Error('usage: --server <url> --pat <token> (--workspace <sid:name> | --pod <name> [--ns <ns>])');
  }
  return workspace
    ? { server, pat, kind: 'workspace', id: workspace, ns }
    : { server, pat, kind: 'devpod', id: pod!, ns };
}

const consoleLogger: Logger = {
  debug: (m) => console.error(`[debug] ${m}`),
  info: (m) => console.error(`[info]  ${m}`),
  warn: (m) => console.error(`[warn]  ${m}`),
  error: (m, e) => console.error(`[error] ${m}${e instanceof Error ? `: ${e.message}` : ''}`),
};

function patHeaders(pat: string): Record<string, string> {
  return { Authorization: `Bearer ${pat}`, 'X-PatapscoAI-Token': pat };
}

const TUNNELS = '/api/v1/remote-dev/tunnels';

function connectUrl(a: ProbeArgs): string {
  return `${a.server.replace(/^http/, 'ws').replace(/\/+$/, '')}${TUNNELS}/connect`;
}

async function mintOtp(a: ProbeArgs, klass: string): Promise<string> {
  const url = `${a.server.replace(/\/+$/, '')}${TUNNELS}/otp`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: { ...patHeaders(a.pat), 'Content-Type': 'application/json' },
    // workspace name is the raw `<sid>:<name>` colon form; devpod name is the pod.
    body: JSON.stringify({ kind: a.kind, namespace: a.ns, name: a.id, class: klass }),
  });
  if (!resp.ok) throw new Error(`OTP mint failed: HTTP ${resp.status} ${await resp.text()}`);
  const body = (await resp.json()) as { token?: string };
  if (!body.token) throw new Error(`OTP mint returned no token: ${JSON.stringify(body)}`);
  return body.token;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  console.error(`Probing ${args.kind} "${args.id}" on ${args.server} ...`);
  const channel = await openTunnel({
    baseUrl: connectUrl(args),
    tunnelClass: 'vscode-remote',
    token: args.pat,
    mintOTP: (cls) => mintOtp(args, cls),
    transport: new WsTunnelTransport(),
    logger: consoleLogger,
    clock: systemClock,
    label: `${args.kind} ${args.id}`,
  });
  console.error('✓ tunnel handshake accepted (auth passed). Closing.');
  channel.close();
  process.exit(0);
}

main().catch((err) => {
  console.error(`✗ ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
