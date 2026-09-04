import type { Logger } from '../ports.js';
import type { JsonRpcTransport } from './jsonRpc.js';

export type AcpTransport = 'websocket' | 'http';

export type TransportPreference = AcpTransport | 'auto';

const KNOWN_TRANSPORTS: AcpTransport[] = ['websocket', 'http'];

export interface AcpCandidate {
  url: string;
  source: 'configured' | 'bff';
  transport: AcpTransport;
}

export interface CandidateInput {
  serverUrl: string;
  namespace: string;
  name: string;
  configuredUrl?: string;
  declaredTransports?: string[];
  preferred?: TransportPreference;
}

export interface DeclaredAcp {
  declared: boolean;
  protocolVersion?: number;
  transports?: string[];
}

export function declaredAcp(
  agent: { acp?: { protocol_version?: number; transports?: string[] } } | undefined,
): DeclaredAcp {
  if (!agent?.acp) return { declared: false };
  return {
    declared: true,
    protocolVersion: agent.acp.protocol_version,
    transports: agent.acp.transports,
  };
}

/**
 * Declaration order is the agent's stated preference. Declaring nothing is
 * absence of information and defaults to WebSocket; declaring only transports
 * this client cannot speak is information, and returns empty so the caller
 * falls back rather than dialling something the agent never offered.
 */
export function transportOrder(
  declared: string[] | undefined,
  preferred: TransportPreference = 'auto',
): AcpTransport[] {
  if (preferred !== 'auto') return [preferred];
  if (!declared?.length) return ['websocket'];
  return [...new Set(declared.filter((t): t is AcpTransport => KNOWN_TRANSPORTS.includes(t as AcpTransport)))];
}

export function toWsUrl(url: string): string {
  if (/^wss?:\/\//i.test(url)) return url;
  if (/^https:\/\//i.test(url)) return `wss://${url.slice(8)}`;
  if (/^http:\/\//i.test(url)) return `ws://${url.slice(7)}`;
  return url;
}

export function toHttpUrl(url: string): string {
  if (/^wss:\/\//i.test(url)) return `https://${url.slice(6)}`;
  if (/^ws:\/\//i.test(url)) return `http://${url.slice(5)}`;
  return url;
}

export function acpCandidates(input: CandidateInput): AcpCandidate[] {
  const base = input.serverUrl.replace(/\/+$/, '');
  const path = `/api/v1/remote-dev/agents/deployments/${encodeURIComponent(input.namespace)}/${encodeURIComponent(input.name)}/acp`;
  const configured = input.configuredUrl?.trim();
  const out: AcpCandidate[] = [];
  for (const transport of transportOrder(input.declaredTransports, input.preferred)) {
    const scheme = transport === 'websocket' ? toWsUrl : toHttpUrl;
    if (configured) out.push({ url: scheme(configured), source: 'configured', transport });
    out.push({ url: scheme(base + path), source: 'bff', transport });
  }
  return out;
}

export type AcpConnector = (candidate: AcpCandidate) => Promise<JsonRpcTransport>;

export type AcpHandshake = (transport: JsonRpcTransport) => Promise<void>;

export interface ProbeResult {
  candidate: AcpCandidate;
  transport: JsonRpcTransport;
}

export interface ProbeFailure {
  url: string;
  message: string;
  fatal: boolean;
}

export function primaryFailure(failures: ProbeFailure[]): string | undefined {
  if (!failures.length) return undefined;
  return (failures.find((f) => f.fatal) ?? failures[0]).message;
}

const TRANSIENT_DIAL = /\b(502|503|504|1006)\b|Bad Gateway|ECONNRESET|socket hang up/i;

export function isTransientDialFailure(err: unknown): boolean {
  return TRANSIENT_DIAL.test(describe(err));
}

export interface ProbeOptions {
  retryDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export async function probeAcp(
  candidates: AcpCandidate[],
  connect: AcpConnector,
  handshake: AcpHandshake,
  log?: Logger,
  failures?: ProbeFailure[],
  opts: ProbeOptions = {},
): Promise<ProbeResult | null> {
  const delay = opts.retryDelayMs ?? 1500;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  // The BFF answers 502 for a few seconds after tearing down an idle
  // port-forward, so one transient failure earns a second dial.
  const dial = async (candidate: AcpCandidate): Promise<JsonRpcTransport> => {
    try { return await connect(candidate); }
    catch (err) {
      if (!isTransientDialFailure(err)) throw err;
      log?.debug(`ACP probe: ${candidate.url} failed transiently (${describe(err)}); redialling in ${delay}ms`);
      await sleep(delay);
      return connect(candidate);
    }
  };
  for (const candidate of candidates) {
    let transport: JsonRpcTransport;
    try {
      transport = await dial(candidate);
    } catch (err) {
      log?.debug(`ACP probe: ${candidate.url} did not connect (${describe(err)})`);
      failures?.push({ url: candidate.url, fatal: false, message: `${candidate.url} did not connect (${describe(err)})` });
      continue;
    }
    try {
      await handshake(transport);
      log?.info(`ACP available at ${candidate.url} (${candidate.source})`);
      return { candidate, transport };
    } catch (err) {
      if (err instanceof Error && err.name === 'AcpVersionMismatchError') {
        log?.error(`ACP at ${candidate.url} is unusable: ${err.message}`);
        failures?.push({ url: candidate.url, fatal: true, message: err.message });
      } else {
        log?.debug(`ACP probe: ${candidate.url} connected but is not ACP (${describe(err)})`);
        failures?.push({ url: candidate.url, fatal: false, message: `${candidate.url} is not an ACP endpoint (${describe(err)})` });
      }
      try { transport.close(); } catch { /* already gone */ }
    }
  }
  return null;
}

export class AcpAvailability {
  private readonly seen = new Map<string, { available: boolean; at: number }>();

  constructor(
    private readonly ttlMs = 5 * 60_000,
    private readonly now: () => number = () => Date.now(),
  ) {}

  get(key: string): boolean | undefined {
    const hit = this.seen.get(key);
    if (!hit) return undefined;
    if (this.now() - hit.at > this.ttlMs) {
      this.seen.delete(key);
      return undefined;
    }
    return hit.available;
  }

  set(key: string, available: boolean): void {
    this.seen.set(key, { available, at: this.now() });
  }

  forget(key: string): void {
    this.seen.delete(key);
  }
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
