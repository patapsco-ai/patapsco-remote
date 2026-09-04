import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  CredentialStore,
  type Credential,
  type SecretBackend,
} from '../core/credentials/store.js';
import { debug, info, warn } from '../log.js';

export interface WebSettings {
  defaultNamespace: string;
  defaultImage: string;
  terminalScrollback: number;
  terminalReplayKiB: number;
  chatAcpUrl: string;
  chatAcpTransport: 'auto' | 'websocket' | 'http';
  chatAcpProtocolVersion: 'auto' | '1';
  chatAcpCwd: string;
  chatAcpPermissionPolicy: 'allow_once' | 'ask' | 'deny';
}

const DEFAULTS: WebSettings = {
  defaultNamespace: '',
  defaultImage: '',
  terminalScrollback: 1000,
  terminalReplayKiB: 32,
  chatAcpUrl: '',
  chatAcpTransport: 'auto',
  chatAcpProtocolVersion: 'auto',
  chatAcpCwd: '/workspace',
  chatAcpPermissionPolicy: 'allow_once',
};

const SETTING_KEYS: Record<string, keyof WebSettings> = {
  defaultNamespace: 'defaultNamespace',
  defaultImage: 'defaultImage',
  terminalScrollback: 'terminalScrollback',
  terminalReplayKiB: 'terminalReplayKiB',
  'chat.acpUrl': 'chatAcpUrl',
  'chat.acpTransport': 'chatAcpTransport',
  'chat.acpProtocolVersion': 'chatAcpProtocolVersion',
  'chat.acpCwd': 'chatAcpCwd',
  'chat.acpPermissionPolicy': 'chatAcpPermissionPolicy',
};

export function configRoot(): string {
  const xdg = process.env.XDG_CONFIG_HOME;
  const base = xdg && xdg.trim() ? xdg : path.join(os.homedir(), '.config');
  return path.join(base, 'patapsco-ai');
}

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try { return JSON.parse(await fs.readFile(file, 'utf8')) as T; }
  catch { return fallback; }
}

export class FileSettings {
  private readonly file: string;
  private cache?: WebSettings;

  constructor(root = configRoot()) {
    this.file = path.join(root, 'web-settings.json');
  }

  async all(): Promise<WebSettings> {
    if (!this.cache) {
      this.cache = { ...DEFAULTS, ...await readJson<Partial<WebSettings>>(this.file, {}) };
    }
    return this.cache;
  }

  async set(dottedKey: string, value: unknown): Promise<void> {
    const key = SETTING_KEYS[dottedKey];
    if (!key) { debug(`ignoring unknown setting ${dottedKey}`); return; }
    const current = await this.all();
    const next = { ...current } as Record<keyof WebSettings, unknown>;
    next[key] = typeof DEFAULTS[key] === 'number' ? Number(value) || DEFAULTS[key] : (value ?? DEFAULTS[key]);
    this.cache = next as unknown as WebSettings;
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(this.file, JSON.stringify(this.cache, null, 2));
    info(`setting ${dottedKey} = ${String(value) || '(empty)'}`);
  }
}

export class FileSecretBackend implements SecretBackend {
  private readonly file: string;

  constructor(root = configRoot()) {
    this.file = path.join(root, 'credentials.json');
  }

  get path(): string { return this.file; }

  async get(key: string): Promise<string | undefined> {
    const all = await readJson<Record<string, string>>(this.file, {});
    return all[key];
  }

  async set(key: string, value: string): Promise<void> {
    const all = await readJson<Record<string, string>>(this.file, {});
    all[key] = value;
    await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(all, null, 2), { mode: 0o600 });
    await fs.rename(tmp, this.file);
  }
}

export async function seedFromCredentialsFile(
  store: CredentialStore,
  root = configRoot(),
): Promise<{ added: number; updated: number }> {
  const candidates = [process.env.PATAPSCO_CREDENTIALS_FILE, path.join(root, 'credentials')]
    .filter((p): p is string => !!p && p.trim().length > 0);
  for (const file of candidates) {
    let text: string;
    try { text = await fs.readFile(file, 'utf8'); }
    catch { continue; }
    const { added, updated, parsed } = await store.seed(text, (line, detail) => {
      warn(`${file}:${line}: ${detail}`);
    });
    if (!parsed) {
      warn(`${file} declared no usable credentials — each line should be https://<id>:<token>@<host> with optional \`insecure\` or \`ca=<path>\``);
      return { added: 0, updated: 0 };
    }
    info(`seeded ${file}: ${parsed} credential(s) declared, ${added} added, ${updated} TLS setting(s) updated`);
    return { added, updated };
  }
  return { added: 0, updated: 0 };
}

export interface WebContext {
  settings: FileSettings;
  credentials: CredentialStore;
  credentialsPath: string;
  dataRoot?: string;
}

export async function createWebContext(root = configRoot(), dataRoot?: string): Promise<WebContext> {
  const backend = new FileSecretBackend(root);
  const credentials = new CredentialStore(backend, { debug, info, warn, error: (m) => warn(m) });
  await seedFromCredentialsFile(credentials, root);
  return { settings: new FileSettings(root), credentials, credentialsPath: backend.path, dataRoot };
}

export type { Credential };
