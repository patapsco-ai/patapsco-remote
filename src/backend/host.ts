import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { HostClient, type HostDial } from '../core/backend/hostClient.js';
import { hostTarget, windowKey, type Manifest } from '../core/backend/binary.js';
import { findCredential, getServerUrls, onCredentialsChanged } from '../credentials.js';
import { loadCaCerts } from '../http.js';
import { coreLogger } from '../vscode/adapters/coreLogger.js';
import { consentPolicy, detachedAgents, isWorkspaceShared, onBypassChanged } from '../vscode/adapters/localConsent.js';
import { editorAccessMode, localRoots } from '../vscode/adapters/localAccess.js';
import { BinaryUnavailable, cacheBinary, findBinary, readBundle, readManifest, resolveBinary, type BinarySources, type Target } from '../node/backend/binaries.js';
import { installInstructions, type Missing } from '../core/backend/instructions.js';
import type { HostMissing } from '../workspace/host.js';
import { ensureHost } from '../node/backend/launcher.js';
import { openHostSocket } from '../node/backend/hostSocket.js';
import { setHostProblem, setHostStarting, setHostTransport, whenHost } from '../zipties/hostTransport.js';
import { reachZipTies } from '../zipties/resolve.js';
import { feedFor } from '../zipties/feed.js';
import type { ZtDeployment } from '../zipties/api.js';
import { debug, info, warn } from '../log.js';
import { ensureWorkspaceExtension } from '../vscode/adapters/workspaceExtension.js';
import { UI, WS } from '../core/workspaceServe.js';
import { registerUiHandlers } from './ui.js';

const STATE_KEY = 'patapscoRemote.hostState';
export const REGISTRY_AUTH_KEY = 'patapscoRemote.backend.registryAuth';

let client: HostClient | undefined;
let context: vscode.ExtensionContext | undefined;
const readyCbs = new Set<(host: HostClient) => void>();
const knownAgents = new Map<string, Set<string>>();

function config(): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration('patapscoRemote');
}

export function activeHost(): HostClient | undefined {
  return client;
}

export function hostReady(): Promise<HostClient | undefined> {
  return whenHost();
}

/** After every (re)connection: panels re-attach, feeds re-subscribe. */
export function onHostReady(cb: (host: HostClient) => void): () => void {
  readyCbs.add(cb);
  if (client?.ready) cb(client);
  return () => { readyCbs.delete(cb); };
}

export function currentWindowKey(): string {
  return windowKey(
    (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.toString()),
    vscode.workspace.workspaceFile?.toString(),
    vscode.env.sessionId,
  );
}

async function manifest(ctx: vscode.ExtensionContext): Promise<Manifest | undefined> {
  return readManifest(path.join(ctx.extensionPath, 'bin', 'manifest.json'));
}

async function sources(ctx: vscode.ExtensionContext, m: Manifest | undefined, local: boolean): Promise<BinarySources> {
  const c = config();
  const own = await readBundle(ctx.extensionPath);
  return {
    manifest: m,
    explicitPath: local ? c.get<string>('backend.path')?.trim() || undefined : undefined,
    bundled: own ? [own] : [],
    directory: c.get<string>('backend.directory')?.trim() || undefined,
    cacheDir: path.join(ctx.globalStorageUri.fsPath, 'bin'),
    pull: true,
    registry: c.get<string>('backend.registry')?.trim() || undefined,
    registryAuth: await ctx.secrets.get(REGISTRY_AUTH_KEY),
    downloading: (what, task) => Promise.resolve(vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Downloading ${what}…` },
      async () => { const bytes = await task(); void vscode.window.showInformationMessage(`Downloaded ${what}.`); return bytes; },
    )),
  };
}

/** `patapscoRemote.ui.hostBinary`: a remote without its binary gets this side's copy, pulled and cached here once. */
export function registerHostBinaryCommand(ctx: vscode.ExtensionContext): vscode.Disposable {
  return vscode.commands.registerCommand(UI.hostBinary, async (want: Target) => {
    const problems: string[] = [];
    const src = await sources(ctx, await manifest(ctx), false);
    const found = await findBinary(want, src, problems);
    if (!found) return { error: problems.join('; ') || 'not available' };
    if (found.from === 'pull') await cacheBinary(src.cacheDir, found, want).catch((err: unknown) => warn(`caching ${want.os}-${want.arch}: ${String(err)}`));
    return { b64: Buffer.from(found.bytes).toString('base64') };
  });
}

class RemoteBinaryMissing extends BinaryUnavailable {
  constructor(message: string, readonly missing: Missing) {
    super(message, missing.problems);
  }
}

async function localDial(ctx: vscode.ExtensionContext, m: Manifest | undefined): Promise<() => Promise<HostDial>> {
  const target = hostTarget(process.platform, process.arch);
  if (!target) throw new BinaryUnavailable(`zip-ties-client has no build for ${process.platform}-${process.arch}`);
  const bin = await resolveBinary(target, await sources(ctx, m, true));
  info(`zip-ties-client host binary: ${bin}`);
  return async () => {
    const st = await ensureHost(bin, info);
    return { socket: await openHostSocket(`ws://127.0.0.1:${st.port}/host`), token: st.token };
  };
}

interface RemoteHost {
  url?: string;
  token?: string;
  version?: string;
  error?: string;
  missing?: HostMissing;
}

function remoteDial(ctx: vscode.ExtensionContext, m: Manifest | undefined): () => Promise<HostDial> {
  return async () => {
    const c = config();
    await ensureWorkspaceExtension();
    let answer: RemoteHost | undefined;
    try {
      answer = await vscode.commands.executeCommand<RemoteHost>(WS.host, {
        manifest: m,
        registry: c.get<string>('backend.registry')?.trim() || undefined,
        registryAuth: await ctx.secrets.get(REGISTRY_AUTH_KEY),
      });
    } catch (err) {
      throw new Error(`the workspace extension could not start zip-ties-client on ${vscode.env.remoteName}: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (answer?.missing) {
      throw new RemoteBinaryMissing(answer.error || `no zip-ties-client for ${answer.missing.key} on ${vscode.env.remoteName}`,
        { ...answer.missing, where: vscode.env.remoteName ?? 'the remote', manifest: m });
    }
    if (!answer?.url || !answer.token) throw new BinaryUnavailable(answer?.error || `the workspace extension did not start zip-ties-client on ${vscode.env.remoteName}`);
    return { socket: await openHostSocket(answer.url), token: answer.token };
  };
}

function hello(ctx: vscode.ExtensionContext): Record<string, unknown> {
  const key = currentWindowKey();
  const saved = ctx.globalState.get<Record<string, unknown>>(STATE_KEY, {})[key];
  return {
    window: key,
    client: { name: 'vscode', version: String((ctx.extension.packageJSON as { version?: string }).version ?? '') },
    folders: (vscode.workspace.workspaceFolders ?? []).map((f) => ({ path: f.uri.scheme === 'file' ? f.uri.fsPath : f.uri.path, name: f.name })),
    remote: vscode.env.remoteName ? { name: vscode.env.remoteName } : { name: 'local', hostname: os.hostname() },
    state: saved ?? null,
  };
}

export async function saveWindowState(state: unknown): Promise<void> {
  if (!context) return;
  const all = { ...context.globalState.get<Record<string, unknown>>(STATE_KEY, {}), [currentWindowKey()]: state };
  await context.globalState.update(STATE_KEY, all);
}

async function caPemOf(caCertPath: string | undefined): Promise<string | undefined> {
  if (!caCertPath) return undefined;
  try {
    return (await loadCaCerts(caCertPath)).join('\n');
  } catch (err) {
    warn(`zip-ties-client host: CA ${caCertPath}: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}

export async function pushServers(host: HostClient | undefined = client): Promise<void> {
  if (!host?.ready) return;
  const servers = [];
  for (const url of await getServerUrls()) {
    const cred = await findCredential(url);
    if (!cred) continue;
    servers.push({
      url, host: cred.server, id: cred.id, token: cred.token, insecure: !!cred.insecure,
      caPem: await caPemOf(cred.caCertPath), ztPath: cred.ztPath, agent: cred.agent,
    });
  }
  await host.request('servers/set', { servers });
  void followAgents();
}

export async function pushPolicy(host: HostClient | undefined = client): Promise<void> {
  if (!host?.ready) return;
  const c = config();
  const shared: Record<string, boolean> = {};
  for (const keys of knownAgents.values()) for (const k of keys) shared[k] = isWorkspaceShared(k);
  const permission = c.get<string>('chat.acpPermissionPolicy', 'allow_once');
  await host.request('policy/set', {
    permissionPolicy: permission === 'ask' || permission === 'deny' ? permission : 'allow_once',
    editorAccess: editorAccessMode(),
    acpCwd: c.get<string>('chat.acpCwd') || localRoots()[0] || undefined,
    shared,
    detached: detachedAgents(),
    consent: consentPolicy(),
  });
}

const followed = new Map<string, () => void>();

/** Agent keys the policy names in `shared`: whatever each server lists, kept live from its feed. */
async function followAgents(): Promise<void> {
  const urls = await getServerUrls();
  for (const [url, stop] of followed) if (!urls.includes(url)) { stop(); followed.delete(url); knownAgents.delete(url); }
  for (const url of urls) {
    if (followed.has(url)) continue;
    const reach = await reachZipTies(url).catch(() => undefined);
    if (!reach?.client) continue;
    const host = reach.client.host;
    followed.set(url, feedFor(reach.client).subscribe('deployments', (items) => {
      const keys = new Set((items as ZtDeployment[]).map((d) => `${host}/zt/${d.id}`));
      const had = knownAgents.get(url);
      knownAgents.set(url, keys);
      if (!had || had.size !== keys.size || [...keys].some((k) => !had.has(k))) void pushPolicy().catch(() => undefined);
    }));
  }
}

const RETRY = 'Retry';
const SETTINGS = 'Open Settings';
const HOW = 'How to Install It';

async function showInstructions(missing: Missing): Promise<void> {
  const doc = await vscode.workspace.openTextDocument({ content: installInstructions(missing), language: 'markdown' });
  await vscode.window.showTextDocument(doc, { preview: true });
}

export function startBackend(ctx: vscode.ExtensionContext): void {
  context = ctx;
  ctx.subscriptions.push(
    registerHostBinaryCommand(ctx),
    vscode.commands.registerCommand('patapscoRemote.backend.setRegistryCredentials', async () => {
      const user = await vscode.window.showInputBox({ prompt: 'Registry user for zip-ties-client downloads (empty: forget the saved credentials)' });
      if (user === undefined) return;
      if (!user) { await ctx.secrets.delete(REGISTRY_AUTH_KEY); return; }
      const password = await vscode.window.showInputBox({ prompt: `Password or token for ${user}`, password: true });
      if (password) await ctx.secrets.store(REGISTRY_AUTH_KEY, `${user}:${password}`);
    }),
    vscode.commands.registerCommand('patapscoRemote.backend.retry', () => retryBackend()),
  );
  setHostStarting(start(ctx));
}

export async function retryBackend(): Promise<void> {
  if (!context || client) return;
  const next = start(context);
  setHostStarting(next);
  if (await next) void vscode.commands.executeCommand('patapscoRemote.refresh');
}

async function start(ctx: vscode.ExtensionContext): Promise<HostClient | undefined> {
  const m = await manifest(ctx);
  try {
    const dial = vscode.env.remoteName ? remoteDial(ctx, m) : await localDial(ctx, m);
    const host = new HostClient({
      dial,
      hello: () => hello(ctx),
      log: coreLogger,
      onReady: async () => {
        await pushServers(host);
        await pushPolicy(host);
        for (const cb of readyCbs) cb(host);
      },
    });
    registerUiHandlers(host, ctx, { pushPolicy: () => pushPolicy(host) });
    setHostTransport(host);
    client = host;
    await host.start();
    info(`zip-ties-client host ${host.info?.version ?? '?'} (pid ${host.info?.pid ?? '?'}) serves this window`);
    ctx.subscriptions.push(
      { dispose: () => { host.close(); setHostTransport(undefined); } },
      onCredentialsChanged(() => { void pushServers(host).catch((err: unknown) => warn(`servers/set: ${String(err)}`)); }),
      { dispose: onBypassChanged(() => { void pushPolicy(host).catch((err: unknown) => debug(`policy/set: ${String(err)}`)); }) },
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('patapscoRemote.chat')) void pushPolicy(host).catch(() => undefined);
      }),
    );
    return host;
  } catch (err) {
    client?.close();
    client = undefined;
    setHostTransport(undefined);
    const why = err instanceof Error ? err.message : String(err);
    setHostProblem(why);
    warn(`zip-ties-client host: ${why}`);
    const missing = err instanceof RemoteBinaryMissing ? err.missing
      : err instanceof BinaryUnavailable && !vscode.env.remoteName
        ? { key: `${process.platform}-${process.arch}`, where: 'this computer', manifest: m, problems: err.problems }
        : undefined;
    void vscode.window.showErrorMessage(
      `Patapsco Remote could not start zip-ties-client: ${why}. Agents, chats and huddles need it; set patapscoRemote.backend.path, patapscoRemote.backend.directory or patapscoRemote.backend.registry.`,
      ...(missing ? [HOW] : []), RETRY, SETTINGS,
    ).then((choice) => {
      if (choice === HOW && missing) void showInstructions(missing);
      else if (choice === RETRY) void retryBackend();
      else if (choice === SETTINGS) void vscode.commands.executeCommand('workbench.action.openSettings', 'patapscoRemote.backend');
    });
    return undefined;
  }
}
