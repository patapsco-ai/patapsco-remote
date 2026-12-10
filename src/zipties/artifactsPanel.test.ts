import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => ({ window: {}, ViewColumn: {}, Uri: {}, workspace: {} }));

import { artifactsHtml } from './artifactsPanel.js';

/** The page is one template literal with an inline script: escapes in it must be doubled (see settingsHtml.test). */
describe('artifacts webview', () => {
  it('emits a script that parses', () => {
    const scripts = [...artifactsHtml('n').matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    expect(scripts.length).toBe(1);
    expect(() => new Function(scripts[0]), 'the artifacts panel script is not valid JavaScript').not.toThrow();
  });
});
