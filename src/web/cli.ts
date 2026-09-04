import * as crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { setLogSink } from '../log.js';
import { setAcpSessionMemory } from '../agentDriver.js';
import { fileAcpSessionMemory } from '../node/acpSessionMemory.js';
import { configRoot, createWebContext } from './config.js';
import { startWebServer } from './server.js';

interface Args {
  port: number;
  host: string;
  token?: string;
  configRoot: string;
  dataRoot?: string;
  verbose: boolean;
  open: boolean;
}

const USAGE = `patapsco-remote-web — browser client + relay for Patapsco Remote

Usage: patapsco-remote-web [options]

  --port <n>          Port to listen on (default 7420; 0 picks a free one)
  --host <addr>       Interface to bind (default 127.0.0.1). Any non-loopback
                      address requires --token.
  --token <secret>    Require this token. Auto-generated when --host is not
                      loopback and none is given.
  --config-root <dir> Where settings and credentials live
                      (default $XDG_CONFIG_HOME/patapsco-ai)
  --data-root <dir>   Where chat transcripts live
                      (default $XDG_DATA_HOME/patapsco-ai/sessions). Set this
                      when the XDG default is not writable — a devcontainer
                      whose ~/.local/share belongs to root, for instance.
  --no-open           Do not print the ready-to-click URL banner
  -v, --verbose       Log to stdout
  -h, --help          This text

Credentials:
  The config panel writes <config-root>/credentials.json, mode 0600. A
  plain-text file of credential URLs is also read on every start and merged:

      https://tok_GU4PbFb1KwmdCd1r:pat_xxx@platform.example.test

  from $PATAPSCO_CREDENTIALS_FILE, or <config-root>/credentials.
`;

function parseArgs(argv: string[]): Args | null {
  const args: Args = {
    port: 7420,
    host: '127.0.0.1',
    configRoot: configRoot(),
    verbose: false,
    open: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = (): string => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${arg} needs a value`);
      return v;
    };
    switch (arg) {
      case '--port': args.port = Number(next()); break;
      case '--host': args.host = next(); break;
      case '--token': args.token = next(); break;
      case '--config-root': args.configRoot = path.resolve(next()); break;
      case '--data-root': args.dataRoot = path.resolve(next()); break;
      case '--no-open': args.open = false; break;
      case '-v': case '--verbose': args.verbose = true; break;
      case '-h': case '--help': return null;
      default: throw new Error(`unknown option ${arg}`);
    }
  }
  if (!Number.isInteger(args.port) || args.port < 0 || args.port > 65535) {
    throw new Error(`--port must be 0-65535, got ${args.port}`);
  }
  return args;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

async function findRootDir(start: string): Promise<string> {
  let dir = start;
  for (let i = 0; i < 5; i++) {
    try {
      await fs.access(path.join(dir, 'assets', 'web', 'shell.html'));
      return dir;
    } catch {
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  throw new Error(`could not locate assets/web above ${start} — run from a built checkout`);
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  let args: Args | null;
  try {
    args = parseArgs(argv);
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n\n${USAGE}`);
    return 2;
  }
  if (!args) { process.stdout.write(USAGE); return 0; }

  if (args.verbose) setLogSink({ appendLine: (line) => process.stdout.write(`${line}\n`) });

  if (!LOOPBACK.has(args.host) && !args.token) {
    args.token = crypto.randomBytes(16).toString('hex');
    process.stdout.write(`--host ${args.host} is not loopback; generated a token.\n`);
  }

  const ctx = await createWebContext(args.configRoot, args.dataRoot);
  const rootDir = await findRootDir(__dirname);

  setAcpSessionMemory(fileAcpSessionMemory(args.dataRoot || args.configRoot));

  const server = await startWebServer({
    ctx,
    rootDir,
    port: args.port,
    host: args.host,
    token: args.token,
  });

  if (args.open) {
    process.stdout.write([
      '',
      `  Patapsco Remote (browser)  ${server.url}`,
      `  credentials               ${ctx.credentialsPath}`,
      ...(args.dataRoot ? [`  transcripts               ${args.dataRoot}`] : []),
      '',
      '  Ctrl-C to stop.',
      '',
    ].join('\n'));
  }

  const stop = async (): Promise<void> => {
    process.stdout.write('\nshutting down…\n');
    await server.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void stop());
  process.on('SIGTERM', () => void stop());
  return 0;
}

if (process.argv[1] && /web[/\\]cli(\.[cm]?js)?$/.test(process.argv[1])) {
  main().then((code) => { if (code !== 0) process.exit(code); }).catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.stack || err.message : String(err)}\n`);
    process.exit(1);
  });
}
