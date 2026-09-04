/**
 * Editor-server install-target selection (pure).
 *
 * The remote no longer owns the install path — it just answers "is this dir
 * writable?" and extracts where told. The client picks the base (home first,
 * /tmp last), so the same surface hosts VS Code / Cursor / Windsurf.
 * Layout is `<base>/<commit>/bin/<server-binary>`.
 */

/** One candidate dir's verdict; `path` is echoed verbatim (may contain `$HOME`). */
export interface WritabilityResult {
  path: string;
  writable: boolean;
  reason?: string;
  /** Absolute path with `$HOME`/`~` expanded by the remote (when the server provides it). */
  resolved?: string;
  /** Whether the path exists as a directory (when the server provides it). */
  exists?: boolean;
}

/** Probes writability on the remote. Injected to keep selection pure/testable. */
export type WritabilityProbe = (paths: string[]) => Promise<WritabilityResult[]>;

export interface SelectedTarget {
  base: string;
  probed: WritabilityResult[];
}

/** No candidate base is writable — the image can't host an editor server. */
export class NoWritableTargetError extends Error {
  constructor(public readonly probed: WritabilityResult[]) {
    super(
      'The remote image has no writable location for the editor server' +
        formatProbeTrail(probed) +
        '. Choose a different image — one with a writable HOME or /tmp.',
    );
    this.name = 'NoWritableTargetError';
  }
}

function formatProbeTrail(probed: WritabilityResult[]): string {
  if (!probed.length) return '';
  const parts = probed.map((r) => `${r.path}${r.reason ? ` (${r.reason})` : ''}`);
  return ` (tried: ${parts.join(', ')})`;
}

/** Remote dir name per editor convention, so two editors on one pod don't collide. */
export function remoteServerDirName(appName: string | undefined): string {
  const n = (appName ?? '').toLowerCase();
  if (n.includes('cursor')) return '.cursor-server';
  if (n.includes('windsurf')) return '.windsurf-server';
  return '.vscode-server';
}

export interface CandidateBasesOptions {
  /** Remote `$HOME`; defaults to the literal `$HOME` token (remote shell expands it). */
  home?: string;
  serverDirName: string;
  workspaceDir?: string;
}

/** Ordered install bases, preferred first, always ending at a `/tmp` fallback. */
export function candidateInstallBases(opts: CandidateBasesOptions): string[] {
  const home = opts.home ?? '$HOME';
  const bases = [
    joinPosix(home, opts.serverDirName),
    ...(opts.workspaceDir ? [joinPosix(opts.workspaceDir, opts.serverDirName)] : []),
    joinPosix('/tmp', opts.serverDirName),
  ];
  return [...new Set(bases)]; // de-dup, preserve order
}

/** Pick the first writable base in preference order (not probe order); throws if none. */
export async function selectInstallBase(
  candidates: string[],
  probe: WritabilityProbe,
): Promise<SelectedTarget> {
  const probed = await probe(candidates);
  for (const candidate of candidates) {
    if (probed.some((r) => r.path === candidate && r.writable)) {
      return { base: candidate, probed };
    }
  }
  throw new NoWritableTargetError(probed);
}

/** Minimal POSIX path join — remote paths are always POSIX, regardless of client OS. */
function joinPosix(...parts: string[]): string {
  return parts
    .map((p, i) => (i === 0 ? p.replace(/\/+$/, '') : p.replace(/^\/+|\/+$/g, '')))
    .filter(Boolean)
    .join('/');
}
