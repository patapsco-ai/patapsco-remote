import { describe, expect, it } from 'vitest';
import { installInstructions } from './instructions.js';

const manifest = { version: '0.1.0', tag: '0.1.0-g4290172b', channel: 'dev', registry: 'harbor.example', repository: 'patapsco.ai-bins-snapshots/zip-ties-client', files: {} };

describe('how to install a binary nobody could fetch', () => {
  it('names the build, how to pull it, and the remote\'s own cache path', () => {
    const doc = installInstructions({
      key: 'linux-x64', where: 'ssh-remote+build', manifest,
      remoteCache: '/home/me/.vscode-server/data/User/globalStorage/patapscoai.patapsco-remote-workspace/bin/0.1.0-g4290172b/linux-x64/zip-ties-client',
      problems: ['the editor: offline', 'harbor.example/…: 401'],
    });
    expect(doc).toContain('oras pull --platform linux/amd64 harbor.example/patapsco.ai-bins-snapshots/zip-ties-client:0.1.0-g4290172b');
    expect(doc).toContain('zip-ties-client-linux-amd64.tar.gz');
    expect(doc).toContain('/globalStorage/patapscoai.patapsco-remote-workspace/bin/0.1.0-g4290172b/linux-x64/zip-ties-client');
    expect(doc).toContain('`patapscoRemote.backend.directory`, laid out `linux-x64/zip-ties-client`');
    expect(doc).toContain('- the editor: offline');
  });

  it('on this computer, a Windows build is the .exe and there is no remote path', () => {
    const doc = installInstructions({ key: 'win32-x64', where: 'this computer', manifest, problems: [] });
    expect(doc).toContain('--platform windows/amd64');
    expect(doc).toContain('`win32-x64/zip-ties-client.exe`');
    expect(doc).not.toContain('On this computer: a folder set as `patapscoRemote.backend.directory`, laid out `win32-x64/zip-ties-client.exe`; the extension copies it to');
  });
});
