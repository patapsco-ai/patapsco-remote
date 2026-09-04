import { describe, it, expect } from 'vitest';
import { parseAuthority, devPodAuthority, workspaceAuthority, isAgentOwnWorkspace } from './authority';

describe('parseAuthority', () => {
  it('parses a dev pod authority (pod.namespace.host)', () => {
    expect(parseAuthority('patapsco-remote+mypod.default.host.example.com')).toEqual({
      kind: 'devpod', podName: 'mypod', namespace: 'default', serverHost: 'host.example.com',
    });
  });

  it('parses a workspace authority (ws~sid~name.host)', () => {
    expect(parseAuthority('patapsco-remote+ws~ses_123~my-ws.host.example.com')).toEqual({
      kind: 'workspace', sessionID: 'ses_123', name: 'my-ws', serverHost: 'host.example.com',
    });
  });

  it('defaults namespace to "default" when only a pod name is present', () => {
    expect(parseAuthority('patapsco-remote+mypod')).toEqual({ kind: 'devpod', podName: 'mypod', namespace: 'default' });
  });

  it('round-trips the builders', () => {
    expect(parseAuthority('patapsco-remote+' + devPodAuthority('p', 'n', 'h.io')))
      .toMatchObject({ kind: 'devpod', podName: 'p', namespace: 'n', serverHost: 'h.io' });
    expect(parseAuthority('patapsco-remote+' + workspaceAuthority('s', 'w', 'h.io')))
      .toMatchObject({ kind: 'workspace', sessionID: 's', name: 'w', serverHost: 'h.io' });
  });
});

describe('isAgentOwnWorkspace', () => {
  const agent = { sessionId: 'sid1', workspaceName: 'ws-alpha', serverHost: 'host.test' };
  const authority = 'patapsco-remote+ws~sid1~ws-alpha.host.test';

  it('is true for the workspace the agent itself runs in', () => {
    expect(isAgentOwnWorkspace(authority, agent)).toBe(true);
  });

  it('is false for another workspace on the same server', () => {
    expect(isAgentOwnWorkspace('patapsco-remote+ws~sid2~ws-beta.host.test', agent)).toBe(false);
  });

  it('is false for the same session id on a different server', () => {
    expect(isAgentOwnWorkspace('patapsco-remote+ws~sid1~ws-alpha.other.test', agent)).toBe(false);
  });

  it('leaves every other remote session alone', () => {
    for (const other of [
      'patapsco-remote+my-pod.default.host.test',
      'dev-container+7b2a91f',
      'ssh-remote+build-box',
      'wsl+Ubuntu',
      'attached-container+7b2a91f',
    ]) {
      expect(isAgentOwnWorkspace(other, agent), other).toBe(false);
    }
    expect(isAgentOwnWorkspace(undefined, agent)).toBe(false);
  });

  it('falls back to the workspace name only when the agent reports no session', () => {
    const nameOnly = { workspaceName: 'ws-alpha', serverHost: 'host.test' };
    expect(isAgentOwnWorkspace(authority, nameOnly)).toBe(true);
    expect(isAgentOwnWorkspace(authority, { serverHost: 'host.test' })).toBe(false);
  });

  it('does not match a session id against the workspace name', () => {
    expect(isAgentOwnWorkspace('patapsco-remote+ws~other~sid1.host.test', agent)).toBe(false);
  });
});
