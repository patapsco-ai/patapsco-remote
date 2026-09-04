import { describe, it, expect, vi } from 'vitest';
import {
  candidateInstallBases,
  remoteServerDirName,
  selectInstallBase,
  NoWritableTargetError,
  type WritabilityResult,
} from './installTarget';

describe('remoteServerDirName', () => {
  it('maps editors to their own server dir convention', () => {
    expect(remoteServerDirName('Visual Studio Code')).toBe('.vscode-server');
    expect(remoteServerDirName('Cursor')).toBe('.cursor-server');
    expect(remoteServerDirName('Windsurf')).toBe('.windsurf-server');
  });

  it('defaults to .vscode-server for unknown/missing editors', () => {
    expect(remoteServerDirName(undefined)).toBe('.vscode-server');
    expect(remoteServerDirName('SomeOtherFork')).toBe('.vscode-server');
  });
});

describe('candidateInstallBases', () => {
  it('prefers $HOME then falls back to /tmp', () => {
    expect(candidateInstallBases({ serverDirName: '.vscode-server' })).toEqual([
      '$HOME/.vscode-server',
      '/tmp/.vscode-server',
    ]);
  });

  it('inserts an optional workspace dir between home and /tmp', () => {
    expect(
      candidateInstallBases({ serverDirName: '.vscode-server', workspaceDir: '/workspace' }),
    ).toEqual(['$HOME/.vscode-server', '/workspace/.vscode-server', '/tmp/.vscode-server']);
  });

  it('honors an explicit home and de-dups a collapsed list', () => {
    expect(
      candidateInstallBases({ home: '/tmp', serverDirName: '.cursor-server' }),
    ).toEqual(['/tmp/.cursor-server']);
  });
});

describe('selectInstallBase', () => {
  const trail = (...rs: WritabilityResult[]) => async () => rs;

  it('picks the first writable base in preference order', async () => {
    const probe = trail(
      { path: '$HOME/.vscode-server', writable: true },
      { path: '/tmp/.vscode-server', writable: true },
    );
    const sel = await selectInstallBase(['$HOME/.vscode-server', '/tmp/.vscode-server'], probe);
    expect(sel.base).toBe('$HOME/.vscode-server');
  });

  it('backs off to /tmp when home is not writable', async () => {
    const probe = trail(
      { path: '$HOME/.vscode-server', writable: false, reason: 'permission denied' },
      { path: '/tmp/.vscode-server', writable: true },
    );
    const sel = await selectInstallBase(['$HOME/.vscode-server', '/tmp/.vscode-server'], probe);
    expect(sel.base).toBe('/tmp/.vscode-server');
  });

  it('honors client preference order even if the probe returns it out of order', async () => {
    const probe = trail(
      { path: '/tmp/.vscode-server', writable: true },
      { path: '$HOME/.vscode-server', writable: true },
    );
    const sel = await selectInstallBase(['$HOME/.vscode-server', '/tmp/.vscode-server'], probe);
    expect(sel.base).toBe('$HOME/.vscode-server');
  });

  it('throws NoWritableTargetError with the probe trail when nothing is writable', async () => {
    const probe = trail(
      { path: '$HOME/.vscode-server', writable: false, reason: 'read-only fs' },
      { path: '/tmp/.vscode-server', writable: false, reason: 'permission denied' },
    );
    const err = await selectInstallBase(['$HOME/.vscode-server', '/tmp/.vscode-server'], probe)
      .then(() => null)
      .catch((e) => e);
    expect(err).toBeInstanceOf(NoWritableTargetError);
    expect(err.message).toContain('read-only fs');
    expect(err.message).toContain('permission denied');
    expect(err.message).toContain('Choose a different image');
    expect(err.probed).toHaveLength(2);
  });

  it('passes all candidates to the probe in one call', async () => {
    const probe = vi.fn(async (paths: string[]) =>
      paths.map((p) => ({ path: p, writable: p.startsWith('/tmp') })),
    );
    await selectInstallBase(['$HOME/.vscode-server', '/tmp/.vscode-server'], probe);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith(['$HOME/.vscode-server', '/tmp/.vscode-server']);
  });
});
