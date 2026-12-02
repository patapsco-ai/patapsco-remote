import { describe, expect, it, vi } from 'vitest';

const item = { text: '', visible: false, backgroundColor: undefined as unknown, show() { this.visible = true; }, hide() { this.visible = false; }, dispose() {} };
let pick: (v: unknown) => void = () => {};

vi.mock('vscode', () => ({
  window: {
    createStatusBarItem: () => item,
    showQuickPick: () => new Promise((r) => { pick = r; }),
  },
  ThemeColor: class { constructor(readonly id: string) {} },
  StatusBarAlignment: { Left: 1 },
}));
vi.mock('../chatPanel.js', () => ({}));
vi.mock('./host.js', () => ({ saveWindowState: () => undefined }));
vi.mock('../vscode/adapters/localConsent.js', () => ({}));
vi.mock('../vscode/adapters/localAccess.js', () => ({ localRoots: () => [] }));

describe('a question waiting for the person', () => {
  it('shows a bell in the status bar until it is answered', async () => {
    const { registerUiHandlers } = await import('./ui.js');
    const handlers = new Map<string, (p: unknown) => unknown>();
    const host = { handle: (m: string, f: (p: unknown) => unknown) => { handlers.set(m, f); } };
    registerUiHandlers(host as never, { subscriptions: [] } as never, { pushPolicy: async () => undefined });
    expect(item.visible).toBe(false);

    const asked = handlers.get('ui/permission')!({ agent: 'echo', title: 'npm test', options: [{ optionId: 'ok', name: 'Allow' }] }) as Promise<unknown>;
    await Promise.resolve();
    expect(item.visible).toBe(true);
    expect(item.text).toContain('waiting for you');

    pick({ optionId: 'ok' });
    expect(await asked).toEqual({ optionId: 'ok' });
    expect(item.visible).toBe(false);
  });
});
