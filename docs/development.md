# Development

Contributor documentation. End-user docs live in the [README](../README.md).

## Prerequisites

- Bun (preferred — CI builds with it) or Node.js 18+
- VS Code 1.88+
- [`just`](https://github.com/casey/just) for the task recipes (optional)

## Setup

```bash
git clone https://gitlab.tools.basedweights.com/patapsco-ai-labs/clients/patapsco-remote.git
cd patapsco-remote
bun install       # or: npm install
```

### Dev container

Open the repo in VS Code and reopen in the dev container. Dependencies and
tooling (`glab` CLI, git credentials) are configured automatically by
`.devcontainer/post-create.sh`.

## Common tasks

Every task has a `just` recipe and an npm-script equivalent:

| Task | `just` | npm |
| --- | --- | --- |
| Type-check | `just check` | `npm run typecheck` |
| Bundle | `just compile` | `npm run build` |
| Rebuild on change | `just watch` | — |
| Test | — | `npm test` |
| UI test | — | `just ui` |
| Lint | `just lint` | `npm run lint` |
| Package both `.vsix` | `just package` | — |
| Build + install both | `just install-ext` | — |

`npm run build` runs the type-check, the esbuild bundle, and the codicon asset
copy. Packaging depends on that asset copy, so prefer it over calling `esbuild`
directly.

> The extension deliberately has **no** `vscode:prepublish` script. `vsce` would
> invoke it via `npm`, which does not exist in the `oven/bun:1-alpine` CI image.
> The build steps are run explicitly instead — in CI by `.gitlab-ci.yml`, and
> locally by the `package` script.

## Architecture

- `src/core/` — pure logic with no host dependencies (authority parsing, tunnel
  orchestration, install-target selection, credentials, consent policy, the
  zip-ties-client host's wire and binary manifest). Unit-testable in isolation;
  `npm run check:boundary` enforces that it stays free of `vscode` imports.
- `src/backend/` — starting and talking to `zip-ties-client host`, and the
  `ui/*` requests it makes of this window. See
  [zip-ties-client-backend.md](zip-ties-client-backend.md).
- `src/zipties/` — the zip-ties surfaces (tree data, huddles, artifacts,
  projects, agent terminal, sign-in) over the host's REST, feed and sockets.
- `src/vscode/adapters/` — thin adapters binding `core` ports to real
  implementations (`ws`, clock, logger, output channel, consent modals).
- `src/web/` — the browser-hosted client and relay (`just web`). Serves the same
  webview assets over localhost; its chat goes through the same host. See
  [browser-client.md](browser-client.md).
- `src/api.ts` — the platform BFF client. All HTTP goes through
  `BaseApiClient.fetch` so per-server TLS settings apply in one place.
- `src/http.ts` — HTTP transport and TLS trust resolution. See
  [certificates.md](certificates.md) for why it exists.
- `src/resolver.ts` — the `patapsco-remote` remote-authority resolver.
- `src/settingsHtml.ts` — the settings webview, emitted as a single template
  literal. **Escapes inside it must be doubled** (`\\n`, not `\n`), or
  TypeScript consumes them and emits a literal character that breaks the inline
  script. `settingsHtml.test.ts` guards both the parse and the source.

## Testing

```bash
npm test            # vitest, all suites
just ui             # drives both relay surfaces in a real Chromium
npm run test:watch
```

Tests avoid committed certificates and secrets. TLS behaviour that needs a real
handshake (self-signed certs, private CAs) is verified against locally generated
certificates during development rather than with fixtures in the repo; the
committed suites cover the transport logic, PEM parsing, and trust assembly over
plain HTTP.

## Releasing

Versions come from the `simple-version` CI component (`base-version` is set in
`.gitlab-ci.yml`), so they are not hand-edited in `package.json`.

- **Every pipeline** builds and packages `patapsco-remote.vsix` and
  `patapsco-remote-workspace.vsix` ([workspace-extension.md](workspace-extension.md)).
- **`main`** additionally publishes both to Harbor as one OCI artifact
  under `patapsco.ai-libs/patapsco-remote`, which is what `scripts/install.sh`
  pulls from.
- **Tags** enable two manual jobs, `publish:vscode-marketplace` and
  `publish:open-vsx`. Each publishes the workspace extension first: the UI one
  names it in its `extensionPack`.

The VS Code Marketplace job signs in as a Microsoft Entra ID app registration
(`vsce publish --azure-credential`): the CI/CD variables `AZURE_TENANT_ID`,
`AZURE_CLIENT_ID` and `AZURE_CLIENT_SECRET` (a client secret of the app). The app
is a Contributor on the `PatapscoAI` publisher, added under Members by its Azure
DevOps profile id. Open VSX needs `OVSX_PAT` (an Open VSX token). Secrets are
masked and protected, and so are release tags, or tag pipelines do not see them.

Open VSX additionally requires the namespace to exist — a one-time step before
the first publish:

```bash
bunx ovsx create-namespace PatapscoAI --pat "$OVSX_PAT"
```
