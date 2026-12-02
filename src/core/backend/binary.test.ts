import { describe, expect, it } from 'vitest';
import { hostTarget, parseManifest, sha256, verifyBinary, windowKey } from './binary.js';

describe('host binaries', () => {
  it('names targets the way VS Code and the manifest do', () => {
    expect(hostTarget('darwin', 'arm64')).toEqual({ os: 'darwin', arch: 'arm64' });
    expect(hostTarget('linux', 'x86_64')).toEqual({ os: 'linux', arch: 'x64' });
    expect(hostTarget('linux', 'aarch64')).toEqual({ os: 'linux', arch: 'arm64' });
    expect(hostTarget('freebsd', 'x64')).toBeUndefined();
    expect(hostTarget('win32', 'ia32')).toBeUndefined();
  });

  it('checks bytes against the manifest', () => {
    const bytes = new TextEncoder().encode('a binary');
    const m = parseManifest({ version: '0.1.0', tag: '0.1.0-abc', registry: 'r', repository: 'p/z', files: { 'linux-x64': sha256(bytes).toUpperCase(), bogus: 'nope' } })!;
    expect(m.files).toEqual({ 'linux-x64': sha256(bytes) });
    expect(m.tag).toBe('0.1.0-abc');
    expect(verifyBinary(m, 'linux-x64', bytes)).toBeUndefined();
    expect(verifyBinary(m, 'linux-x64', new TextEncoder().encode('tampered'))).toMatch(/sha256 is/);
    expect(verifyBinary(m, 'darwin-arm64', bytes)).toMatch(/lists no darwin-arm64/);
    expect(parseManifest({ files: {} })).toBeUndefined();
  });

  it('keys a window by its folders, so a reload is the same window', () => {
    const a = windowKey(['file:///w/a', 'file:///w/b'], undefined, 's1');
    expect(windowKey(['file:///w/a', 'file:///w/b'], undefined, 's2')).toBe(a);
    expect(windowKey(['file:///w/a'], undefined, 's1')).not.toBe(a);
    expect(windowKey(['file:///w/a'], 'file:///w/x.code-workspace', 's1')).toBe(windowKey([], 'file:///w/x.code-workspace', 's9'));
    expect(windowKey([], undefined, 's1')).toBe('session:s1');
  });
});
