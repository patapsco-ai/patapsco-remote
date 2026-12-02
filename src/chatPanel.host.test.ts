import { describe, expect, it, vi } from 'vitest';

const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
const outs: Array<(p: unknown) => void> = [];
const host = {
  ready: true,
  request: async (method: string, params: Record<string, unknown>) => { requests.push({ method, params }); return {}; },
  on: (m: string, cb: (p: unknown) => void) => { if (m === 'chat/out') outs.push(cb); return () => { outs.splice(outs.indexOf(cb), 1); }; },
};

/** Anything the module touches at load answers with a no-op. */
function anything(): unknown {
  return new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : k === Symbol.toPrimitive ? () => 'x' : anything()), apply: () => anything(), construct: () => anything() as object });
}
vi.mock('vscode', () => new Proxy({}, { get: (_t, k) => (k === 'then' ? undefined : anything()), has: () => true }));
vi.mock('./backend/host.js', () => ({
  retryBackend: async () => undefined,
  hostReady: async () => host,
  activeHost: () => host,
  onHostReady: (cb: (h: typeof host) => void) => { cb(host); return () => {}; },
}));

describe('the chat panel on zip-ties-client', () => {
  it('attaches, forwards what the panel posts verbatim, posts back only its own chat/out, and detaches', async () => {
    const { AgentChatViewProvider } = await import('./chatPanel.js');
    const posted: unknown[] = [];
    let receive: (m: unknown) => void = () => {};
    let dispose: () => void = () => {};
    const view = {
      webview: {
        options: {}, html: '', cspSource: 'csp',
        asWebviewUri: (u: unknown) => u,
        postMessage: async (m: unknown) => { posted.push(m); return true; },
        onDidReceiveMessage: (cb: (m: unknown) => void) => { receive = cb; return { dispose() {} }; },
      },
      onDidDispose: (cb: () => void) => { dispose = cb; },
    };
    new AgentChatViewProvider({ fsPath: '/ext' } as never).resolveWebviewView(view as never);
    await new Promise((r) => setTimeout(r, 0));
    const attach = requests.find((r) => r.method === 'chat/attach')!;
    const panel = attach.params.panel as string;
    expect(panel).toBeTruthy();

    receive({ type: 'send', text: 'hi', attachments: [] });
    receive({ type: 'resync' });
    await new Promise((r) => setTimeout(r, 0));
    expect(requests.filter((r) => r.method === 'chat/message').map((r) => r.params)).toEqual([
      { panel, msg: { type: 'resync' } }, { panel, msg: { type: 'send', text: 'hi', attachments: [] } }, { panel, msg: { type: 'resync' } }]);

    for (const cb of outs) cb({ panel: 'someone-else', out: { type: 'state', state: { messages: [] } } });
    for (const cb of outs) cb({ panel, out: { type: 'patch', message: { id: 'm1', _contentFrom: 3, content: 'lo' } } });
    expect(posted).toEqual([{ type: 'patch', message: { id: 'm1', _contentFrom: 3, content: 'lo' } }]);

    dispose();
    await new Promise((r) => setTimeout(r, 0));
    expect(requests.at(-1)).toEqual({ method: 'chat/detach', params: { panel } });
    expect(outs.length).toBe(0);
  });
});
