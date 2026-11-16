import { afterEach, describe, expect, it, vi } from 'vitest';

const subs = new Map<string, (items: unknown[]) => void>();
vi.mock('./feed.js', () => ({
  feedFor: () => ({ subscribe: (topic: string, cb: (items: unknown[]) => void) => { subs.set(topic, cb); return () => subs.delete(topic); } }),
}));

const { ZtChatController } = await import('./controller.js');
const { ZtChat } = await import('./chat.js');

const chat = (state: string) => ({ id: 's1', state, purpose: 'chat', target: { deployment_id: 'dep' }, meta: {} });

describe('ZtChatController', () => {
  afterEach(() => { vi.restoreAllMocks(); subs.clear(); });

  it('joins the chat on screen the moment another window brings it up', async () => {
    const api = {
      host: 'h', key: 'k',
      sessions: async () => [chat('closed')],
      whoami: async () => ({ id: 'user:me' }),
      session: async () => chat('closed'),
      transcript: async () => [],
    };
    const join = vi.spyOn(ZtChat.prototype, 'ensureOpen').mockResolvedValue(undefined);
    const c = new ZtChatController(api as never, { id: 'dep', name: 'a', entry_id: 'e', status: 'ready' } as never,
      () => ({ cwd: '/w', permissionPolicy: 'allow_once' }), { onState() {}, onPatch() {}, onCommands() {} });
    await c.openSession('s1');
    expect(join).not.toHaveBeenCalled();
    subs.get('sessions')?.([chat('live')]);
    expect(join).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('keeps a busy chat connected when another agent is picked, until its turn ends, and hands it back', async () => {
    const api = {
      host: 'h2', key: 'k',
      sessions: async () => [chat('live')],
      whoami: async () => ({ id: 'user:me' }),
      session: async () => chat('live'),
      transcript: async () => [],
    };
    vi.spyOn(ZtChat.prototype, 'ensureOpen').mockResolvedValue(undefined);
    const close = vi.spyOn(ZtChat.prototype, 'close').mockImplementation(() => {});
    let busy = true;
    vi.spyOn(ZtChat.prototype, 'streaming', 'get').mockImplementation(() => busy);
    const bound: Array<[unknown, { onState(c: unknown): void }]> = [];
    const rebind = ZtChat.prototype.rebind;
    vi.spyOn(ZtChat.prototype, 'rebind').mockImplementation(function (this: InstanceType<typeof ZtChat>, ev) { bound.push([this, ev]); rebind.call(this, ev); });
    const agent = { id: 'dep', name: 'a', entry_id: 'e', status: 'ready' } as never;
    const env = () => ({ cwd: '/w', permissionPolicy: 'allow_once' as const });
    const quiet = { onState() {}, onPatch() {}, onCommands() {} };

    const first = new ZtChatController(api as never, agent, env, quiet);
    await first.openSession('s1');
    first.dispose();
    expect(close).not.toHaveBeenCalled();
    const kept = bound[0][0];

    const again = new ZtChatController(api as never, agent, env, quiet);
    await again.openSession('s1');
    expect(bound[1][0]).toBe(kept);
    expect(again.snapshot().sessionId).toBe('s1');
    again.dispose();
    expect(close).not.toHaveBeenCalled();

    busy = false;
    bound[2][1].onState(kept);
    expect(close).toHaveBeenCalledTimes(1);
  });
});
