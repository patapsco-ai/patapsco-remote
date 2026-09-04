import * as vscode from 'vscode';
import { promises as fs } from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { DevPodClient, DevPodListClient, WorkspaceClient, WorkspaceListClient, type AgentWorkspace, type ProbeOutcome } from './api.js';
import { findCredential, findCredentialByHost, type Credential } from './credentials.js';
import { debug, info, warn, error as logError } from './log.js';
import { parseAuthority } from './core/authority.js';
import { isConnectablePhase } from './core/phase.js';
import { openTunnel } from './core/connection/openTunnel.js';
import {
  candidateInstallBases,
  remoteServerDirName,
  selectInstallBase,
  NoWritableTargetError,
  type WritabilityResult,
} from './core/install/installTarget.js';
import {
  resolveServerTarget,
  describeServerTarget,
  archOfElfHeader,
  type RemotePlatform,
  type ServerTarget,
  type ServerTargetResolution,
} from './core/install/serverTarget.js';
import type { TunnelChannel } from './core/ports.js';
import { tlsOptionsFor } from './http.js';
import { WsTunnelTransport } from './vscode/adapters/wsTunnelTransport.js';
import { systemClock } from './vscode/adapters/systemClock.js';
import { coreLogger } from './vscode/adapters/coreLogger.js';

// Authority encoding lives in core now; re-export the builders so existing
// callers (extension.ts) keep importing them from here.
export { devPodAuthority, workspaceAuthority } from './core/authority.js';

const execFileAsync = promisify(execFile);
const SERVER_BUNDLE_CACHE_DIR = path.join(os.homedir(), '.cache', 'patapsco-remote');
const DEFAULT_BUNDLE_QUALITY = 'stable';


/**
 * Anything that can be a VS Code Remote target through the platform: a
 * `DevPodClient` (single pod / cluster worker) or a `WorkspaceClient`
 * (zipspace-backed agent workspace). The protocol surface is the same
 * — see `VSCodeRemoteSurface` in api.ts.
 */
interface RemoteSurface {
  probeWritable(paths: string[]): Promise<ProbeOutcome | null>;
  checkVSCodeServer(commit: string, base?: string): Promise<boolean>;
  uploadVSCodeServer(archive: Uint8Array, commit?: string, base?: string): Promise<unknown>;
  connectUrl(): string;
  portForwardUrl(port: number): string;
  mintOTP(tunnel: string, commit?: string, base?: string): Promise<string>;
  clearCachedOTP(): void;
}

/**
 * RemoteAuthorityResolver for the "patapsco-remote" scheme.
 *
 * Routes `patapsco-remote+<podName>.<ns>.<host>` to the dev-pod BFF and
 * `patapsco-remote+ws~<sid>~<name>.<host>` to the agent-workspace BFF. Both
 * back-ends speak the same VS Code Server install + WS exec protocol
 * (the BFF refactor shares pkg/podexec), so the rest of the resolver
 * is back-end agnostic.
 */
export class PatapscoRemoteResolver implements vscode.RemoteAuthorityResolver {
  private serverUrl: string | undefined;
  private credential: Credential | undefined;
  private surface: RemoteSurface | undefined;
  private labelForLogs = 'remote';
  /** What the remote reported about itself in the writability probe; undefined against an older BFF. */
  private remotePlatform: RemotePlatform | undefined;
  private uploadedByCommit = new Set<string>();
  private archiveCacheByCommit = new Map<string, Uint8Array>();
  private installBase: string | undefined;
  private readonly transport = new WsTunnelTransport(() => tlsOptionsFor(this.credential ?? {}));
  /** Guards the WS-failure notification so reconnect attempts don't spam it. */
  private wsErrorShown = false;

  constructor(_context: vscode.ExtensionContext) {}

  // VS Code calls this factory when the remote extension host forwards a port.
  tunnelFactory = (
    tunnelOptions: vscode.TunnelOptions,
    tunnelCreationOptions?: vscode.TunnelCreationOptions
  ): PromiseLike<vscode.Tunnel> | undefined => {
    if (!this.surface) {
      logError('tunnelFactory called before resolver finished');
      return undefined;
    }
    return this.openPortForwardTunnel(this.surface, tunnelOptions, tunnelCreationOptions) as PromiseLike<vscode.Tunnel>;
  };

  /**
   * Throw a fatal resolve error AND make sure the user actually sees why.
   *
   * VS Code suppresses its own error UI for a `NotAvailable` flagged `handled`,
   * so a resolver that doesn't surface its own message leaves the user in a
   * bare "Disconnected from vscode-remote" window with no explanation (exactly
   * what an unreachable / undeployed agent-workspace pod produced). Showing the
   * message ourselves guarantees it lands regardless of the handled flag.
   */
  private failResolve(message: string): never {
    logError(`resolve (${this.labelForLogs}): ${message}`);
    void vscode.window.showErrorMessage(`Patapsco Remote: ${message}`);
    throw vscode.RemoteAuthorityResolverError.NotAvailable(message, true);
  }

  async resolve(
    authority: string,
    _context: vscode.RemoteAuthorityResolverContext
  ): Promise<vscode.ResolverResult> {
    const target = parseAuthority(authority);

    // Resolve server URL: look up credential by host, or fall back to config.
    if (target.serverHost) {
      this.credential = await findCredentialByHost(target.serverHost);
      this.serverUrl = this.credential
        ? `${this.credential.scheme}://${this.credential.server}`
        : `https://${target.serverHost}`;
    } else {
      this.serverUrl = vscode.workspace.getConfiguration('patapscoRemote').get<string>('serverUrl');
    }
    if (!this.serverUrl) {
      this.serverUrl = await vscode.window.showInputBox({
        prompt: 'Enter the Patapsco AI Platform server URL',
        placeHolder: 'https://platform.example.com',
      });
      if (!this.serverUrl) {
        throw vscode.RemoteAuthorityResolverError.NotAvailable('Server URL is required', true);
      }
    }
    if (!this.credential) {
      this.credential = await findCredential(this.serverUrl);
    }
    if (!this.credential) {
      throw vscode.RemoteAuthorityResolverError.NotAvailable(
        `No credential found for ${this.serverUrl}. Add one in the Patapsco Remote settings panel.`,
        true,
      );
    }

    if (target.kind === 'devpod') {
      this.labelForLogs = `pod ${target.podName} in ${target.namespace}`;
      // Verify the pod is running first.
      const list = new DevPodListClient(this.serverUrl, this.credential);
      const pod = await list.getStatus(target.podName, target.namespace).catch((err: Error) => {
        throw vscode.RemoteAuthorityResolverError.NotAvailable(
          `Pod ${target.podName} in ${target.namespace}: ${err.message}`,
          true,
        );
      });
      // Accept any connectable phase, not just literal "Running": a cluster's
      // parent ZSD reports "Ready" while its leader pod runs, and the unified
      // remote-dev surface uses several live words. (Same predicate the tree uses.)
      if (!isConnectablePhase(pod.phase ?? '')) {
        throw vscode.RemoteAuthorityResolverError.TemporarilyNotAvailable(
          `Pod ${target.podName} is ${pod.phase}, waiting to become ready`,
        );
      }
      this.surface = new DevPodClient(this.serverUrl, this.credential, target.podName, target.namespace);
    } else {
      this.labelForLogs = `workspace ${target.sessionID}:${target.name}`;
      // Verify the workspace pod is actually deployed and connectable before we
      // try to install the server / open the WS — otherwise an undeployed
      // workspace (e.g. an agent whose backing workspace never came up) drops
      // the user into a bare "Disconnected from vscode-remote" window with no
      // explanation. There's no per-workspace status endpoint, so match against
      // the workspace list. (Dev pods use getStatus above for the same guard.)
      const list = new WorkspaceListClient(this.serverUrl, this.credential);
      let workspaces: AgentWorkspace[];
      try {
        workspaces = await list.list();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.failResolve(`Couldn't reach ${target.serverHost} to check agent workspace "${target.name}": ${msg}`);
      }
      const ws = workspaces.find((w) => w.session_id === target.sessionID && w.name === target.name);
      if (!ws) {
        this.failResolve(
          `Agent workspace "${target.name}" isn't deployed on ${target.serverHost} — no matching workspace exists. `
          + `Its pod likely failed to deploy (the agent is attached to a workspace that never came up). `
          + `Check the agent deployment's workspace status on the platform.`,
        );
      }
      const phase = ws.phase ?? ws.status ?? '';
      if (!isConnectablePhase(phase)) {
        throw vscode.RemoteAuthorityResolverError.TemporarilyNotAvailable(
          `Agent workspace "${target.name}" is ${phase || 'not ready'} — its pod isn't reachable yet. `
          + `Waiting for it to become ready…`,
        );
      }
      this.surface = new WorkspaceClient(this.serverUrl, this.credential, target.sessionID, target.name);
    }

    // Pick a writable install base on the remote (home → … → /tmp). The remote
    // only reports writability; we own targeting, so this works on any image.
    try {
      this.installBase = await this.resolveInstallBase(this.surface);
    } catch (err) {
      if (err instanceof NoWritableTargetError) {
        throw vscode.RemoteAuthorityResolverError.NotAvailable(err.message, true);
      }
      warn(`Install-base probe errored; using server default: ${err instanceof Error ? err.message : String(err)}`);
      this.installBase = undefined;
    }

    // Ensure the target has a VS Code Server bundle matching the active client commit.
    try {
      await this.ensureServerBundle(this.surface, this.installBase);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.failResolve(
        `Couldn't prepare the VS Code Server on ${this.labelForLogs}: ${msg}. `
        + `The pod may be unreachable or still starting up.`,
      );
    }

    const commit = vscode.env.appCommit || undefined;
    const base = this.installBase;
    const wsUrl = this.surface.connectUrl();
    const surface = this.surface;
    const result = new vscode.ManagedResolvedAuthority(() => this.openWebSocket(wsUrl, surface, commit, base)) as vscode.ResolverResult;
    (result as { tunnelFactory?: PatapscoRemoteResolver['tunnelFactory'] }).tunnelFactory = this.tunnelFactory;
    result.tunnelFeatures = {
      elevation: false,
      privacyOptions: [
        { themeIcon: 'lock', id: 'private', label: 'Private' } as vscode.TunnelPrivacy,
      ],
    };
    return result;
  }

  /** Probe the remote for a writable install base; `undefined` falls back to the server default. */
  private async resolveInstallBase(surface: RemoteSurface): Promise<string | undefined> {
    const serverDirName = remoteServerDirName(vscode.env.appName);
    const candidates = candidateInstallBases({ serverDirName });
    const outcome = await surface.probeWritable(candidates);
    if (!outcome) {
      debug('Writability probe unavailable; using server-default install base');
      return undefined;
    }
    // Same round trip tells us which server build can actually exec there.
    this.remotePlatform = outcome.platform;
    if (this.serverTargetResolution().musl) {
      warn(
        `${this.labelForLogs} runs a musl libc (Alpine-family image). The stock server builds link `
        + `glibc and won't start there — set patapscoRemote.vscodeServerBundlePath to an alpine bundle `
        + `if the connect fails.`,
      );
    }
    const { base } = await selectInstallBase(candidates, async () => outcome.results);
    info(`Selected install base ${base} on ${this.labelForLogs}`);
    return base;
  }

  /**
   * Which `server-linux-<target>` build this remote needs. Resolved after the
   * probe, so it reflects the remote's own uname whenever the BFF reports it.
   */
  private serverTargetResolution(): ServerTargetResolution {
    return resolveServerTarget({
      configured: vscode.workspace.getConfiguration('patapscoRemote').get<string>('serverBundleLinuxArch'),
      probed: this.remotePlatform,
      localArch: process.arch,
    });
  }

  private serverTarget(): ServerTarget {
    return this.serverTargetResolution().target;
  }

  private async ensureServerBundle(surface: RemoteSurface, base?: string): Promise<void> {
    const commit = vscode.env.appCommit;
    if (!commit) {
      throw vscode.RemoteAuthorityResolverError.NotAvailable(
        'Unable to determine local VS Code commit; cannot prepare server bundle.',
        true,
      );
    }
    // Arch belongs in the key: a session that re-probes and lands on a different
    // target must re-upload, not reuse the bundle it already sent.
    const resolution = this.serverTargetResolution();
    const arch = resolution.target;
    const cacheKey = `${this.serverUrl}|${this.labelForLogs}|${commit}|${arch}|${base ?? 'default'}`;
    if (this.uploadedByCommit.has(cacheKey)) {
      debug(`Skipping VS Code Server upload (already uploaded this session): ${cacheKey}`);
      return;
    }
    const alreadyInstalled = await surface.checkVSCodeServer(commit, base);
    if (alreadyInstalled) {
      info(`VS Code Server (commit ${commit}) already installed on ${this.labelForLogs}, skipping upload`);
      this.uploadedByCommit.add(cacheKey);
      return;
    }
    info(
      `Preparing VS Code Server bundle for commit ${commit}: `
      + describeServerTarget(resolution, this.remotePlatform),
    );
    const archive = await this.getOrCreateServerArchive(commit, arch);
    info(`Uploading VS Code Server bundle (${archive.byteLength} bytes) to ${this.labelForLogs}`);
    await surface.uploadVSCodeServer(archive, commit, base);
    info(`VS Code Server bundle uploaded for commit ${commit}`);
    this.uploadedByCommit.add(cacheKey); // bytes sent — don't resend on retry

    // Confirm the extract actually landed (status now resolves <base>/<commit>
    // reliably). A bad extract already throws at upload (502 + stderr); this
    // catches any other "200 but nothing installed" case with one clear error
    // instead of the silent connect-502 retry loop.
    if (!(await surface.checkVSCodeServer(commit, base))) {
      throw vscode.RemoteAuthorityResolverError.NotAvailable(
        `VS Code Server upload succeeded but nothing installed at ${base ?? '$HOME/.vscode-server'}/${commit} on ${this.labelForLogs}. `
        + `Server-side install failure — the bundle didn't extract to bin/code-server. Try a different image, or check the remote-dev install logs.`,
        true,
      );
    }
  }

  private async getOrCreateServerArchive(commit: string, arch: ServerTarget): Promise<Uint8Array> {
    // Keyed by arch as well as commit: one window can resolve two remotes of
    // different architectures on the same client commit.
    const key = `${commit}|${arch}`;
    const cached = this.archiveCacheByCommit.get(key);
    if (cached) {
      return cached;
    }
    const sourcePath = await this.resolveServerSourcePath(commit);
    debug(`Resolved VS Code Server source path: ${sourcePath}`);
    let archive: Uint8Array;
    const stat = await fs.stat(sourcePath);
    if (stat.isDirectory()) {
      archive = await this.tarDirectory(sourcePath, commit);
    } else {
      archive = await fs.readFile(sourcePath);
    }
    this.archiveCacheByCommit.set(key, archive);
    return archive;
  }

  private async resolveServerSourcePath(commit: string): Promise<string> {
    const configuredPath = getConfiguredBundlePath(commit);
    if (configuredPath) {
      if (!(await pathExists(configuredPath))) {
        throw vscode.RemoteAuthorityResolverError.NotAvailable(
          `Configured patapscoRemote.vscodeServerBundlePath does not exist: ${configuredPath}`,
          true,
        );
      }
      debug(`Using configured VS Code Server bundle path: ${configuredPath}`);
      return configuredPath;
    }
    const arch = this.serverTarget();
    for (const candidate of getDefaultBundleCandidates(commit, arch)) {
      if (!(await pathExists(candidate))) continue;
      if (!(await candidateArchMatches(candidate, arch))) continue;
      debug(`Found VS Code Server candidate path: ${candidate}`);
      return candidate;
    }
    const downloaded = await maybeDownloadServerBundle(commit, arch);
    if (downloaded) return downloaded;
    throw vscode.RemoteAuthorityResolverError.NotAvailable(
      `Could not locate a linux-${arch} VS Code Server for commit ${commit}. Set patapscoRemote.vscodeServerBundlePath to a commit directory or .tar.gz archive.`,
      true,
    );
  }

  private async tarDirectory(sourceDir: string, commit: string): Promise<Uint8Array> {
    const tempArchive = path.join(os.tmpdir(), `vscode-server-${commit}.tar.gz`);
    await execFileAsync('tar', ['-czf', tempArchive, '-C', sourceDir, '.']);
    return fs.readFile(tempArchive);
  }

  /**
   * Local-port → remote-port bridge. Each incoming TCP connection on the
   * local port mints a fresh OTP and opens its own WebSocket so multiple
   * streams don't multiplex over one connection.
   */
  private async openPortForwardTunnel(
    surface: RemoteSurface,
    tunnelOptions: vscode.TunnelOptions,
    _tunnelCreationOptions?: vscode.TunnelCreationOptions,
  ): Promise<vscode.Tunnel | undefined> {
    const remotePort = tunnelOptions.remoteAddress.port;
    info(`Opening port-forward tunnel for remote port ${remotePort}`);

    return new Promise((resolve, reject) => {
      const localServer = net.createServer();
      let settled = false;

      localServer.on('error', (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      });

      localServer.listen(0, '127.0.0.1', () => {
        const localAddr = localServer.address() as net.AddressInfo;
        const localPort = localAddr.port;
        debug(`Port-forward local server listening on 127.0.0.1:${localPort}`);

        localServer.on('connection', async (socket) => {
          // Each TCP connection gets its own freshly-authorized tunnel. The
          // core orchestrator resolves only once the channel is open, so we
          // can wire the socket without an explicit pre-open buffer.
          try {
            const channel = await openTunnel({
              baseUrl: surface.portForwardUrl(remotePort),
              tunnelClass: 'port-forward',
              token: this.credential?.token ?? '',
              mintOTP: (cls) => surface.mintOTP(cls),
              clearCachedOTP: () => surface.clearCachedOTP(),
              transport: this.transport,
              logger: coreLogger,
              clock: systemClock,
              maxRetries: 1,
              label: `${this.labelForLogs}:${remotePort}`,
            });
            channel.onMessage((data) => socket.write(Buffer.from(data)));
            channel.onClose(() => socket.destroy());
            channel.onEnd(() => socket.end());
            socket.on('data', (data: Buffer) => channel.send(data));
            socket.on('close', () => channel.close());
            socket.on('error', (err) => {
              logError(`Port-forward socket error for port ${remotePort}`, err);
              channel.close();
            });
          } catch (err) {
            logError(`Port-forward connection error for port ${remotePort}`, err as Error);
            socket.destroy();
          }
        });

        info(`Port-forward tunnel ready: 127.0.0.1:${localPort} → ${this.labelForLogs}:${remotePort}`);
        settled = true;

        const disposeEmitter = new vscode.EventEmitter<void>();
        const tunnel: vscode.Tunnel = {
          remoteAddress: { host: '127.0.0.1', port: remotePort },
          localAddress: { host: '127.0.0.1', port: localPort },
          privacy: 'private',
          onDidDispose: disposeEmitter.event,
          dispose(): void {
            localServer.close();
            disposeEmitter.fire();
          },
        };
        resolve(tunnel);
      });
    });
  }

  /**
   * Open the VS Code Remote WebSocket via the core tunnel orchestrator
   * (mint OTP → authorize with PAT + `?t=` → open, retrying on auth failure),
   * then adapt the resulting channel to VS Code's ManagedMessagePassing.
   */
  private async openWebSocket(url: string, surface: RemoteSurface, commit?: string, base?: string): Promise<vscode.ManagedMessagePassing> {
    let channel: TunnelChannel;
    try {
      channel = await openTunnel({
        baseUrl: url,
        tunnelClass: 'vscode-remote',
        token: this.credential?.token ?? '',
        // Seal commit + chosen install base into the OTP so connect starts the
        // matching code-server from `<base>/<commit>` (BFF defaults if absent).
        mintOTP: (cls) => surface.mintOTP(cls, commit, base),
        clearCachedOTP: () => surface.clearCachedOTP(),
        transport: this.transport,
        logger: coreLogger,
        clock: systemClock,
        label: this.labelForLogs,
      });
    } catch (err) {
      // The WS open is the first thing that actually dials the pod, so a failure
      // here usually means the pod is unreachable. VS Code only shows a generic
      // "Disconnected" for a rejected managed-connection factory, so surface the
      // reason ourselves (once — reconnect attempts would otherwise spam it).
      const msg = err instanceof Error ? err.message : String(err);
      logError(`WebSocket connect failed for ${this.labelForLogs}`, err);
      if (!this.wsErrorShown) {
        this.wsErrorShown = true;
        void vscode.window.showErrorMessage(
          `Patapsco Remote: couldn't connect to ${this.labelForLogs} — the pod may be unreachable or still starting. ${msg}`,
        );
      }
      throw err;
    }

    const messageEmitter = new vscode.EventEmitter<Uint8Array>();
    const closeEmitter = new vscode.EventEmitter<Error | undefined>();
    const endEmitter = new vscode.EventEmitter<void>();
    channel.onMessage((data) => messageEmitter.fire(data));
    channel.onClose((err) => closeEmitter.fire(err));
    channel.onEnd(() => endEmitter.fire());

    return {
      onDidReceiveMessage: messageEmitter.event,
      onDidClose: closeEmitter.event,
      onDidEnd: endEmitter.event,
      send: (data) => channel.send(data),
      end: () => channel.close(),
    };
  }
}

export async function prefetchServerBundleForCurrentCommit(): Promise<void> {
  const commit = vscode.env.appCommit;
  if (!commit) {
    warn('Skipping server bundle prefetch: vscode.env.appCommit is unavailable');
    return;
  }

  const configuredPath = getConfiguredBundlePath(commit);
  if (configuredPath) {
    if (await pathExists(configuredPath)) {
      debug(`Server bundle prefetch: configured path exists (${configuredPath})`);
    } else {
      warn(`Server bundle prefetch: configured path missing (${configuredPath})`);
    }
    return;
  }

  // Activation-time warm-up: no remote is known yet, so this can only guess from
  // the local machine. A connect whose probe reports a different arch downloads
  // the right bundle then — the cache is keyed by arch, so the two can coexist.
  const arch = resolveServerTarget({
    configured: vscode.workspace.getConfiguration('patapscoRemote').get<string>('serverBundleLinuxArch'),
    localArch: process.arch,
  }).target;

  for (const candidate of getDefaultBundleCandidates(commit, arch)) {
    if (!(await pathExists(candidate))) continue;
    if (!(await candidateArchMatches(candidate, arch))) continue;
    debug(`Server bundle prefetch: found local candidate (${candidate})`);
    return;
  }

  const downloaded = await maybeDownloadServerBundle(commit, arch);
  if (downloaded) {
    info(`Prefetched VS Code Server bundle: ${downloaded}`);
  }
}

function getConfiguredBundlePath(commit: string): string | undefined {
  const configuredPath = vscode.workspace.getConfiguration('patapscoRemote').get<string>('vscodeServerBundlePath');
  if (!configuredPath) return undefined;
  return configuredPath
    .replaceAll('${commit}', commit)
    .replace(/^~(?=\/|$)/, os.homedir());
}

function getDefaultBundleCandidates(commit: string, arch: ServerTarget): string[] {
  const home = os.homedir();
  const autoDownloaded = path.join(
    SERVER_BUNDLE_CACHE_DIR,
    `vscode-server-${commit}-linux-${arch}.tar.gz`,
  );
  return [
    path.join(home, '.vscode-server', 'bin', commit),
    path.join(home, '.cursor-server', 'bin', commit),
    path.join(home, '.cursor', 'servers', commit),
    path.join(home, '.vscode-remote', 'bin', commit),
    path.join(home, '.cache', 'patapsco-remote', `vscode-server-${commit}.tar.gz`),
    autoDownloaded,
  ];
}

/**
 * Reject a local server directory whose bundled node can't run on the remote.
 * These trees come from whatever devcontainer or editor left them behind — same
 * commit is no guarantee of the same architecture, and they're preferred over
 * the arch-named download, so an unchecked match ships a bundle that dies at
 * exec. Unreadable or unrecognized headers pass: only a definite mismatch
 * disqualifies a candidate.
 */
async function candidateArchMatches(candidate: string, arch: ServerTarget): Promise<boolean> {
  let stat: import('fs').Stats;
  try {
    stat = await fs.stat(candidate);
  } catch {
    return true;
  }
  if (!stat.isDirectory()) return true; // tarballs are user-placed; treat as intentional
  let header: Buffer;
  try {
    const fh = await fs.open(path.join(candidate, 'node'), 'r');
    try {
      header = Buffer.alloc(20);
      await fh.read(header, 0, 20, 0);
    } finally {
      await fh.close();
    }
  } catch {
    return true;
  }
  const found = archOfElfHeader(header);
  if (found && found !== arch) {
    debug(`Skipping ${candidate}: bundled node is linux-${found}, remote needs linux-${arch}`);
    return false;
  }
  return true;
}

async function maybeDownloadServerBundle(commit: string, arch: ServerTarget): Promise<string | undefined> {
  const autoDownload = vscode.workspace
    .getConfiguration('patapscoRemote')
    .get<boolean>('autoDownloadServerBundle', true);
  if (!autoDownload) {
    debug('Auto-download disabled by patapscoRemote.autoDownloadServerBundle');
    return undefined;
  }
  const quality = vscode.workspace
    .getConfiguration('patapscoRemote')
    .get<string>('serverBundleQuality', DEFAULT_BUNDLE_QUALITY) || DEFAULT_BUNDLE_QUALITY;
  const outputPath = path.join(SERVER_BUNDLE_CACHE_DIR, `vscode-server-${commit}-linux-${arch}.tar.gz`);

  if (await pathExists(outputPath)) {
    debug(`Using cached downloaded bundle: ${outputPath}`);
    return outputPath;
  }

  await fs.mkdir(SERVER_BUNDLE_CACHE_DIR, { recursive: true });

  const url = `https://update.code.visualstudio.com/commit:${commit}/server-linux-${arch}/${quality}`;
  info(`Downloading VS Code Server bundle for commit ${commit} (linux-${arch}, ${quality})`);
  debug(`Download URL: ${url}`);

  const resp = await fetch(url);
  if (!resp.ok) {
    warn(`Failed to download VS Code Server bundle (${resp.status} ${resp.statusText})`);
    return undefined;
  }
  const bytes = new Uint8Array(await resp.arrayBuffer());
  await fs.writeFile(outputPath, bytes);
  info(`Downloaded VS Code Server bundle to ${outputPath}`);
  return outputPath;
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}
