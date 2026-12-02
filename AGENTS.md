# Agent Instructions for patapsco-remote

This is the client side of the Patapsco AI Platform: a VS Code extension that
connects to dev pods, agent workspaces and deployed agents, plus a browser-hosted
relay that serves the same UI over localhost. The platform BFF it talks to is a
sibling repo, checked out at `ext/patapsco-ai-platform` (gitignored) — the wire
contracts here are only meaningful against it.

Read this file before doing anything non-trivial.

## **CRITICAL: Comments must earn their keep. So must prose.**

**This is the single most common thing reviewers push back on.** Read it before
you write a comment, a doc, or an MR description.

The failure is always the same shape: an agent writes four lines of code and
thirty lines of explanation around it. That is not thorough. It is noise, and it
buries the real constraints. This repo has been through it: one change carried
**821 prose comment lines against 5,951 lines of code** and every one of them was
deleted, because the reasoning already lived in `docs/` and the comments were
restating the next line.

**The test for a comment: would leaving it out let someone break something?**
If not, delete it. Not shorten. Delete.

A comment earns its place only when it names a constraint invisible at the call
site and expensive to rediscover. The survivors of that deletion pass are the
calibration — all of them one or two lines:

- `sent` is byte-for-byte what the model was shown; re-deriving it discards the
  KV cache.
- Tool-call accumulators key on `(round, index)`, because a server-side loop
  restarts `index` at 0 each round.
- The relay must add `connect-src` to the settings CSP, or the panel renders and
  silently never receives state.

Each names something a future edit would otherwise break. Nothing else did.

What never earns its place:

- Restating what the next line says. If the call is `toolResultText(call)`, do not
  write "the text of the tool's result".
- Naming the block. A group of `--vscode-*` variables does not need a comment
  saying these are the theme variables.
- Background, history, rationale, or measurements. Why an upstream behaves a
  certain way, what was tried and rejected, a table of trial results. That goes
  in `docs/`, and the code gets at most a bare pointer to the file.
- Anything conversational, or addressed at a reviewer.
- More than two lines. If two lines cannot carry it, it is not a comment; write
  it in `docs/` and point at it.

### Run `just comments` before asking for review

**A change is not ready for human review until `just comments` passes.**

```bash
just comments                  # this change (staged + unstaged) vs HEAD
just comments --show           # print every prose line it counted
just comments --base main      # a whole branch
just comments --all            # repo baseline
```

It scores prose against code and fails over 5%, with a floor of 8 lines so a
small change carrying one real constraint is not failed by arithmetic. Build
tags, JSDoc `@param`, eslint directives and the `just --list` help above a recipe
are exempt, so the number is explanation only. Docs are reported separately and
never scored.

When it fails, **delete rather than shorten**, and delete whole comments before
trimming the ones that name a real constraint. Compressing five padding lines
into three still leaves three lines of padding.

**The same applies to prose for humans.** Do not pad docs. `docs/` is where
reasoning, measurements and captured wire traces belong — that is why the code
can stay bare — but a doc still earns its length. An MR description is two
paragraphs and one list at most.

## Architecture

Hexagonal, and the boundary is enforced:

- `src/core/**` — pure logic, no host dependencies. Credential storage, consent
  policy, tunnel orchestration, the zip-ties-client host's wire. `npm run check:boundary` fails if it imports `vscode` or a
  concrete transport; reach side effects through a port in `core/ports.ts`.
- `src/backend/**` — `zip-ties-client host`, which runs every chat, socket and
  shared folder (`docs/zip-ties-client-backend.md`); the extension only shows it.
- `src/vscode/adapters/**` — bind core ports to real implementations.
- `src/node/**` — Node adapters shared by both hosts (`ws` transports, file-backed
  session memory).
- `src/web/**` — the browser relay. Serves the extension's own webview assets and
  binds their host side to the same core modules.
- `src/api.ts` — the platform BFF client. All HTTP goes through
  `BaseApiClient.fetch` so per-server TLS applies in one place.

Two hosts run the same core, so anything host-agnostic belongs in `core` and not
in one of them. Chat transcripts are the zip-ties gateway's, and the chat engine
is zip-ties-client's (`src/host/chat/` there), not this client's.

## Conventions that cost an iteration if skipped

- `src/settingsHtml.ts` is one template literal. **Escapes inside it must be
  doubled** (`\\n`, not `\n`) or TypeScript consumes them and emits a character
  that breaks the inline script. `settingsHtml.test.ts` guards both.
- The webview assets in `assets/chat/` are shared verbatim by the extension and
  the relay. They reach their host through `postMessage`/`getState`/`setState`
  only; the relay implements that trio over a WebSocket in `assets/web/bridge.js`.
  Do not fork them.
- Tests avoid committed certificates and secrets. TLS behaviour needing a real
  handshake is verified against locally generated certs during development.

## Before review

```bash
npm run typecheck && npm run lint && npm test && just comments
```

Both bundles must build: `npm run bundle` (extension) and `npm run bundle:web`
(relay).

`just ui` drives both relay surfaces in a real Chromium. Run it after touching
`assets/web/`, `src/web/` or `settingsHtml.ts`: those surfaces render fine with a
dead host or a CSP that refuses their own styles, so `npm test` cannot see it.
