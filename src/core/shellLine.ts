/** One argument as a POSIX shell reads it back unchanged. */
export function shellQuote(arg: string): string {
  if (arg !== '' && /^[A-Za-z0-9_./:=@%+,-]+$/.test(arg)) return arg;
  return "'" + arg.replace(/'/g, "'\\''") + "'";
}

/**
 * The command line a shell runs for `command args…` with `env` set. VS Code's
 * `executeCommand(executable, args)` left `sh -c "a; b"` unquoted, so the
 * shell saw `sh -c a` and ran `b` itself.
 */
export function shellLine(command: string, args: string[], env?: Record<string, string>): string {
  const pairs = Object.entries(env ?? {}).map(([name, value]) => shellQuote(name + '=' + value));
  return [...(pairs.length ? ['env', ...pairs] : []), shellQuote(command), ...args.map(shellQuote)].join(' ');
}

export const AGENT_ENV: Record<string, string> = { PAGER: 'cat', GIT_PAGER: 'cat', SYSTEMD_PAGER: 'cat', MANPAGER: 'cat' };

// $1 = cwd, $2 = file stem. `.exit` appears when the command ends (renamed whole, so never read half-written);
// `.idle` once the pipe drains, which a detached child holding stdout can delay indefinitely.
const TRACKER = 'd=$1 b=$2; shift 2; { cd -- "$d" && "$@"; echo $? > "$b.code"; mv -f "$b.code" "$b.exit"; } 2>&1 | tee "$b.log"; : > "$b.idle"';

/** docs/terminals.md */
export function trackedLine(spec: { command: string; args: string[]; cwd: string; env?: Record<string, string> }, stem: string): string {
  const env = { ...AGENT_ENV, ...(spec.env ?? {}) };
  return ['sh', '-c', TRACKER, 'zt-run', spec.cwd, stem].map(shellQuote).join(' ') + ' ' + shellLine(spec.command, spec.args, env);
}
