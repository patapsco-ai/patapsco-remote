/**
 * Editor-server build targeting (pure).
 *
 * A wrong answer here is not a soft failure: the bundle uploads and extracts
 * cleanly, then dies at `Exec format error` the moment code-server execs its
 * bundled node. The remote reports its own `uname` through the writability
 * probe, so prefer that over anything the client can infer about itself.
 */

/** What the remote said about itself. All optional — a server predating the probe's platform block sends none. */
export interface RemotePlatform {
  os?: string;
  /** Raw `uname -m` (e.g. "aarch64"). */
  arch?: string;
  /** Server-normalized download token; absent when the server didn't recognize the arch. */
  target?: string;
  /** "glibc" or "musl". */
  libc?: string;
}

/** VS Code server download tokens, as they appear in `server-linux-<target>`. */
export type ServerTarget = 'x64' | 'arm64' | 'armhf';

export type ServerTargetSource = 'setting' | 'probe' | 'local' | 'fallback';

export interface ServerTargetResolution {
  target: ServerTarget;
  source: ServerTargetSource;
  /** Remote runs musl — the `linux-<target>` build links glibc and won't run there. */
  musl: boolean;
}

const FALLBACK_TARGET: ServerTarget = 'x64';

/** Maps `uname -m`, a Node `process.arch`, or an already-normalized token onto a download token. */
export function normalizeArch(arch: string | undefined): ServerTarget | undefined {
  switch ((arch ?? '').trim().toLowerCase()) {
    case 'x86_64':
    case 'amd64':
    case 'x64':
      return 'x64';
    case 'aarch64':
    case 'arm64':
      return 'arm64';
    case 'armv7l':
    case 'armv8l':
    case 'armhf':
    case 'arm':
      return 'armhf';
  }
  return undefined;
}

export interface ResolveServerTargetOptions {
  /** `patapscoRemote.serverBundleLinuxArch`; "auto" (or unset) defers to the probe. */
  configured?: string;
  /** Platform block from the writability probe, when the server reported one. */
  probed?: RemotePlatform | null;
  /** Local `process.arch`, used only when the remote couldn't be asked. */
  localArch?: string;
}

/**
 * Precedence: explicit setting, then what the remote reported, then the local
 * machine, then x64. The setting outranks the probe deliberately — it's the
 * escape hatch for a remote whose `uname` we map wrong.
 */
export function resolveServerTarget(opts: ResolveServerTargetOptions = {}): ServerTargetResolution {
  const musl = (opts.probed?.libc ?? '').trim().toLowerCase() === 'musl';

  const configured = normalizeArch(opts.configured);
  if (configured) return { target: configured, source: 'setting', musl };

  // `target` is the server's own normalization; `arch` is the raw uname it fell
  // back from. Try both so a server that recognizes fewer arches than we do
  // still gets us there.
  const probed = normalizeArch(opts.probed?.target) ?? normalizeArch(opts.probed?.arch);
  if (probed) return { target: probed, source: 'probe', musl };

  const local = normalizeArch(opts.localArch);
  if (local) return { target: local, source: 'local', musl };

  return { target: FALLBACK_TARGET, source: 'fallback', musl };
}

/**
 * Read an ELF header's `e_machine` and map it onto a download token.
 * `undefined` for a non-ELF, a truncated header, or a machine we don't ship a
 * server build for — callers treat that as "can't tell", never as a mismatch.
 */
export function archOfElfHeader(header: Uint8Array): ServerTarget | undefined {
  if (header.length < 20) return undefined;
  if (header[0] !== 0x7f || header[1] !== 0x45 || header[2] !== 0x4c || header[3] !== 0x46) return undefined;
  // e_ident[EI_DATA] at byte 5: 1 = little-endian, 2 = big-endian.
  const littleEndian = header[5] !== 2;
  const machine = littleEndian
    ? header[18] | (header[19] << 8)
    : (header[18] << 8) | header[19];
  switch (machine) {
    case 0x3e: return 'x64';   // EM_X86_64
    case 0xb7: return 'arm64'; // EM_AARCH64
    case 0x28: return 'armhf'; // EM_ARM
  }
  return undefined;
}

/** One-line trail for the logs: what we picked and what convinced us. */
export function describeServerTarget(r: ServerTargetResolution, probed?: RemotePlatform | null): string {
  const why = {
    setting: 'patapscoRemote.serverBundleLinuxArch',
    probe: `remote uname ${probed?.arch || 'unknown'}`,
    local: 'local machine arch (remote did not report)',
    fallback: 'no signal available',
  }[r.source];
  return `linux-${r.target} (${why})`;
}
