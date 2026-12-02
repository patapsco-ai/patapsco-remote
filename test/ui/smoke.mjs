// Drives both relay surfaces in a real browser; see AGENTS.md for why.
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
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
const relay = spawn(
  process.execPath,
  [join(ROOT, 'out/web/cli.js'), '--port', String(port), '--host', '127.0.0.1', '--no-open'],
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

  console.log('\nzip-ties rendering (/ui/chat)');
  const zt = await browser.newPage();
  const ztErrors = [];
  zt.on('pageerror', (e) => ztErrors.push(e.message));
  await zt.goto(`http://127.0.0.1:${port}/ui/chat`, { waitUntil: 'networkidle' });
  const base = {
    selected: 'echo', selectedKey: 'e', sub: 'echo', status: { kind: 'ready' }, protocol: 'acp',
    agents: [{ key: 'e', name: 'echo', namespace: 'echo', serverHost: 'h', chat: true, phase: 'ready' }], sessions: [], sessionId: 's1', terminals: [], workspaceCwds: [], bypass: {}, commands: [], me: 'user:me',
  };
  const turn = {
    id: 't1', role: 'assistant', content: 'There is a helper.',
    thoughts: [{ text: 'reading the pool', at: 0, order: 0 }],
    tool_calls: [
      { id: 'a', name: 'read', arguments: '{}', result: 'x', status: 'done', at: 0, order: 1 },
      { id: 'b', name: 'grep', arguments: '{}', result: 'y', status: 'done', at: 0, order: 2 },
    ],
  };
  const put = async (state) => {
    await zt.evaluate((st) => window.postMessage({ type: 'state', state: st }, '*'), state);
    await zt.waitForTimeout(150);
  };
  await put({
    ...base,
    groupWork: true,
    capabilities: { loadSession: true, promptCapabilities: { image: false } },
    agentInfo: { name: 'echo', version: '1' },
    clientId: 1,
    clients: [{ id: 1, name: 'VS Code', workspace: '/w/zip-ties' }, { id: 2, name: 'web', workspace: null, person: { id: 'user:ann', name: 'Ann' } }],
    messages: [
      { id: 'n', role: 'user', content: '', notice: 'Editor attached to this chat' },
      { id: 'u', role: 'user', content: 'look', client: { name: 'web' }, from: { id: 'user:ann', name: 'Ann' } },
      turn,
    ],
  });
  await zt.waitForSelector('.agent-chat-work', { timeout: 2000 }).catch(() => {});
  const worked = await zt.locator('.agent-chat-work > summary').innerText();
  check(/Worked\s*· 2 tool calls/.test(worked), 'two tool calls fold into one Worked row');
  check(await zt.locator('.agent-chat-work .agent-chat-toolcard').count() === 0, 'a closed Worked row draws none of its cards');
  await zt.locator('.agent-chat-work > summary').click();
  await zt.waitForTimeout(150);
  check(await zt.locator('.agent-chat-work .agent-chat-toolcard').count() === 2, 'opened, the row holds both tool cards');
  check(await zt.locator('.agent-chat-turn-assistant > .agent-chat-row > .agent-chat-msg-assistant', { hasText: 'There is a helper.' }).count() === 1, 'the agent\'s words stay outside the fold');
  check(await zt.locator('.agent-chat-work .agent-chat-think').first().evaluate((d) => !d.open && !d.textContent.includes('reading the pool') && !!d.closest('.agent-chat-row').nextElementSibling?.querySelector('[data-fold="tool:a"]')), 'the thought sits in the fold, before the calls that followed it, its text not drawn while closed');
  await zt.locator('.agent-chat-work .agent-chat-think > summary').first().click();
  await zt.waitForTimeout(150);
  check(await zt.locator('.agent-chat-work .agent-chat-think').first().evaluate((d) => d.open && d.textContent.includes('reading the pool')), 'opening a thought draws its text');
  const bigTurn = { id: 'big', role: 'assistant', content: 'working on it', _streaming: true,
    thoughts: Array.from({ length: 150 }, (_, i) => ({ text: 'thinking hard '.repeat(300), at: 0, order: 2 * i })),
    tool_calls: Array.from({ length: 150 }, (_, i) => ({ id: 'big' + i, name: 'bash', arguments: '{"command":"rg x"}', result: 'line\n'.repeat(1000), status: 'done', at: 0, order: 2 * i + 1 })) };
  await put({ ...base, groupWork: true, clients: [], messages: [bigTurn] });
  const drawn = await zt.locator('.agent-chat-turn[data-id="big"]').evaluate((d) => d.innerHTML.length);
  check(drawn < 200_000, `a streaming turn of 150 calls and 150 long thoughts draws small while folded (${drawn} chars)`);
  await put({ ...base, groupWork: true, clients: [], messages: [turn] });
  check(await zt.locator('.agent-chat-work').evaluate((d) => d.open), 'an opened fold stays open across updates');
  await zt.locator('.agent-chat-toolcard[data-fold="tool:a"] > summary').click();
  const more = { ...turn, _streaming: true, tool_calls: [...turn.tool_calls, { id: 'c', name: 'edit', arguments: '{}', status: 'running', at: 0 }] };
  await put({ ...base, groupWork: true, clients: [], messages: [more] });
  check(await zt.locator('.agent-chat-toolcard[data-fold="tool:a"]').evaluate((d) => d.open), 'a tool card you opened stays open when another call arrives');
  await zt.locator('.agent-chat-toolcard[data-fold="tool:c"] > summary').hover();
  const doneC = { ...more, tool_calls: more.tool_calls.map((c) => c.id === 'c' ? { ...c, status: 'done', result: 'ok' } : c) };
  await put({ ...base, groupWork: true, clients: [], messages: [doneC] });
  check(await zt.locator('.agent-chat-toolcard[data-fold="tool:c"]').evaluate((d) => d.open), 'a running card you are reading stays open when it finishes');
  check(!(await zt.locator('.agent-chat-toolcard[data-fold="tool:b"]').evaluate((d) => d.open)), 'cards nobody opened keep their default');
  const t0 = Date.parse('2026-11-18T10:00:00Z');
  await put({ ...base, groupWork: false, clients: [], messages: [
    { id: 'du', role: 'user', content: 'look at the pool', startedAt: t0 },
    { id: 'da', role: 'assistant', content: 'The pool is fine.', startedAt: t0 + 2000, updatedAt: t0 + 9000,
      thoughts: [{ text: 'checking', at: 0, order: 0, startedAt: t0 + 2000, updatedAt: t0 + 3000 }],
      tool_calls: [{ id: 'k1', name: 'grep', arguments: '{"pattern":"pool"}', result: 'x', status: 'done', at: 0, order: 1, startedAt: t0 + 3000, endedAt: t0 + 5500 },
        { id: 'k2', name: 'cat', arguments: '{}', status: 'error', at: 0, order: 2, startedAt: t0 + 6000, endedAt: t0 + 6100 }] },
  ] });
  const dots = await zt.locator('.agent-chat-dot').evaluateAll((els) => els.map((e) => e.className.replace('agent-chat-dot ', '')));
  check(JSON.stringify(dots) === JSON.stringify(['is-user', 'is-msg', 'is-ok', 'is-bad', 'is-msg']), `a dot beside every item, coloured by kind and outcome (${dots.join(' ')})`);
  await zt.locator('.agent-chat-dot.is-ok').hover();
  await zt.waitForTimeout(250);
  check(await zt.locator('.agent-chat-pop').isHidden(), 'passing over a dot shows nothing');
  await zt.waitForTimeout(400);
  const report = await zt.locator('.agent-chat-pop').innerText();
  check(/Tool · grep/.test(report) && /Started/.test(report) && /Took\s+2\.5 s/.test(report) && /Input\s+pattern/.test(report), 'resting on it shows the call\'s report: its times first');
  await zt.mouse.move(5, 400);
  check(await zt.locator('.agent-chat-pop').isHidden(), 'leaving the dot hides it');
  await zt.locator('.agent-chat-dot.is-msg').last().hover();
  await zt.waitForTimeout(650);
  check(/Message/.test(await zt.locator('.agent-chat-pop').innerText()) && /Took\s+2\.9 s/.test(await zt.locator('.agent-chat-pop').innerText()), 'the agent\'s words run from the last call to the end of the turn');
  if (process.env.ZT_SHOTS) await zt.screenshot({ path: `${process.env.ZT_SHOTS}/dots.png` });
  await zt.mouse.move(5, 400);
  check((await zt.locator('.agent-chat-last').innerText()).startsWith('last activity ·'), 'the last item says when the chat last moved');
  const selectIn = (text) => zt.evaluate((t) => {
    const el = [...document.querySelectorAll('.agent-chat-msg-assistant p')].find((p) => p.textContent.includes(t));
    const node = el.firstChild; const at = node.nodeValue.indexOf(t);
    window.getSelection().setBaseAndExtent(node, at, node, at + t.length);
  }, text);
  await put({ ...base, groupWork: true, clients: [], messages: [{ id: 'lit', role: 'assistant', content: 'Wrap it in `<think>` tags.' }] });
  check(await zt.locator('.agent-chat-msg-assistant', { hasText: '<think>' }).count() === 1 && await zt.locator('.agent-chat-think').count() === 0, 'a think tag the agent writes is its words, not a thought');
  const said = { id: 't0', role: 'assistant', content: 'The pool keeps a warm session per agent.' };
  const live = { id: 't2', role: 'assistant', content: 'Reading the relay now', _streaming: true };
  await put({ ...base, groupWork: true, clients: [], messages: [said, live] });
  await selectIn('warm session');
  await put({ ...base, groupWork: true, clients: [], messages: [said, { ...live, content: 'Reading the relay now, then the pool' }] });
  check(await zt.evaluate(() => window.getSelection().toString()) === 'warm session', 'a selection in a finished turn survives an update');
  await selectIn('the relay');
  await put({ ...base, groupWork: true, clients: [], messages: [said, { ...live, content: 'Reading the relay now, then the pool, then the feed' }] });
  check(await zt.evaluate(() => window.getSelection().toString()) === 'the relay', 'a selection in the turn being written survives its next words');
  await zt.locator('[data-act="history"]').hover();
  await zt.waitForTimeout(300);
  check(await zt.locator('.agent-chat-tip').isVisible() && (await zt.locator('.agent-chat-tip').innerText()) === 'History', 'an icon button shows its tooltip on hover');
  await put({ ...base, sub: 'echo · redrawn', groupWork: true, clients: [], messages: [said] });
  check(await zt.locator('.agent-chat-tip').isVisible(), 'the tooltip stays while the title bar is redrawn');
  check((await zt.locator('[data-act="history"]').getAttribute('aria-label')) === 'History' || (await zt.locator('[data-act="history"]').getAttribute('title')) === 'History', 'the button keeps its name');
  await zt.mouse.move(5, 400);
  await zt.locator('[data-act="new"]').hover();
  await zt.waitForTimeout(300);
  check((await zt.locator('.agent-chat-tip').innerText()) === 'New chat', 'the next button shows its own');
  await zt.mouse.move(5, 400);
  check((await zt.locator('[data-act="clients"]').count()) === 1 && (await zt.locator('[data-act="clients"] .agent-chat-count').count()) === 0,
    'no windows listed yet: the windows button stays, without a count');
  await put({ ...base, groupWork: false, messages: [turn] });
  check(await zt.locator('.agent-chat-work').count() === 0, 'with work_groups off the calls are not folded');
  await put({
    ...base, groupWork: true, clientId: 1,
    capabilities: { loadSession: true, promptCapabilities: { image: false } },
    clients: [{ id: 1, name: 'VS Code', workspace: '/w/zip-ties' }, { id: 2, name: 'web', workspace: null, person: { id: 'user:ann', name: 'Ann' } }],
    messages: [{ id: 'n', role: 'user', content: '', notice: 'Editor attached to this chat' }, { id: 'u', role: 'user', content: 'look', client: { name: 'web' }, from: { id: 'user:ann', name: 'Ann' } }],
  });
  check((await zt.locator('[data-act="clients"] .agent-chat-count').innerText()) === '2', 'the windows button counts the windows');
  check((await zt.locator('.agent-chat-clients').count()) === 0, 'the window list starts closed');
  await zt.locator('[data-act="clients"]').click();
  const roster = await zt.locator('.agent-chat-clients').innerText();
  check(/VS Code\s+zip-ties\s+this window/.test(roster) && /web\s+Ann/.test(roster), 'the list names every window and marks this one');
  check((await zt.locator('.agent-chat-byline').innerText()) === '[web] Ann', 'a message from another window and person carries a byline');
  check((await zt.locator('.agent-chat-notice').innerText()) === 'Editor attached to this chat', 'a gateway notice is one quiet line');
  check(await zt.locator('#attach').isDisabled(), 'attach is off for an agent that takes no images');
  await put({ ...base, sessionId: null, messages: [], sessions: [{ id: 'old', title: 'Earlier chat', updatedAt: 1, windows: ['VS Code · zip-ties'] }] });
  check((await zt.locator('.agent-chat-recent').innerText()).includes('open in VS Code · zip-ties'), 'an empty chat lists recent chats and where they are open');
  const win = (id, w, workspace) => ({ id, name: 'VS Code', workspace, capabilities: { _meta: { 'patapsco/window': w } } });
  await put({ ...base, groupWork: true, clientId: 19, messages: [],
    clients: [win(19, 'A', null), win(20, 'B', '/w/patapsco-ai-platform'), win(21, 'B', null), win(22, 'A', '/w/zip-ties')] });
  check((await zt.locator('[data-act="clients"] .agent-chat-count').innerText()) === '2', 'a window\'s chat and its folder count once');
  if (!(await zt.locator('.agent-chat-clients').count())) await zt.locator('[data-act="clients"]').click();
  const wins = zt.locator('.agent-chat-clients > ul > li');
  check(await wins.count() === 2, 'one line per window');
  check(/this window/.test(await wins.nth(0).innerText()) && (await wins.nth(0).locator('.agent-chat-client-folders li').innerText()).includes('zip-ties'), 'this window, its folder nested under it');
  check((await wins.nth(1).locator('.agent-chat-client-folders li').innerText()).includes('patapsco-ai-platform'), 'the other window, its folder under it');
  if (process.env.ZT_SHOTS) await zt.screenshot({ path: `${process.env.ZT_SHOTS}/windows.png` });
  await zt.locator('[data-act="clients"]').click();
  check(ztErrors.length === 0, `no page errors with an agent listed${ztErrors.length ? `: ${ztErrors.join('; ')}` : ''}`);
  await zt.close();

  console.log('\ncode blocks (/ui/chat)');
  const cbx = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
  const cb = await cbx.newPage();
  await cb.goto(`http://127.0.0.1:${port}/ui/chat`, { waitUntil: 'networkidle' });
  await cb.evaluate((st) => window.postMessage({ type: 'state', state: st }, '*'), {
    ...base, groupWork: true, clients: [], messages: [{ id: 'cb', role: 'assistant', content: 'Run:\n\n```sh\njust check\nnpm test\n```' }],
  });
  await cb.waitForTimeout(150);
  const copy = cb.locator('.agent-chat-msg-assistant pre .agent-chat-copy');
  check(await copy.count() === 1, 'a fenced block in a reply has a copy button');
  check(await copy.evaluate((b) => getComputedStyle(b).opacity) === '0', 'it stays hidden until the block is hovered');
  await cb.locator('.agent-chat-msg-assistant pre').hover();
  await cb.waitForTimeout(200);
  check(await copy.evaluate((b) => getComputedStyle(b).opacity) === '1', 'hovering the block shows it');
  const box = await copy.boundingBox(); const pre = await cb.locator('.agent-chat-msg-assistant pre').boundingBox();
  check(box.x + box.width > pre.x + pre.width - 12 && box.y < pre.y + 12, 'it sits in the upper right');
  await copy.click();
  check(await cb.evaluate(() => navigator.clipboard.readText()) === 'just check\nnpm test\n', 'clicking it copies the block\'s text');
  await cbx.close();

  console.log('\ncertificate trust (/ui/settings)');
  const st = await browser.newPage();
  await st.goto(`http://127.0.0.1:${port}/ui/settings`, { waitUntil: 'networkidle' });
  await st.evaluate(() => window.postMessage({ type: 'loginResult', success: false, serverUrl: 'https://pai.example', scope: 'all',
    untrusted: { host: 'pai.example', reason: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', subject: 'pai.example', issuer: 'Example Local CA', fingerprint: 'AB:CD', validTo: 'Feb  1 2027' } }, '*'));
  await st.waitForTimeout(150);
  const prompt = await st.locator('#signinTrust').innerText();
  check(prompt.includes('Example Local CA') && prompt.includes('AB:CD'), 'an untrusted certificate is shown with its issuer and fingerprint');
  check(await st.locator('#trustYes').innerText() === 'Trust it and sign in', 'the person is asked before it is trusted');
  check(await st.locator('#signinInsecure').count() === 0, 'no switch skips verification at sign-in');
  await st.setViewportSize({ width: 380, height: 900 });
  await st.evaluate(() => document.getElementById('addCredBtn')?.click());
  await st.waitForTimeout(100);
  check(await st.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
    'a narrow sidebar has no sideways scroll, with the add-server form open');
  check(await st.locator('#defaultNamespace, #defaultImage').count() === 0, 'no dev-pod defaults in the panel');
  await st.close();

  console.log('\nthis window (/ui/chat)');
  const lw = await browser.newPage({ viewport: { width: 420, height: 700 } });
  await lw.goto(`http://127.0.0.1:${port}/ui/chat`, { waitUntil: 'networkidle' });
  const local = {
    selected: 'zt-claude-code-0mvzrg9q', selectedKey: 'k', sub: 'claude-code', status: { kind: 'ready' }, protocol: 'acp', sessionId: 's1', sessions: [],
    agents: [{ key: 'k', name: 'claude', namespace: 'claude-code', serverHost: 'h', chat: true, phase: 'ready' }],
    workspaceCwds: ['/w/zip-ties'], localAvailable: true, localAttached: true, localFolder: 'zip-ties', bypass: {}, commands: [], messages: [],
    clientId: 1, clients: [{ id: 1, name: 'VS Code', workspace: '/w/zip-ties' }, { id: 2, name: 'web', workspace: null }],
  };
  await lw.evaluate((st) => window.postMessage({ type: 'state', state: st }, '*'), local);
  await lw.waitForTimeout(150);
  check(await lw.locator('.agent-chat-share').getAttribute('aria-pressed') === 'true', 'this window\'s folder is shared by default');
  check((await lw.locator('.agent-chat-ask').getAttribute('title') || '').startsWith('Ask first'), 'the Ask button starts at Ask first');
  await lw.locator('.agent-chat-ask').click();
  check(await lw.locator('.agent-chat-menu [role=menuitemradio]').count() === 3, 'the Ask button opens a menu with its three choices');
  if (process.env.ZT_SHOTS) await lw.screenshot({ path: `${process.env.ZT_SHOTS}/ask-menu.png` });
  await lw.keyboard.press('Escape');
  check(await lw.locator('.agent-chat-menu').count() === 0, 'Escape closes it');
  const before = await lw.locator('.agent-chat-header [data-act="history"]').elementHandle();
  await lw.evaluate((st) => window.postMessage({ type: 'state', state: st }, '*'), { ...local, quietSeconds: 7 });
  await lw.waitForTimeout(150);
  check(await before.evaluate((el) => el.isConnected), 'a state tick leaves the title bar\'s buttons in place, so their tooltips can show');
  check(!!(await lw.locator('.agent-chat-header [data-act="history"]').getAttribute('title')), 'the icons carry tooltips');
  await lw.locator('[data-act="history"]').first().click();
  check(await lw.locator('.agent-chat-history').count() === 1, 'the history opens');
  await lw.locator('.agent-chat-header [data-act="history"]').click();
  check(await lw.locator('.agent-chat-history').count() === 0, 'its button again goes back to the chat');
  await lw.locator('.agent-chat-header [data-act="history"]').click();
  await lw.keyboard.press('Escape');
  check(await lw.locator('.agent-chat-history').count() === 0, 'so does Escape');
  check(await lw.locator('.agent-chat-agrow [role=switch], .agent-chat-proto').count() === 0, 'no switches on agent rows, no ACP chip');
  check(await lw.locator('.agent-chat-entry #send').count() === 1 && await lw.locator('.agent-chat-entry #attach').count() === 1,
    'send and upload sit inside the entry box');
  check(await lw.locator('#input').getAttribute('placeholder') === 'Message zt-claude-code-0mvzrg9q…', 'the box names the agent');
  check(await lw.locator('#send').isDisabled(), 'nothing typed: Send is off');
  await lw.locator('#file').setInputFiles({ name: 'dot.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') });
  await lw.waitForTimeout(200);
  await lw.locator('.agent-chat-chip-preview').click();
  check(await lw.locator('.agent-chat-zoom img').count() === 1, 'a pasted image not sent yet opens in the lightbox');
  await lw.locator('.agent-chat-zoom').click();
  await lw.locator('.agent-chat-chip-remove').click();
  await lw.locator('#slash').click();
  check(await lw.locator('#input').inputValue() === '/', 'the / button starts a command');
  check(!(await lw.locator('#send').isDisabled()), 'something typed: Send is on');
  await lw.locator('#input').fill('');
  await lw.locator('#input').dispatchEvent('input');
  await lw.evaluate((st) => window.postMessage({ type: 'state', state: st }, '*'), {
    ...local, streaming: true, usage: { used: 300000, size: 1000000 },
    messages: [{ id: 'u', role: 'user', content: 'go' }, { id: 'a', role: 'assistant', content: '', _streaming: true }],
  });
  await lw.waitForTimeout(150);
  check(await lw.locator('.agent-chat-busy i').count() === 3 && (await lw.locator('.agent-chat-busy').innerText()).trim() === '',
    'a turn with nothing to show yet is three animated dots, no words');
  check((await lw.locator('#ctx').getAttribute('title') || '').startsWith('Context 30% used'), 'the ring says how full the context is');
  if (process.env.ZT_SHOTS) await lw.locator('.agent-chat-composer').screenshot({ path: `${process.env.ZT_SHOTS}/composer.png` });
  await lw.locator('[data-act="clients"]').click();
  if (process.env.ZT_SHOTS) await lw.screenshot({ path: `${process.env.ZT_SHOTS}/this-window-busy.png` });
  check(await lw.locator('.agent-chat-header .agent-chat-local').count() === 1, 'share and Ask sit in the title bar');
  check(await lw.locator('.agent-chat-header > :first-child').getAttribute('data-act') === 'clients', 'the windows button leads the title bar');
  await lw.setViewportSize({ width: 820, height: 500 });
  if (process.env.ZT_SHOTS) await lw.screenshot({ path: `${process.env.ZT_SHOTS}/this-window-wide.png` });
  check(await lw.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'no sideways scroll');
  if (process.env.ZT_SHOTS) await lw.screenshot({ path: `${process.env.ZT_SHOTS}/this-window.png` });
  await lw.evaluate((st) => window.postMessage({ type: 'state', state: st }, '*'), { ...local, bypass: { 'agent:k': true } });
  await lw.waitForTimeout(150);
  check((await lw.locator('.agent-chat-ask').getAttribute('title') || '').startsWith('Allow in every chat'), 'an agent-wide bypass shows as Allow in every chat');
  await lw.evaluate((st) => window.postMessage({ type: 'state', state: st }, '*'), { ...local, localAttached: false });
  await lw.waitForTimeout(150);
  check(await lw.locator('.agent-chat-ask').count() === 1, 'not shared: the Ask button stays put');
  await lw.evaluate(() => {
    const send = WebSocket.prototype.send; window.sent = [];
    WebSocket.prototype.send = function (d) { try { window.sent.push(JSON.parse(d)); } catch { /* not JSON */ } return send.call(this, d); };
  });
  const ask = { id: 'ask-1', agent: 'claude', message: 'Bump the runner?', schema: { type: 'object', required: ['answer'],
    properties: { answer: { type: 'string', enum: ['Yes', 'No'] }, note: { type: 'string', title: 'Note', description: 'optional' } } } };
  await lw.evaluate((st) => window.postMessage({ type: 'state', state: st }, '*'), { ...local, asks: [ask] });
  await lw.waitForTimeout(150);
  const card = lw.locator('.agent-chat-asks .agent-chat-askcard');
  check(await card.count() === 1 && (await card.innerText()).includes('claude asks'), 'an agent\'s question is a card in the chat, not a VS Code prompt');
  check(await card.locator('.ask-opt').count() === 2 && await card.locator('input[name=note]').count() === 1, 'its options are buttons, its free value a field');
  await card.locator('input[name=note]').fill('after lunch');
  await lw.evaluate((st) => window.postMessage({ type: 'state', state: st }, '*'), { ...local, asks: [ask], quietSeconds: 3 });
  await lw.waitForTimeout(150);
  check(await card.locator('input[name=note]').inputValue() === 'after lunch', 'what was typed survives the chat\'s ticks');
  if (process.env.ZT_SHOTS) await lw.screenshot({ path: `${process.env.ZT_SHOTS}/ask-card.png` });
  await card.locator('.ask-opt', { hasText: 'Yes' }).click();
  await lw.waitForTimeout(100);
  const answered = (await lw.evaluate(() => window.sent)).find((m) => m.type === 'answerAsk');
  check(!!answered && answered.answer.action === 'accept' && answered.answer.content.answer === 'Yes' && answered.answer.content.note === 'after lunch',
    'one click on an option answers, with what was typed');

  const two = { id: 'ask-2', agent: 'claude', message: 'Colour and size?', schema: { type: 'object',
    properties: { color: { type: 'string', enum: ['red', 'blue'] }, size: { type: 'string', enum: ['small', 'large'] } } } };
  await lw.evaluate(() => { window.sent = []; });
  await lw.evaluate((st) => window.postMessage({ type: 'state', state: st }, '*'), { ...local, asks: [two] });
  await lw.waitForTimeout(150);
  const both = lw.locator('.agent-chat-asks .agent-chat-askcard');
  await both.locator('.ask-opt', { hasText: 'blue' }).click();
  await lw.waitForTimeout(100);
  check(!(await lw.evaluate(() => window.sent)).some((m) => m.type === 'answerAsk'), 'beside another question an option is a pick, not the answer');
  await both.locator('.ask-opt', { hasText: 'large' }).click();
  await both.locator('button[type=submit]').click();
  await lw.waitForTimeout(100);
  const picked = (await lw.evaluate(() => window.sent)).find((m) => m.type === 'answerAsk');
  check(!!picked && picked.answer.content.color === 'blue' && picked.answer.content.size === 'large', 'Submit answers every question');
  const showChat = async (st) => { await lw.evaluate((s) => window.postMessage({ type: 'state', state: s }, '*'), st); await lw.waitForTimeout(120); };
  await showChat({ ...local, asks: [], sessionId: 'd1' });
  await lw.locator('#input').fill('half a thought for d1');
  await lw.locator('#input').dispatchEvent('input');
  await lw.locator('#file').setInputFiles({ name: 'd1.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') });
  await lw.waitForTimeout(150);
  await showChat({ ...local, asks: [], sessionId: 'd2' });
  check(await lw.locator('#input').inputValue() === '' && await lw.locator('.agent-chat-chip').count() === 0, 'another conversation has its own, empty draft');
  await lw.locator('#input').fill('d2 words');
  await lw.locator('#input').dispatchEvent('input');
  await showChat({ ...local, asks: [], sessionId: 'd1' });
  check(await lw.locator('#input').inputValue() === 'half a thought for d1' && await lw.locator('.agent-chat-chip').count() === 1, 'going back brings its draft back, attachments too');
  await showChat({ ...local, asks: [], sessionId: 'd2' });
  check(await lw.locator('#input').inputValue() === 'd2 words', 'and the other keeps its own');
  await lw.locator('#input').fill('');
  await lw.locator('#input').dispatchEvent('input');
  await showChat({ ...local, asks: [], sessionId: null, streaming: true });
  await lw.locator('#input').fill('typed while the new chat starts');
  await lw.locator('#input').dispatchEvent('input');
  await showChat({ ...local, asks: [], sessionId: 'd3', streaming: true });
  check(await lw.locator('#input').inputValue() === 'typed while the new chat starts', 'a new chat that gets its session keeps what is being typed');
  await lw.locator('#input').fill('');
  await lw.locator('#input').dispatchEvent('input');
  await showChat({ ...local, asks: [], sessionId: 'd1' });
  await lw.locator('.agent-chat-chip-remove').click();
  await lw.locator('#input').fill('');
  await lw.locator('#input').dispatchEvent('input');

  const busy = { ...local, asks: [], streaming: true, sessionId: 'ses_q', streamingSessionId: 'ses_q' };
  await lw.evaluate(() => { window.sent = []; });
  await lw.evaluate((st) => window.postMessage({ type: 'state', state: st }, '*'), busy);
  await lw.waitForTimeout(150);
  check((await lw.locator('#send').getAttribute('title')) === 'Stop', 'while the agent works an empty box makes the button Stop');
  await lw.locator('#input').fill('after this turn');
  check((await lw.locator('#send').getAttribute('title') || '').startsWith('Queue'), 'typed text makes it Queue');
  await lw.locator('#input').press('Enter');
  await lw.waitForTimeout(100);
  let sent = await lw.evaluate(() => window.sent);
  check(sent.some((m) => m.type === 'enqueue' && m.text === 'after this turn') && !sent.some((m) => m.type === 'stop'), 'Enter queues, it does not stop the agent');
  await lw.evaluate((st) => window.postMessage({ type: 'state', state: st }, '*'), { ...busy, queue: [{ id: 'msg_1', text: 'after this turn' }] });
  await lw.waitForTimeout(150);
  const row = lw.locator('.agent-chat-queued');
  check(await row.count() === 1 && (await row.innerText()).includes('after this turn'), 'the queue is a stack above the composer');
  await row.locator('[data-qact=edit]').click();
  await lw.locator('.agent-chat-queued-edit').fill('rewritten');
  await lw.locator('.agent-chat-queued-edit').press('Enter');
  await lw.locator('[data-qact=remove]').click();
  await lw.locator('.agent-chat-queue-now').click();
  await lw.waitForTimeout(100);
  sent = await lw.evaluate(() => window.sent);
  check(sent.some((m) => m.type === 'editQueued' && m.id === 'msg_1' && m.text === 'rewritten'), 'a queued message is edited in place');
  check(sent.some((m) => m.type === 'withdrawQueued' && m.id === 'msg_1'), 'and removed');
  check(sent.some((m) => m.type === 'sendQueuedNow'), 'the button beside the stack sends it now');

  await lw.evaluate(() => { window.sent = []; });
  await lw.evaluate((st) => window.postMessage({ type: 'state', state: st }, '*'), { ...local, workspaceOffer: { where: 'Dev Container', phase: 'offer' } });
  await lw.waitForTimeout(150);
  const offer = lw.locator('.agent-chat-offer');
  check(await offer.count() === 1 && (await offer.innerText()).includes('stall while VS Code is in the background'), 'a window serving agents itself offers the workspace extension in the chat');
  await offer.locator('[data-act=installWorkspace]').click();
  await offer.locator('[data-act=neverOffer]').click();
  await lw.waitForTimeout(100);
  sent = await lw.evaluate(() => window.sent);
  check(sent.some((m) => m.type === 'installWorkspace'), 'Install in Dev Container is one click');
  check(sent.some((m) => m.type === 'dismissWorkspaceOffer' && m.forever === true), 'and it can be turned off for good');
  await lw.evaluate((st) => window.postMessage({ type: 'state', state: st }, '*'), { ...local, workspaceOffer: { where: 'Dev Container', phase: 'reload' } });
  await lw.waitForTimeout(150);
  check(await lw.locator('.agent-chat-offer [data-act=reloadWindow]').count() === 1, 'when VS Code does not start it at once, the next click reloads');
  await lw.evaluate((st) => window.postMessage({ type: 'state', state: st }, '*'), { ...local, workspaceOffer: { where: 'Dev Container', phase: 'update' } });
  await lw.waitForTimeout(150);
  check((await lw.locator('.agent-chat-offer [data-act=installWorkspace]').innerText()) === 'Update in Dev Container' && /older/.test(await lw.locator('.agent-chat-offer').innerText()),
    'an out-of-date workspace extension is offered an update');
  if (process.env.ZT_SHOTS) await lw.screenshot({ path: `${process.env.ZT_SHOTS}/workspace-offer.png` });

  const tab = (sid, title, extra = {}) => ({ key: 'k', agent: 'claude', sid, title, streaming: false, active: false, ...extra });
  await lw.evaluate((st) => window.postMessage({ type: 'state', state: st }, '*'), { ...local, workspaceOffer: null, tabs: [tab('s1', 'Fix the queue', { active: true })] });
  await lw.waitForTimeout(150);
  check(await lw.locator('.agent-chat-tab').count() === 0 && await lw.locator('.agent-chat-tabs').isHidden(), 'one open conversation: no tabs');
  await lw.evaluate((st) => window.postMessage({ type: 'state', state: st }, '*'), { ...local, workspaceOffer: null, tabs: [
    tab('s1', 'Fix the queue', { active: true }), tab('s2', 'Platform release', { streaming: true }), { ...tab('s3', 'Pods', { key: 'k2', agent: 'hermes' }) },
  ] });
  await lw.waitForTimeout(150);
  const tabs = lw.locator('.agent-chat-tab');
  check(await tabs.count() === 3 && (await tabs.nth(0).getAttribute('class')).includes('active'), 'two or more: a tab each, below the agent picker, the one on screen marked');
  check(await lw.evaluate(() => { const t = document.querySelector('.agent-chat-tabs'); return t.previousElementSibling.classList.contains('agent-chat-aglist'); }), 'the tabs sit right below the agent picker');
  check(await tabs.nth(1).locator('.agent-chat-tab-dot.is-live').count() === 1, 'a tab whose agent is working says so');
  check((await tabs.nth(2).innerText()).includes('hermes'), 'tabs of several agents name the agent');
  await lw.evaluate(() => { window.sent = []; });
  await tabs.nth(1).click();
  await tabs.nth(2).locator('.agent-chat-tab-close').click({ force: true });
  await lw.waitForTimeout(100);
  sent = await lw.evaluate(() => window.sent);
  check(sent.some((m) => m.type === 'switchTab' && m.id === 'k' && m.sid === 's2'), 'a click on a tab brings that conversation on screen');
  check(sent.some((m) => m.type === 'closeTab' && m.id === 'k2' && m.sid === 's3') && !sent.some((m) => m.type === 'switchTab' && m.sid === 's3'), 'its × closes it, without switching to it first');
  if (process.env.ZT_SHOTS) await lw.screenshot({ path: `${process.env.ZT_SHOTS}/tabs.png` });
  await lw.close();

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
}

if (failures.length) {
  console.error(`\n${failures.length} UI check(s) failed:`);
  for (const f of failures) console.error(`  - ${f}`);
  if (relayLog.trim()) console.error(`\nrelay output:\n${relayLog.trim()}`);
  process.exit(1);
}
console.log('\nall UI checks passed');
