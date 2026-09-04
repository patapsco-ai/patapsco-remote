import { describe, expect, it } from 'vitest';
import { argvFolderName, planResolver, type ResolverState } from './resolverPlan.js';

const state = (over: Partial<ResolverState> = {}): ResolverState => ({
  runningRemotely: false,
  resolverAvailable: false,
  proposedApiEnabledInArgv: false,
  ...over,
});

describe('planResolver', () => {
  it('registers when the resolver is available', () => {
    expect(planResolver(state({ resolverAvailable: true }))).toBe('register');
  });

  it('asks for a local install only when this copy is the remote one', () => {
    expect(planResolver(state({ runningRemotely: true }))).toBe('install-locally');
  });

  it('enables the proposed API when local, whatever remote the window is attached to', () => {
    expect(planResolver(state())).toBe('enable-proposed-api');
  });

  it('asks for a restart once argv.json already names the extension', () => {
    expect(planResolver(state({ proposedApiEnabledInArgv: true }))).toBe('restart-required');
  });

  it('prefers registering over anything argv.json says', () => {
    expect(planResolver(state({ resolverAvailable: true, proposedApiEnabledInArgv: true }))).toBe('register');
  });

  it('does not try to fix argv.json on the remote side, which cannot help', () => {
    expect(planResolver(state({ runningRemotely: true, proposedApiEnabledInArgv: true }))).toBe('install-locally');
  });
});

describe('argvFolderName', () => {
  it('uses the stable data folder, not the user-data directory', () => {
    expect(argvFolderName('Visual Studio Code')).toBe('.vscode');
  });

  it('follows the channel', () => {
    expect(argvFolderName('Visual Studio Code - Insiders')).toBe('.vscode-insiders');
    expect(argvFolderName('Visual Studio Code - Exploration')).toBe('.vscode-exploration');
    expect(argvFolderName('VSCodium')).toBe('.vscode-oss');
  });

  it('falls back to stable for an unrecognised build', () => {
    expect(argvFolderName('Cursor')).toBe('.vscode');
  });
});
