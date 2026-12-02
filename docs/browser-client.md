# Browser client and relay

The same UI as the extension, served over localhost. It exists to shorten the
loop: a change is one restart away from being exercised against a real agent,
instead of bundle → package → install → reload-window.

```bash
just web                      # bundle + run on http://127.0.0.1:7420
just web --port 8080          # a different port
npm run web                   # same thing without just
```

Open the printed URL. Two tabs: **Agents & Chat** and **Config**.

## What is actually shared

Not a reimplementation — the same files:

- The chat app is `assets/chat/chat.js`, unmodified, the extension's webview.
- The config panel is rendered by `src/settingsHtml.ts`, the extension's
  template.
- The chat runs in the same `zip-ties-client host` the extension uses
  ([zip-ties-client-backend.md](zip-ties-client-backend.md)): each browser tab
  is a panel of it, under the window `web-relay`. The relay starts or reuses the
  host with `--host-bin`, else `$ZTC_BIN`, else the binary `bin/manifest.json`
  pins (cached under `<config-root>/bin`, or pulled), and hands it the
  credentials from its store whenever they change.
- The settings panel is the same `src/settingsHtml.ts` and credential store.

The only new code is host glue: `src/web/`.

## How the webview runs in a browser

A webview reaches its host through exactly three calls — `postMessage`,
`getState`, `setState` — plus a `message` event on `window`.
`assets/web/bridge.js` implements that trio against a WebSocket, so
`acquireVsCodeApi()` resolves and the UI cannot tell the difference.

Each surface is its own document in its own frame (`/ui/chat`, `/ui/settings`)
with its own socket, so each keeps its own CSP. `assets/web/theme.css` supplies
the `--vscode-*` variables the ported CSS reads, in light and dark.

The socket reconnects with backoff; reconnecting re-sends `ready`, and the host
answers with a full snapshot. A dropped connection costs a repaint, not the
conversation.

## Storage

| | Extension | Relay |
| --- | --- | --- |
| Settings | VS Code user settings | `<config-root>/web-settings.json` |
| Credentials | OS keychain via `SecretStorage` | `<config-root>/credentials.json`, mode 0600 |
| Transcripts | the zip-ties gateway | the zip-ties gateway |

`<config-root>` is `$XDG_CONFIG_HOME/patapsco-ai` (`--config-root` overrides).
Neither host keeps a transcript: the gateway holds the conversation, so one
started in the extension continues in the browser and back.

Both hosts sit behind the same `CredentialStore` over a two-method
`SecretBackend`, so every rule about dedup, per-host TLS inheritance and
URL-line parsing lives in one place.

### Rotating a token

Edit the token in the seed file and restart the relay. The file is declarative,
so a changed token on a line already in the store is applied on the next read —
as is a changed scheme. Both are logged.

Dedup is on host + token id, which is why this needs saying: an *append* (the
Config tab's paste box) would skip a line whose host and id already exist, so
rotation goes through the seed file or the panel's edit action, not through
import.

### Declaring credentials in a file

The config panel writes `credentials.json`, but a plain-text file is also read on
**every** start and applied to it:

```
# $PATAPSCO_CREDENTIALS_FILE, or <config-root>/credentials

https://tok_GU4PbFb1KwmdCd1r:pat_xxx@platform.example.test
https://tok_abc:pat_xyz@lab.example.test              insecure
https://tok_def:pat_uvw@internal.example.test         ca=/etc/ssl/corp-ca.pem
```

The URL is the form the platform hands out and the panel's paste box accepts.
The optional trailing flags carry the per-server TLS decision:

| Flag | Effect |
| --- | --- |
| `insecure` / `insecure=true` | Skip TLS verification for this server. |
| `insecure=false` | Put verification back on — how the file *removes* the exception. |
| `ca=<path>` | Trust this CA: a PEM file, or a directory of `.pem`/`.crt`. |

`insecure` overrides `ca` at request time. An unrecognised flag is logged with
its line number and the credential is kept — losing a whole server over a typo'd
option is worse than ignoring the option.

Reading the file every start means new lines are **added** and the TLS settings
of lines already present are **updated**, so keeping it around declares
credentials rather than importing them once. That matters for exactly the case
it was built for: against a self-signed platform, the panel that would let you
tick the box cannot load its own state until the server is reachable, so the
file has to be able to say so first.

## Binding and the token

Loopback by default. Everything the relay can reach is reachable with the
platform credentials it holds, so exposing it on a routable interface hands
those out. `--host` on a non-loopback address therefore requires a token, and
generates one if you did not pass `--token`.

The token is accepted as `?token=`, as `X-Patapsco-Web-Token`, or as the cookie
the first URL sets — so it only has to appear once, in the URL you open.

One token gates both surfaces: anyone who can chat can also open the settings
surface and read the stored credentials, so a non-loopback bind shares full
trust with everyone holding the URL.

## Troubleshooting a conversation

The agent owns the conversation, so what it remembers is its own business. Run
the host with `ZIP_TIES_CLIENT_LOG=debug` and read the ACP traffic: `initialize`
reports what the agent offers, and `session/load` replays what it actually
holds.

## What the browser cannot do

- **Connect a VS Code window.** The workspace-connect actions are hidden rather
  than shown broken.
- **Native quick picks.** The extension's agent switcher becomes a refresh; the
  agent list is already on screen. ACP permission prompts and the host's
  other questions for an editor (consent, confirmations, Open full output) have
  no browser surface yet: permissions are refused, deletes are not confirmed,
  and the rest is skipped.
- **Resolve remote authorities.** Dev-pod and workspace connection is
  extension-only; the relay is the agent surfaces plus config.

The relay chats through zip-ties exactly as the extension does; the server's
agents, chats and grants are the same. It shares no folder (`editorAccess: off`)
and has no terminal of its own.
