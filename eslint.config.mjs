import tsParser from '@typescript-eslint/parser';

export default [
  {
    // d.ts files are vendored VS Code type decls carrying inline disables for a
    // 'local' plugin we don't run — don't lint them.
    ignores: ['out/**', 'ext/**', 'node_modules/**', '**/*.d.ts'],
  },
  {
    files: ['src/**/*.ts'],
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 2022,
      sourceType: 'module',
    },
  },
  {
    // Hexagonal boundary guard: src/core must stay host-agnostic. It may not
    // import the VS Code API, the host adapters, or Node-only transports —
    // side effects are reached only through the ports in core/ports.ts. This
    // is what keeps the core unit-testable and reusable by the CLI harness.
    files: ['src/core/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', {
        paths: [
          { name: 'vscode', message: 'src/core must stay host-agnostic — define a port in core/ports.ts and implement it in an adapter.' },
          { name: 'ws', message: 'src/core must not depend on a concrete transport — use the TunnelTransport port.' },
        ],
        patterns: [
          { group: ['**/vscode/**', '**/log.js', '**/api.js', '**/credentials.js'], message: 'src/core must not import from the extension/adapter layer.' },
        ],
      }],
    },
  },
];
