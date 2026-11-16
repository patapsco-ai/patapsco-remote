import type { Logger } from '../ports.js';

export interface Credential {
  id: string;
  token: string;
  server: string;
  scheme: 'https' | 'http';
  insecure?: boolean;
  caCertPath?: string;
  /** Where zip-ties is served on this host, when it is not at the root or the platform's `/zip-ties` mount. */
  ztPath?: string;
  /** The agent the last browser grant picked, so a chat can open without asking again. */
  agent?: string;
}

export function normalizeZtPath(value: string): string | undefined {
  const v = value.trim();
  if (/^(off|none|false|no)$/i.test(v)) return 'off';
  if (!v.startsWith('/') && v !== '') return undefined;
  return v.replace(/\/+$/, '');
}

export interface SecretBackend {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
}

export const CREDENTIALS_KEY = 'patapsco-remote-credentials';

export function toHost(serverUrlOrHost: string): string {
  try {
    return new URL(serverUrlOrHost).host;
  } catch {
    return serverUrlOrHost;
  }
}

export function parseCredentialLine(
  line: string,
  onFlagError?: (flag: string) => void,
): Credential | null {
  let trimmed = line.trim();
  const comment = trimmed.search(/\s#/);
  if (comment >= 0) trimmed = trimmed.slice(0, comment).trim();
  const split = trimmed.search(/\s/);
  const urlPart = split < 0 ? trimmed : trimmed.slice(0, split);
  const flagPart = split < 0 ? '' : trimmed.slice(split);

  const parsed = parseCredentialUrl(urlPart);
  if (!parsed) return null;

  for (const raw of flagPart.split(/\s+/)) {
    const flag = raw.trim();
    if (!flag) continue;
    const eq = flag.indexOf('=');
    const key = (eq < 0 ? flag : flag.slice(0, eq)).toLowerCase();
    const value = eq < 0 ? '' : flag.slice(eq + 1);
    if (key === 'insecure') {
      if (value === '' || value.toLowerCase() === 'true') parsed.insecure = true;
      else if (value.toLowerCase() === 'false') parsed.insecure = false;
      else onFlagError?.(flag);
      continue;
    }
    if (key === 'ca' || key === 'cacert' || key === 'ca_cert_path') {
      if (value) parsed.caCertPath = value;
      else onFlagError?.(flag);
      continue;
    }
    if (key === 'zipties' || key === 'zt' || key === 'zt_path') {
      const path = normalizeZtPath(value);
      if (path !== undefined) parsed.ztPath = path;
      else onFlagError?.(flag);
      continue;
    }
    onFlagError?.(flag);
  }
  return parsed;
}

function parseCredentialUrl(url: string): Credential | null {
  let rest = url.trim();
  let scheme: 'https' | 'http';
  if (rest.startsWith('https://')) { rest = rest.slice(8); scheme = 'https'; }
  else if (rest.startsWith('http://')) { rest = rest.slice(7); scheme = 'http'; }
  else return null;

  // `@` first: stripping path/query/fragment across the whole string truncates a
  // token containing `/`, `?` or `#`.
  const atIdx = rest.lastIndexOf('@');
  if (atIdx < 0) return null;
  const userinfo = rest.slice(0, atIdx);
  const afterAt = rest.slice(atIdx + 1);
  const pathIdx = afterAt.search(/[/?#]/);
  const server = pathIdx >= 0 ? afterAt.slice(0, pathIdx) : afterAt;
  const pathPart = pathIdx >= 0 && afterAt[pathIdx] === '/'
    ? afterAt.slice(pathIdx).replace(/[?#].*$/, '')
    : '';
  const colonIdx = userinfo.indexOf(':');
  if (colonIdx < 0) return null;

  const id = decodeURIComponent(userinfo.slice(0, colonIdx));
  const token = decodeURIComponent(userinfo.slice(colonIdx + 1));
  if (!id || !token || !server) return null;
  const parsed: Credential = { id, token, server, scheme };
  const prefix = normalizeZtPath(pathPart);
  if (prefix) parsed.ztPath = prefix;
  return parsed;
}

export function parseCredentials(
  content: string,
  onLineError?: (lineNumber: number, detail: string) => void,
): Credential[] {
  const creds: Credential[] = [];
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    const parsed = parseCredentialLine(line, (flag) => {
      onLineError?.(i + 1, `unrecognised option "${flag}"`);
    });
    if (parsed) creds.push(parsed);
    else onLineError?.(i + 1, 'not a credential URL (expected https://<id>:<token>@<host>)');
  }
  return creds;
}

export class CredentialStore {
  constructor(
    private readonly backend: SecretBackend,
    private readonly log?: Logger,
  ) {}

  async getAll(): Promise<Credential[]> {
    const raw = await this.backend.get(CREDENTIALS_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed as Credential[] : [];
    } catch {
      return [];
    }
  }

  async save(creds: Credential[]): Promise<void> {
    await this.backend.set(CREDENTIALS_KEY, JSON.stringify(creds));
    this.log?.info(`Saved ${creds.length} credentials`);
  }

  async getForServer(serverUrl: string): Promise<Credential | undefined> {
    const creds = await this.getAll();
    const host = toHost(serverUrl);
    return creds.find((c) => c.server === host);
  }

  async getForHost(serverHost: string): Promise<Credential | undefined> {
    return (await this.getAll()).find((c) => c.server === serverHost);
  }

  async serverUrls(): Promise<string[]> {
    const seen = new Set<string>();
    const urls: string[] = [];
    for (const c of await this.getAll()) {
      if (seen.has(c.server)) continue;
      seen.add(c.server);
      urls.push(`${c.scheme}://${c.server}`);
    }
    return urls;
  }

  async add(cred: Credential): Promise<void> {
    const creds = await this.getAll();
    const sibling = creds.find((c) => c.server === cred.server);
    let next = cred;
    if (sibling) {
      if (next.insecure === undefined && sibling.insecure) next = { ...next, insecure: true };
      if (next.caCertPath === undefined && sibling.caCertPath) next = { ...next, caCertPath: sibling.caCertPath };
      if (next.ztPath === undefined && sibling.ztPath !== undefined) next = { ...next, ztPath: sibling.ztPath };
      if (next.agent === undefined && sibling.agent !== undefined) next = { ...next, agent: sibling.agent };
    }
    creds.push(next);
    await this.save(creds);
  }

  async update(index: number, cred: Credential): Promise<void> {
    const creds = await this.getAll();
    if (index < 0 || index >= creds.length) return;
    creds[index] = cred;
    await this.save(creds);
  }

  async delete(index: number): Promise<void> {
    const creds = await this.getAll();
    if (index < 0 || index >= creds.length) return;
    creds.splice(index, 1);
    await this.save(creds);
  }

  /**
   * Forget what a sign-in chose for this host. Returns whether anything changed.
   */
  async forgetAgent(serverHost: string): Promise<boolean> {
    const creds = await this.getAll();
    let changed = false;
    for (const cred of creds) {
      if (cred.server !== serverHost || cred.agent === undefined) continue;
      delete cred.agent;
      changed = true;
    }
    if (changed) await this.save(creds);
    return changed;
  }

  async seed(
    lines: string,
    onLineError?: (lineNumber: number, detail: string) => void,
  ): Promise<{ added: number; updated: number; parsed: number }> {
    const parsed = parseCredentials(lines, onLineError);
    const creds = await this.getAll();
    const seen = new Set(creds.map((c) => `${c.server}\t${c.id}`));
    let added = 0;
    let updated = 0;

    for (const cred of parsed) {
      const key = `${cred.server}\t${cred.id}`;
      if (!seen.has(key)) {
        creds.push(cred);
        seen.add(key);
        added++;
      }
      // Dedup is on host+id, so without this a rotated token or a corrected
      // scheme on a line already present never takes effect, however often the
      // file is re-read.
      for (const c of creds) {
        if (c.server !== cred.server || c.id !== cred.id) continue;
        if (c.scheme !== cred.scheme) { c.scheme = cred.scheme; updated++; }
        if (c.token !== cred.token) {
          c.token = cred.token;
          updated++;
          this.log?.info(`rotated the token for ${cred.id}@${cred.server}`);
        }
      }
      if (cred.insecure === undefined && cred.caCertPath === undefined && cred.ztPath === undefined) continue;
      for (const c of creds) {
        if (c.server !== cred.server) continue;
        if (cred.ztPath !== undefined && c.ztPath !== cred.ztPath) {
          c.ztPath = cred.ztPath;
          updated++;
        }
        if (cred.insecure !== undefined && (c.insecure === true) !== cred.insecure) {
          c.insecure = cred.insecure ? true : undefined;
          updated++;
        }
        if (cred.caCertPath !== undefined && c.caCertPath !== cred.caCertPath) {
          c.caCertPath = cred.caCertPath;
          updated++;
        }
      }
    }
    if (added > 0 || updated > 0) await this.save(creds);
    return { added, updated, parsed: parsed.length };
  }

  async import(lines: string): Promise<number> {
    const existing = await this.getAll();
    const seen = new Set(existing.map((c) => `${c.server}\t${c.id}`));
    let added = 0;
    for (const cred of parseCredentials(lines)) {
      const key = `${cred.server}\t${cred.id}`;
      if (seen.has(key)) continue;
      existing.push(cred);
      seen.add(key);
      added++;
    }
    if (added > 0) await this.save(existing);
    return added;
  }

  async isInsecure(serverUrlOrHost: string): Promise<boolean> {
    const host = toHost(serverUrlOrHost);
    return (await this.getAll()).some((c) => c.server === host && c.insecure === true);
  }

  async ztPath(serverUrlOrHost: string): Promise<string | undefined> {
    const host = toHost(serverUrlOrHost);
    return (await this.getAll()).find((c) => c.server === host && c.ztPath !== undefined)?.ztPath;
  }

  async setZtPath(serverUrlOrHost: string, ztPath: string): Promise<boolean> {
    const host = toHost(serverUrlOrHost);
    const next = normalizeZtPath(ztPath) || undefined;
    return this.mutateServer(host, (c) => {
      if (c.ztPath === next) return false;
      c.ztPath = next;
      return true;
    });
  }

  async caCertPath(serverUrlOrHost: string): Promise<string | undefined> {
    const host = toHost(serverUrlOrHost);
    return (await this.getAll()).find((c) => c.server === host && c.caCertPath)?.caCertPath;
  }

  private async mutateServer(host: string, mutate: (c: Credential) => boolean): Promise<boolean> {
    const creds = await this.getAll();
    let changed = false;
    for (const c of creds) {
      if (c.server !== host) continue;
      if (mutate(c)) changed = true;
    }
    if (changed) await this.save(creds);
    return changed;
  }

  async setInsecure(serverUrlOrHost: string, insecure: boolean): Promise<boolean> {
    const host = toHost(serverUrlOrHost);
    const changed = await this.mutateServer(host, (c) => {
      if ((c.insecure === true) === insecure) return false;
      c.insecure = insecure ? true : undefined;
      return true;
    });
    if (changed) this.log?.info(`TLS verification ${insecure ? 'disabled' : 'enabled'} for ${host}`);
    return changed;
  }

  async setCaCertPath(serverUrlOrHost: string, caCertPath: string): Promise<boolean> {
    const host = toHost(serverUrlOrHost);
    const next = caCertPath.trim() || undefined;
    const changed = await this.mutateServer(host, (c) => {
      if ((c.caCertPath || undefined) === next) return false;
      c.caCertPath = next;
      return true;
    });
    if (changed) this.log?.info(`CA certificate for ${host} ${next ? `set to ${next}` : 'cleared'}`);
    return changed;
  }
}
