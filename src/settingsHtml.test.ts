import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getSettingsHtml } from './settingsHtml.js';

/**
 * The settings webview is one large template literal that emits an inline
 * `<script>`. That nesting makes escaping easy to get wrong — a bare `\n` in a
 * quoted JS string inside the literal becomes a REAL newline in the emitted
 * script, which is a parse error. There is no partial failure mode: the whole
 * script dies, so the server list renders empty and every button goes dead
 * while the extension host looks perfectly healthy.
 *
 * Parsing the emitted script is the only cheap way to catch that before it
 * reaches a user.
 */

function render(): string {
  return getSettingsHtml(
    { cspSource: 'vscode-webview:' } as never,
    'test-nonce',
    'https://example/codicon.css',
    'https://example/codicon.ttf',
  );
}

function scriptBlocks(html: string): string[] {
  return [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
}

describe('settings webview', () => {
  it('emits an inline script', () => {
    expect(scriptBlocks(render()).length).toBeGreaterThan(0);
  });

  it('emits a script that actually parses', () => {
    for (const [i, body] of scriptBlocks(render()).entries()) {
      // new Function parses without executing — exactly the check the webview
      // does when it loads, minus the browser.
      expect(() => new Function(body), `script block ${i} is not valid JavaScript`).not.toThrow();
    }
  });

  /**
   * Parsing is necessary but NOT sufficient. A leaked `\n` inside a `//`
   * comment splits it, and the tail can land as a syntactically valid but
   * undefined identifier — which parses cleanly and then throws
   * ReferenceError the moment the webview renders. So guard the source too:
   * inside this template literal, every backslash escape must be doubled.
   */
  it('has no single-backslash escapes in the source template literal', () => {
    const src = fs.readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), 'settingsHtml.ts'),
      'utf8',
    );
    const offenders = src
      .split('\n')
      .map((line, i) => ({ line, n: i + 1 }))
      // A backslash escape not itself preceded by a backslash is consumed by
      // TypeScript before the browser ever sees it.
      .filter(({ line }) => /(?<!\\)\\[ntr"'`]/.test(line))
      .map(({ line, n }) => `${n}: ${line.trim()}`);

    expect(offenders, `use \\\\n (etc) inside the template literal:\n${offenders.join('\n')}`)
      .toEqual([]);
  });

  it('carries the nonce onto every style and script tag', () => {
    const html = render();
    for (const tag of html.match(/<(script|style)[^>]*>/g) ?? []) {
      expect(tag, `missing nonce: ${tag}`).toContain('test-nonce');
    }
  });
});
