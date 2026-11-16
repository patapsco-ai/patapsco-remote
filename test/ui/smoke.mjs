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
  check(await zt.locator('.agent-chat-work .agent-chat-toolcard').count() === 2, 'the row holds both tool cards');
  check(await zt.locator('.agent-chat-turn-assistant > .agent-chat-msg-assistant', { hasText: 'There is a helper.' }).count() === 1, 'the agent\'s words stay outside the fold');
  check(await zt.locator('.agent-chat-work .agent-chat-think').first().evaluate((d) => d.textContent.includes('reading the pool') && !!d.nextElementSibling?.querySelector('[data-fold="tool:a"]')), 'the thought sits in the fold, before the calls that followed it');
  await zt.locator('.agent-chat-work > summary').click();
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
  check(ztErrors.length === 0, `no page errors with an agent listed${ztErrors.length ? `: ${ztErrors.join('; ')}` : ''}`);
  await zt.close();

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
