// The relay against a REAL zip-ties gateway (test/zipties/gateway.py, echo agent) in a real browser: picking an agent
// starts nothing, a run of tool calls folds as in the zip-ties app, and the chat is then offered to come back to.
// Needs ZT_PYTHON (a zip-ties checkout's interpreter): `just ui-zt`.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const ROOT = new URL('../../', import.meta.url).pathname;
const PYTHON = process.env.ZT_PYTHON;
if (!PYTHON) {
  console.log('ZT_PYTHON is not set: skipping the zip-ties UI run');
  process.exit(0);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

const failures = [];
const check = (ok, what) => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${what}`);
  if (!ok) failures.push(what);
};

const data = mkdtempSync(join(tmpdir(), 'zt-ui-'));
const gwPort = await freePort();
const gw = spawn(PYTHON, [join(ROOT, 'test/zipties/gateway.py'), '--port', String(gwPort), '--data', join(data, 'gw')], { stdio: ['ignore', 'pipe', 'inherit'] });
const ready = await new Promise((resolve, reject) => {
  let out = '';
  gw.stdout.on('data', (b) => { out += b; const m = /READY (\{.*\})/.exec(out); if (m) resolve(JSON.parse(m[1])); });
  gw.on('exit', (code) => reject(new Error(`gateway exited ${code}`)));
});
const sessions = async () => (await (await fetch(`${ready.url}/api/v1/sessions-with-meta`, { headers: { Authorization: 'Bearer admin-key' } })).json())
  .filter((s) => s.target?.deployment_id === ready.deployment);

writeFileSync(join(data, 'credentials'), `${ready.url.replace('http://', 'http://admin:admin-key@')}\n`);
const port = await freePort();
const relay = spawn(process.execPath, [join(ROOT, 'out/web/cli.js'), '--port', String(port), '--config-root', join(data, 'relay'), '--no-open', ...(process.env.ZT_UI_VERBOSE ? ['-v'] : [])], {
  env: { ...process.env, PATAPSCO_CREDENTIALS_FILE: join(data, 'credentials') },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let relayLog = '';
relay.stdout.on('data', (d) => { relayLog += d; });
relay.stderr.on('data', (d) => { relayLog += d; });

let browser;
try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/healthz`)).ok) break; } catch { /* not up yet */ }
    if (i > 200) throw new Error('relay did not start');
    await new Promise((r) => setTimeout(r, 100));
  }
  browser = await chromium.launch();
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  if (process.env.ZT_UI_VERBOSE) {
    page.on('console', (m) => console.log('CONSOLE', m.type(), m.text()));
    page.on('pageerror', (e) => console.log('PAGEERROR', e.message, e.stack));
    page.on('websocket', (ws) => { console.log('WS', ws.url()); ws.on('framereceived', (f) => console.log('WS<', String(f.payload).slice(0, 200))); ws.on('framesent', (f) => console.log('WS>', String(f.payload).slice(0, 200))); });
  }
  await page.goto(`http://127.0.0.1:${port}/ui/chat`);

  console.log('\nzip-ties through the relay (/ui/chat)');
  const before = (await sessions()).length;
  await page.locator('.agent-chat-header .label', { hasText: 'echo' }).waitFor({ timeout: 15_000 }).catch(async (e) => {
    await page.screenshot({ path: process.env.ZT_UI_SHOT || '/tmp/zt-ui.png' });
    console.error(relayLog.slice(-3000));
    throw e;
  });
  await page.waitForTimeout(1500);
  check((await sessions()).length === before, 'picking the agent creates no session');

  await page.locator('#input').fill('!steps 3');
  await page.locator('#input').press('Enter');
  await page.locator('.agent-chat-msg-assistant', { hasText: 'done in 3 steps' }).waitFor({ timeout: 30_000 });
  const worked = await page.locator('.agent-chat-work > summary').innerText();
  check(/Worked\s*· 3 tool calls/.test(worked), 'three tool calls fold into one Worked row');
  check(await page.locator('.agent-chat-turn-assistant > .agent-chat-msg-assistant', { hasText: 'done in 3 steps' }).count() === 1, 'the answer stays outside the fold');
  check((await sessions()).length === before + 1, 'the first send created the chat');

  await page.locator('[data-act="new"]').click();
  await page.locator('.agent-chat-recent .agent-chat-session').first().waitFor({ timeout: 10_000 });
  check(await page.locator('.agent-chat-recent .agent-chat-session').count() >= 1, 'a new chat offers the recent one to come back to');
  await page.locator('.agent-chat-recent .agent-chat-session-main').first().click();
  await page.locator('.agent-chat-work > summary').waitFor({ timeout: 15_000 });
  check(/3 tool calls/.test(await page.locator('.agent-chat-work > summary').innerText()), 'reopening it shows the same folded run');
  check((await sessions()).length === before + 1, 'reopening it created nothing');
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join('; ')}` : ''}`);
} finally {
  await browser?.close();
  relay.kill('SIGKILL');
  gw.kill('SIGTERM');
  await new Promise((r) => { const t = setTimeout(() => { gw.kill('SIGKILL'); r(); }, 8000); gw.on('exit', () => { clearTimeout(t); r(); }); });
  rmSync(data, { recursive: true, force: true });
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed`);
  if (relayLog.trim()) console.error(`\nrelay output:\n${relayLog.trim().slice(-4000)}`);
  process.exit(1);
}
console.log('\nall zip-ties UI checks passed');
