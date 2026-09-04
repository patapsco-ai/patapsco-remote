import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { info, warn, error as logError } from './log.js';
import { argvFolderName, planResolver, type ResolverPlan } from './resolverPlan.js';

const EXTENSION_ID = 'PatapscoAI.remote';
const INSTALL_COMMAND =
  'curl -sSL https://gitlab.tools.basedweights.com/patapsco-ai-labs/clients/patapsco-remote/-/raw/main/scripts/install.sh | bash';

export function isResolverAvailable(): boolean {
  return typeof vscode.workspace.registerRemoteAuthorityResolver === 'function';
}

/**
 * `env.remoteName` is defined in every extension host once any remote exists, so
 * it cannot answer this. `extensionKind` is what the API docs point at.
 */
export function isRunningRemotely(): boolean {
  return vscode.extensions.getExtension(EXTENSION_ID)?.extensionKind === vscode.ExtensionKind.Workspace;
}

// ── argv.json helpers ──

function argvPath(): string {
  return path.join(os.homedir(), argvFolderName(vscode.env.appName), 'argv.json');
}

/** `null` is an unparseable file, `{}` a missing one; overwriting the first
 *  would drop runtime arguments the user set by hand. */
function readArgv(filePath: string): Record<string, unknown> | null {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf-8');
  } catch {
    return {};
  }
  try {
    return JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ''));
  } catch {
    return null;
  }
}

function isProposedApiEnabledInArgv(): boolean {
  const list = readArgv(argvPath())?.['enable-proposed-api'];
  return Array.isArray(list) && list.includes(EXTENSION_ID);
}

function enableProposedApiInArgv(): string {
  const filePath = argvPath();
  const argv = readArgv(filePath);
  if (argv === null) {
    throw new Error(`${filePath} is not valid JSON — add "${EXTENSION_ID}" to "enable-proposed-api" by hand.`);
  }

  const list = Array.isArray(argv['enable-proposed-api'])
    ? argv['enable-proposed-api'] as string[]
    : [];

  if (!list.includes(EXTENSION_ID)) {
    list.push(EXTENSION_ID);
  }
  argv['enable-proposed-api'] = list;

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(argv, null, 2) + '\n', 'utf-8');
  info(`Proposed API enabled in ${filePath}`);
  return filePath;
}

// ── Public ──

export function resolverPlan(opts: { resolverUsable?: boolean } = {}): ResolverPlan {
  const plan = planResolver({
    runningRemotely: isRunningRemotely(),
    resolverAvailable: opts.resolverUsable ?? isResolverAvailable(),
    proposedApiEnabledInArgv: isProposedApiEnabledInArgv(),
  });
  info(`Resolver plan: ${plan} (remoteName=${vscode.env.remoteName ?? 'none'})`);
  return plan;
}

export async function applyResolverPlan(plan: ResolverPlan): Promise<void> {
  switch (plan) {
    case 'install-locally': return handleRemoteCase();
    case 'restart-required': return askForRestart(argvPath());
    case 'enable-proposed-api': return handleLocalCase();
    case 'register': return;
  }
}

async function handleLocalCase(): Promise<void> {
  const action = await vscode.window.showInformationMessage(
    'Patapsco Remote needs to modify VS Code startup options to enable remote pod connections. ' +
    'This is a one-time change, and VS Code has to be fully restarted afterward.',
    { modal: true },
    'Enable',
    'Not Now',
  );

  if (action !== 'Enable') return;

  try {
    await askForRestart(enableProposedApiInArgv());
  } catch (err) {
    logError('Failed to enable proposed API', err);
    vscode.window.showErrorMessage(
      `Failed to enable Patapsco Remote support: ${err instanceof Error ? err.message : err}`
    );
  }
}

/**
 * argv.json is read when the main process launches, so reloading the window
 * leaves the setting written and inactive with nothing on screen saying why.
 */
async function askForRestart(filePath: string): Promise<void> {
  warn(`Proposed API is enabled in ${filePath} but needs a full restart to take effect.`);
  const action = await vscode.window.showWarningMessage(
    'Patapsco Remote is enabled, but VS Code must be fully restarted before it takes effect. '
    + 'Quit VS Code entirely and reopen it — reloading the window is not enough.',
    'Show Setting',
    'Dismiss',
  );
  if (action === 'Show Setting') {
    await vscode.commands.executeCommand('workbench.action.configureRuntimeArguments');
  }
}

async function handleRemoteCase(): Promise<void> {
  info(`Running in remote workspace (${vscode.env.remoteName}) — resolver not available here`);

  const action = await vscode.window.showWarningMessage(
    'Patapsco Remote needs to be installed on your local VS Code to enable remote pod connections. ' +
    'It is currently only installed in this remote workspace.\n\n' +
    'Install it locally and the extension will handle the rest on first activation.',
    'Copy Install Command',
    'Dismiss',
  );

  if (action === 'Copy Install Command') {
    await vscode.env.clipboard.writeText(INSTALL_COMMAND);
    vscode.window.showInformationMessage(
      'Copied! Run this in a terminal on your host machine, then restart VS Code. ' +
      'The extension will automatically prompt to enable remote connections.'
    );
  }
}

function extensionKindName(kind: vscode.ExtensionKind | undefined): string {
  if (kind === vscode.ExtensionKind.UI) return 'UI (runs locally)';
  if (kind === vscode.ExtensionKind.Workspace) return 'Workspace (runs in the remote)';
  return 'unknown — this copy is not installed';
}

export function diagnosticsReport(): string {
  const self = vscode.extensions.getExtension(EXTENSION_ID);
  const filePath = argvPath();
  const argv = readArgv(filePath);
  return [
    `extension       ${EXTENSION_ID}@${self?.packageJSON?.version ?? 'not installed'}`,
    `application     ${vscode.env.appName} ${vscode.version} (${process.platform} ${process.arch})`,
    `extensionKind   ${extensionKindName(self?.extensionKind)}`,
    `remoteName      ${vscode.env.remoteName ?? 'none'}`,
    `workspaceTrust  ${vscode.workspace.isTrusted ? 'trusted' : 'RESTRICTED MODE'}`,
    `resolverApi     ${isResolverAvailable() ? 'available' : 'MISSING — proposed API is not active'}`,
    `argvJson        ${filePath}`,
    `  readable      ${argv === null ? 'NO — file exists but is not valid JSON' : fs.existsSync(filePath) ? 'yes' : 'no such file'}`,
    `  namesUs       ${isProposedApiEnabledInArgv() ? 'yes' : 'no'}`,
    `plan            ${planResolver({
      runningRemotely: isRunningRemotely(),
      resolverAvailable: isResolverAvailable(),
      proposedApiEnabledInArgv: isProposedApiEnabledInArgv(),
    })}`,
  ].join('\n');
}

export async function showDiagnostics(): Promise<void> {
  const report = diagnosticsReport();
  for (const line of report.split('\n')) info(line);

  const action = await vscode.window.showInformationMessage(
    'Patapsco Remote diagnostics written to the output channel.',
    'Copy to Clipboard',
    'Dismiss',
  );
  if (action === 'Copy to Clipboard') {
    await vscode.env.clipboard.writeText(report);
  }
}
