// Drives both relay surfaces in a real browser; see AGENTS.md for why.
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const ROOT = new URL('../../', import.meta.url).pathname;

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function waitForHealth(url, ms = 20_000) {
  const started = Date.now();
  for (;;) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (r.ok) return;
    } catch { /* not up yet */ }
    if (Date.now() - started > ms) throw new Error(`relay did not answer ${url} within ${ms}ms`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

const failures = [];
const check = (ok, what) => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${what}`);
  if (!ok) failures.push(what);
};

const port = await freePort();
const dataRoot = await mkdtemp(join(tmpdir(), 'patapsco-ui-'));
const relay = spawn(
  process.execPath,
  [join(ROOT, 'out/web/cli.js'), '--port', String(port), '--host', '127.0.0.1', '--data-root', dataRoot, '--no-open'],
  { stdio: ['ignore', 'pipe', 'pipe'] },
);
let relayLog = '';
relay.stdout.on('data', (d) => { relayLog += d; });
relay.stderr.on('data', (d) => { relayLog += d; });

let browser;
try {
  await waitForHealth(`http://127.0.0.1:${port}/healthz`);
  browser = await chromium.launch();

  for (const [surface, path] of [['chat', '/ui/chat'], ['settings', '/ui/settings']]) {
    console.log(`\n${surface} (${path})`);
    const page = await browser.newPage();
    const pageErrors = [];
    const cspViolations = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      if (/Content Security Policy/i.test(m.text())) cspViolations.push(m.text());
      else pageErrors.push(m.text());
    });

    await page.goto(`http://127.0.0.1:${port}${path}`, { waitUntil: 'networkidle' });

    check(pageErrors.length === 0, `no page errors${pageErrors.length ? `: ${pageErrors[0]}` : ''}`);
    check(cspViolations.length === 0, `nothing refused by CSP${cspViolations.length ? ` (${cspViolations.length}x): ${cspViolations[0].slice(0, 90)}` : ''}`);

    check(await page.evaluate(() => typeof globalThis.acquireVsCodeApi) === 'function', 'acquireVsCodeApi is defined');
    check(await page.evaluate(() => document.body.innerHTML.length) > 1000, 'surface rendered content');
    await page.close();
  }

  console.log('\nslash commands (/ui/chat)');
  const chat = await browser.newPage();
  await chat.goto(`http://127.0.0.1:${port}/ui/chat`, { waitUntil: 'networkidle' });
  await chat.evaluate(() => {
    window.postMessage({
      type: 'state',
      state: {
        selected: 'hermes', selectedKey: 'h', sub: 'default', status: { kind: 'ready' }, protocol: 'acp',
        agents: [], sessions: [], sessionId: 's', messages: [], terminals: [], workspaceCwds: [], bypass: {},
        commands: [
          { name: 'plan', description: 'Draft a plan', input: { hint: 'goal' } },
          { name: 'web', description: 'Search the web' },
        ],
      },
    }, '*');
  });
  await chat.locator('#input').fill('/');
  await chat.locator('#input').dispatchEvent('input');
  await chat.waitForSelector('.agent-chat-cmd', { timeout: 2000 }).catch(() => {});
  check(await chat.locator('.agent-chat-cmd').count() === 2, 'the slash menu lists the advertised commands');
  await chat.locator('#input').fill('/p');
  await chat.locator('#input').dispatchEvent('input');
  check(await chat.locator('.agent-chat-cmd').count() === 1, 'typing filters the slash menu');
  await chat.locator('#input').press('Enter');
  check(await chat.locator('#input').inputValue() === '/plan ', 'Enter completes the command instead of sending');
  check(await chat.locator('.agent-chat-cmds').isHidden(), 'the menu closes once a command is chosen');
  await chat.close();

  console.log('\nshell (/)');
  const shell = await browser.newPage();
  await shell.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle' });
  const frames = shell.frames().map((f) => f.url());
  check(frames.some((u) => u.endsWith('/ui/chat')), 'shell embeds the chat surface');
  check(frames.some((u) => u.endsWith('/ui/settings')), 'shell embeds the settings surface');
  await shell.close();
} finally {
  await browser?.close();
  relay.kill('SIGKILL');
  await rm(dataRoot, { recursive: true, force: true });
}

if (failures.length) {
  console.error(`\n${failures.length} UI check(s) failed:`);
  for (const f of failures) console.error(`  - ${f}`);
  if (relayLog.trim()) console.error(`\nrelay output:\n${relayLog.trim()}`);
  process.exit(1);
}
console.log('\nall UI checks passed');
