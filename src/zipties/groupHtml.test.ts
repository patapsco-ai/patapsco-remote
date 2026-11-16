import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { groupHtml } from './groupHtml.js';

const scripts = (html: string): string[] => [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);

describe('group room webview', () => {
  it('emits an inline script that parses', () => {
    for (const body of scripts(groupHtml('vscode-webview:', 'https://x/marked.js', 'n0nce'))) {
      expect(() => new Function(body)).not.toThrow();
    }
  });

  it('has no single-backslash escapes in the template', () => {
    const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'groupHtml.ts'), 'utf8');
    const offenders = src.split('\n').map((line, i) => ({ line, n: i + 1 })).filter(({ line }) => /(?<!\\)\\[ntr"'`]/.test(line));
    expect(offenders.map((o) => `${o.n}: ${o.line.trim()}`)).toEqual([]);
  });

  it('carries the nonce onto every style and script tag', () => {
    const html = groupHtml('vscode-webview:', 'https://x/marked.js', 'n0nce');
    for (const tag of html.match(/<(script|style)[^>]*>/g) ?? []) expect(tag).toContain('n0nce');
  });
});
