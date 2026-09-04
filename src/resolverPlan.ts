export type ResolverPlan =
  | 'register'
  | 'install-locally'
  | 'enable-proposed-api'
  | 'restart-required';

export interface ResolverState {
  runningRemotely: boolean;
  resolverAvailable: boolean;
  proposedApiEnabledInArgv: boolean;
}

export function planResolver(state: ResolverState): ResolverPlan {
  if (state.runningRemotely) return 'install-locally';
  if (state.resolverAvailable) return 'register';
  return state.proposedApiEnabledInArgv ? 'restart-required' : 'enable-proposed-api';
}

/** VS Code reads argv.json from `~/<dataFolderName>`, never from the user-data
 *  directory, and the folder differs per channel. */
export function argvFolderName(appName: string): string {
  if (/insiders/i.test(appName)) return '.vscode-insiders';
  if (/exploration/i.test(appName)) return '.vscode-exploration';
  if (/codium|oss/i.test(appName)) return '.vscode-oss';
  return '.vscode';
}
