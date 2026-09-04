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
| Package a `.vsix` | `just package` | `npm run package` |
| Build + install locally | `just dev` | — |

`npm run build` runs the type-check, the esbuild bundle, and the codicon asset
copy. Packaging depends on that asset copy, so prefer it over calling `esbuild`
directly.

> The extension deliberately has **no** `vscode:prepublish` script. `vsce` would
> invoke it via `npm`, which does not exist in the `oven/bun:1-alpine` CI image.
> The build steps are run explicitly instead — in CI by `.gitlab-ci.yml`, and
> locally by the `package` script.

## Architecture

- `src/core/` — pure logic with no host dependencies (authority parsing, tunnel
  orchestration, install-target selection, chat transcript replay, the ACP
  client). Unit-testable in isolation; `npm run check:boundary` enforces that it
  stays free of `vscode` imports.
- `src/core/chat/` — what a rendered conversation is made of: the panel message
  and tool-call shapes, the thinking wrapper, the trail merge, and
  `serializeForStorage`, which decides what survives a reload.
- `src/core/acp/` — Agent Client Protocol client (JSON-RPC peer, session stream
  folder, transcript replay, endpoint discovery). Transport-free.
- `src/core/sessions/` — which agent-side sessions to adopt and when a cached
  transcript has fallen behind the agent.
- `src/agentDriver.ts` — one ACP connection per agent per window, with every
  chat multiplexing its own session over it.
- `src/vscode/adapters/` — thin adapters binding `core` ports to real
  implementations (`ws`, clock, logger, output channel, secret storage).
- `src/web/` — the browser-hosted client and relay (`just web`). Serves the same
  webview assets over localhost and binds their host side to the same core
  modules. See [browser-client.md](browser-client.md).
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

- **Every pipeline** builds and packages `patapsco-remote.vsix`.
- **`main`** additionally publishes the `.vsix` to Harbor as an OCI artifact
  under `patapsco.ai-libs/patapsco-remote`, which is what `scripts/install.sh`
  pulls from.
- **Tags** enable two manual jobs, `publish:vscode-marketplace` and
  `publish:open-vsx`.

Marketplace publishing needs the CI/CD variables `VSCE_PAT` (Azure DevOps PAT
for the `PatapscoAI` publisher, Marketplace > Manage scope) and `OVSX_PAT` (Open
VSX token). Both should be masked and protected.

Open VSX additionally requires the namespace to exist — a one-time step before
the first publish:

```bash
bunx ovsx create-namespace PatapscoAI --pat "$OVSX_PAT"
```
