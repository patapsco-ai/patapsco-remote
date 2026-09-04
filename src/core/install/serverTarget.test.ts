import { describe, it, expect } from 'vitest';
import {
  normalizeArch,
  resolveServerTarget,
  describeServerTarget,
  archOfElfHeader,
  type RemotePlatform,
} from './serverTarget';

describe('normalizeArch', () => {
  it('maps uname, Node process.arch, and download tokens alike', () => {
    expect(normalizeArch('x86_64')).toBe('x64');
    expect(normalizeArch('amd64')).toBe('x64');
    expect(normalizeArch('x64')).toBe('x64');
    expect(normalizeArch('aarch64')).toBe('arm64');
    expect(normalizeArch('arm64')).toBe('arm64');
    expect(normalizeArch('armv7l')).toBe('armhf');
  });

  it('is case- and whitespace-insensitive (uname output is echoed raw)', () => {
    expect(normalizeArch('  AArch64 \n')).toBe('arm64');
  });

  it('returns undefined rather than guessing on anything unrecognized', () => {
    expect(normalizeArch('riscv64')).toBeUndefined();
    expect(normalizeArch('')).toBeUndefined();
    expect(normalizeArch(undefined)).toBeUndefined();
  });
});

describe('resolveServerTarget', () => {
  const arm: RemotePlatform = { os: 'linux', arch: 'aarch64', target: 'arm64', libc: 'glibc' };

  it('takes the remote-reported arch over the local machine', () => {
    // The regression this whole path exists for: arm Mac, arm remote, and the
    // client was still shipping x64 because nothing asked the remote.
    expect(resolveServerTarget({ probed: arm, localArch: 'x64' })).toEqual({
      target: 'arm64',
      source: 'probe',
      musl: false,
    });
  });

  it('lets an explicit setting override the probe', () => {
    expect(resolveServerTarget({ configured: 'x64', probed: arm }).target).toBe('x64');
    expect(resolveServerTarget({ configured: 'x64', probed: arm }).source).toBe('setting');
  });

  it('treats "auto" and unset as no setting at all', () => {
    expect(resolveServerTarget({ configured: 'auto', probed: arm }).source).toBe('probe');
    expect(resolveServerTarget({ configured: undefined, probed: arm }).source).toBe('probe');
  });

  it('falls back to the raw uname when the server did not normalize it', () => {
    const r = resolveServerTarget({ probed: { arch: 'aarch64' } });
    expect(r).toEqual({ target: 'arm64', source: 'probe', musl: false });
  });

  it('uses the local arch only when the remote could not be asked', () => {
    expect(resolveServerTarget({ probed: null, localArch: 'arm64' })).toEqual({
      target: 'arm64',
      source: 'local',
      musl: false,
    });
  });

  it('lands on x64 when there is no signal at all', () => {
    expect(resolveServerTarget({})).toEqual({ target: 'x64', source: 'fallback', musl: false });
  });

  it('ignores an unrecognized remote arch instead of shipping a bad bundle', () => {
    const r = resolveServerTarget({ probed: { arch: 'riscv64' }, localArch: 'arm64' });
    expect(r).toEqual({ target: 'arm64', source: 'local', musl: false });
  });

  it('carries the musl flag through whichever source wins', () => {
    const alpine: RemotePlatform = { arch: 'aarch64', target: 'arm64', libc: 'musl' };
    expect(resolveServerTarget({ probed: alpine }).musl).toBe(true);
    expect(resolveServerTarget({ configured: 'x64', probed: alpine }).musl).toBe(true);
  });
});

describe('archOfElfHeader', () => {
  const elf = (machine: number, opts: { bigEndian?: boolean; magic?: number[] } = {}) => {
    const h = new Uint8Array(20);
    h.set(opts.magic ?? [0x7f, 0x45, 0x4c, 0x46], 0);
    h[5] = opts.bigEndian ? 2 : 1;
    if (opts.bigEndian) {
      h[18] = (machine >> 8) & 0xff;
      h[19] = machine & 0xff;
    } else {
      h[18] = machine & 0xff;
      h[19] = (machine >> 8) & 0xff;
    }
    return h;
  };

  it('reads e_machine for the arches we ship server builds for', () => {
    expect(archOfElfHeader(elf(0x3e))).toBe('x64');
    expect(archOfElfHeader(elf(0xb7))).toBe('arm64');
    expect(archOfElfHeader(elf(0x28))).toBe('armhf');
  });

  it('honours EI_DATA rather than assuming little-endian', () => {
    expect(archOfElfHeader(elf(0xb7, { bigEndian: true }))).toBe('arm64');
  });

  it('says "cannot tell" for non-ELF, truncated, or unshipped machines', () => {
    expect(archOfElfHeader(elf(0x3e, { magic: [0x4d, 0x5a, 0, 0] }))).toBeUndefined(); // PE
    expect(archOfElfHeader(new Uint8Array(8))).toBeUndefined();
    expect(archOfElfHeader(elf(0xf3))).toBeUndefined(); // EM_RISCV
  });
});

describe('describeServerTarget', () => {
  it('names the evidence, not just the answer', () => {
    const probed = { arch: 'aarch64', target: 'arm64' };
    expect(describeServerTarget(resolveServerTarget({ probed }), probed))
      .toBe('linux-arm64 (remote uname aarch64)');
    expect(describeServerTarget(resolveServerTarget({ probed: null, localArch: 'arm64' })))
      .toBe('linux-arm64 (local machine arch (remote did not report))');
  });
});
