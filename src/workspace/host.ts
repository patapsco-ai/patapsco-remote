import * as path from 'node:path';
import * as vscode from 'vscode';
import { hostTarget, parseManifest, platformKey } from '../core/backend/binary.js';
import { BinaryUnavailable, cacheBinary, cachePath, findBinary, siblingBundles } from '../node/backend/binaries.js';
import { ensureHost } from '../node/backend/launcher.js';
import { UI, WS } from '../core/workspaceServe.js';
import { info, warn } from '../log.js';

interface HostAsk {
  manifest?: unknown;
  registry?: string;
  registryAuth?: string;
}

export interface HostMissing {
  key: string;
  remoteCache?: string;
  problems: string[];
}

/**
 * docs/zip-ties-client-backend.md "Where the host runs": zip-ties-client on the remote — a platform VSIX installed
 * here, this side's cache, bytes the UI fetched, or a pull from here; reached from the UI through port forwarding.
 */
export function registerHostCommand(ctx: vscode.ExtensionContext): vscode.Disposable {
  return vscode.commands.registerCommand(WS.host, async (ask: HostAsk = {}) => {
    const target = hostTarget(process.platform, process.arch);
    if (!target) return { error: `zip-ties-client has no build for ${process.platform}-${process.arch}` };
    const manifest = parseManifest(ask.manifest);
    const cacheDir = path.join(ctx.globalStorageUri.fsPath, 'bin');
    const where = vscode.env.remoteName ?? 'this machine';
    try {
      let fetched: string | undefined;
      const problems: string[] = [];
      const found = await findBinary(target, {
        manifest,
        bundled: await siblingBundles(ctx.extensionPath),
        cacheDir,
        peer: async () => {
          const r = await vscode.commands.executeCommand<{ b64?: string; error?: string }>(UI.hostBinary, target);
          if (r?.error) throw new Error(r.error);
          if (r?.b64) fetched = `Copied zip-ties-client (${platformKey(target.os, target.arch)}) from this computer to ${where}.`;
          return r?.b64 ? Buffer.from(r.b64, 'base64') : undefined;
        },
        pull: true,
        registry: ask.registry,
        registryAuth: ask.registryAuth,
        downloading: (what, task) => Promise.resolve(vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: `Downloading ${what} to ${where}…` },
          async () => { const bytes = await task(); fetched = `Downloaded ${what} to ${where}.`; return bytes; },
        )),
      }, problems);
      if (!found) {
        throw new BinaryUnavailable(`no zip-ties-client for ${platformKey(target.os, target.arch)} on ${where}`, problems);
      }
      if (found.from === 'bundled') info(`zip-ties-client ${found.manifest.tag ?? found.manifest.version}: from a platform VSIX installed on ${where}`);
      const bin = await cacheBinary(cacheDir, found, target);
      if (fetched) void vscode.window.showInformationMessage(fetched);
      const st = await ensureHost(bin, info);
      const external = await vscode.env.asExternalUri(vscode.Uri.parse(`http://127.0.0.1:${st.port}`));
      const url = `${external.scheme === 'https' ? 'wss' : 'ws'}://${external.authority}/host`;
      info(`zip-ties-client host ${st.version} on ${vscode.env.remoteName ?? 'local'}: port ${st.port}, reached at ${external.authority}`);
      return { url, token: st.token, version: st.version };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      warn(`zip-ties-client host: ${error}`);
      const missing: HostMissing | undefined = err instanceof BinaryUnavailable
        ? { key: platformKey(target.os, target.arch), remoteCache: manifest ? cachePath(cacheDir, manifest, target) : undefined, problems: err.problems }
        : undefined;
      return { error, missing };
    }
  });
}
