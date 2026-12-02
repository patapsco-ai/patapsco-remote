import * as vscode from 'vscode';
import { coreLogger } from './vscode/adapters/coreLogger.js';
import {
  CredentialStore,
  CREDENTIALS_KEY,
  normalizeZtPath,
  parseCredentialLine,
  parseCredentials,
  toHost,
  type Credential,
  type SecretBackend,
} from './core/credentials/store.js';

export type { Credential };
export { parseCredentialLine, parseCredentials, toHost };

class SecretStorageBackend implements SecretBackend {
  constructor(private readonly secrets: vscode.SecretStorage) {}
  get(key: string): Promise<string | undefined> { return Promise.resolve(this.secrets.get(key)); }
  set(key: string, value: string): Promise<void> { return Promise.resolve(this.secrets.store(key, value)); }
}

let store: CredentialStore | undefined;
const listeners = new Set<() => void>();

/** Any add, edit, delete or import: the zip-ties-client host is handed the new list. The web relay shares this file,
 *  so no runtime `vscode` here. */
export function onCredentialsChanged(cb: () => void): { dispose(): void } {
  listeners.add(cb);
  return { dispose: () => { listeners.delete(cb); } };
}

async function changes<T>(p: Promise<T>): Promise<T> {
  const v = await p;
  for (const cb of listeners) cb();
  return v;
}

export function initCredentialStore(context: vscode.ExtensionContext): void {
  store = new CredentialStore(new SecretStorageBackend(context.secrets), coreLogger);
}

function getStore(): CredentialStore {
  if (!store) throw new Error('CredentialStore not initialized. Call initCredentialStore() first.');
  return store;
}

export { CREDENTIALS_KEY };

export async function getAllCredentials(): Promise<Credential[]> {
  return getStore().getAll();
}

export async function findCredential(serverUrl: string): Promise<Credential | undefined> {
  return getStore().getForServer(serverUrl);
}

export async function findCredentialByHost(serverHost: string): Promise<Credential | undefined> {
  return getStore().getForHost(serverHost);
}

export async function getServerUrls(): Promise<string[]> {
  return getStore().serverUrls();
}

export async function addCredential(cred: Credential): Promise<void> {
  return changes(getStore().add(cred));
}

export async function isServerInsecure(serverUrlOrHost: string): Promise<boolean> {
  return getStore().isInsecure(serverUrlOrHost);
}

export async function serverCaCertPath(serverUrlOrHost: string): Promise<string | undefined> {
  return getStore().caCertPath(serverUrlOrHost);
}

export async function setServerInsecure(serverUrlOrHost: string, insecure: boolean): Promise<boolean> {
  return changes(getStore().setInsecure(serverUrlOrHost, insecure));
}

export async function setServerCaCertPath(serverUrlOrHost: string, caCertPath: string): Promise<boolean> {
  return changes(getStore().setCaCertPath(serverUrlOrHost, caCertPath));
}

export async function setServerZtPath(serverUrlOrHost: string, ztPath: string): Promise<boolean> {
  if (ztPath.trim() && normalizeZtPath(ztPath) === undefined) return false;
  await changes(getStore().setZtPath(serverUrlOrHost, ztPath));
  return true;
}

export async function updateCredential(index: number, cred: Credential): Promise<void> {
  return changes(getStore().update(index, cred));
}

export async function deleteCredential(index: number): Promise<void> {
  return changes(getStore().delete(index));
}

export async function forgetAgent(serverHost: string): Promise<boolean> {
  return changes(getStore().forgetAgent(serverHost));
}

export async function importCredentials(lines: string): Promise<number> {
  return changes(getStore().import(lines));
}
