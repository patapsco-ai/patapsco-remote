# The zip-ties client as the extension's backend

Everything that talks to zip-ties runs in `zip-ties-client host`, a plain process that keeps running while the window
sleeps. The extension keeps its UI (chat panel, tree, settings, sign-in) and VS Code's own surfaces (consent modals,
unsaved buffers, diffs, terminals); the host keeps the servers, chats, sockets and the folder an agent works in.
There is no other path: when the host cannot start, the zip-ties surfaces say why and **Start zip-ties-client
Again** retries.

## Where the host runs

The host runs where the folder is, so an agent's commands get that machine's toolchain:

| Window | Host | Started by |
|---|---|---|
| Local folder | this computer | the UI extension |
| Dev container, SSH, WSL | the remote | the workspace extension |

Each platform VSIX (`vsce --target`: `darwin-arm64 darwin-x64 linux-arm64 linux-x64 alpine-arm64 alpine-x64
win32-x64`; Alpine shares the static Linux builds) carries its own platform's binary and `bin/manifest.json`:
`{version, channel, registry, repository, tag, files: {"<os>-<arch>": sha256}}` for all five builds, pinned to an
immutable tag (`0.1.0-g<sha>`, never `latest`). Whatever a machine runs is checked against a manifest's sha256 first.

On this computer the binary comes from, in order: `patapscoRemote.backend.path` (used as is); the VSIX's own;
`patapscoRemote.backend.directory`, an offline drop laid out `<os>-<arch>/zip-ties-client[.exe]`; the cache in
`globalStorage/bin/<tag>/<os>-<arch>/`; an OCI pull of the manifest's tag (index → the `<os>/<arch>` manifest → its
`zip-ties-client-<os>-<arch>.tar.gz` layer, every digest checked; anonymous, or **Set Registry Credentials for
zip-ties-client**; `patapscoRemote.backend.registry` names a mirror).

A remote (dev container, SSH, WSL) is not given a second binary in the VSIX. It uses, in order: a binary bundled with
a build of this extension installed in the remote itself (a platform `remote-workspace-<target>.vsix`, checked by that
build's own manifest); its cache; the bytes this computer has for the remote's platform, pulled and cached here once
and copied over (`patapscoRemote.ui.hostBinary`); a pull from the remote itself. When none works, the error's **How to
Install It** opens what to fetch, how, and the two places to put it.

| Channel | Registry | Published by |
|---|---|---|
| `dev` | `harbor.tools.basedweights.com/patapsco.ai-bins-snapshots/zip-ties-client` | branch and MR pipelines |
| `internal` | `harbor.tools.basedweights.com/patapsco.ai-bins/zip-ties-client` | zip-ties-client's default branch |
| `prod` | `ghcr.io/patapsco-ai/bins/zip-ties-client` | zip-ties-client releases |

The host listens on `127.0.0.1:0` and writes `<config>/zip-ties/host.json` (`{pid, version, port, token}`, 0600)
once listening. A launcher reuses a host that answers `hello` with the same version, else starts
`zip-ties-client host` detached and waits for a new `host.json`. A remote host is started by the
workspace extension, which the UI extension installs there from the VSIX it carries
([workspace-extension.md](workspace-extension.md)), and reached through `vscode.env.asExternalUri`, which VS Code
forwards to the UI machine. The host exits after `--idle` (3 h) with no
window connected.

## Wire

WebSocket `ws://127.0.0.1:<port>/host`, text frames, JSON-RPC 2.0 both ways. The first request is `hello`; any other
first frame, or a wrong token, closes the socket with 4401.

### Extension → host

| Method | Params → result |
|---|---|
| `hello` | `{token, window, client: {name, version}, folders: [{path, name}], remote?: {name, hostname}, state?: {openTabs, lastViewed}}` → `{version, pid}` |
| `servers/set` | `{servers: [{url, host, id, token, scheme, insecure?, caPem?, ztPath?, agent?}]}` → `{}`; replaces the list |
| `servers/status` | `{url?}` → `[{url, host, state, reason?, via?, me?}]`; `state` as `reachZipTies`: `direct embedded broken absent off no-credential` |
| `api/request` | `{server, method, path, query?, body?, bodyB64?, binary?}` → `{status, body?, b64?, contentType?}`; `path` is under the discovered API prefix (`/deployments`) |
| `feed/subscribe` | `{server, topic}` → `{sub}`; then `feed/snapshot {sub, items}` |
| `feed/unsubscribe` | `{sub}` |
| `socket/open` | `{server, path}` → `{sub}`; a ticketed socket relayed both ways: `socket/send {sub, text?, b64?, close?}`, `socket/data {sub, text?, b64?}`, `socket/closed {sub, code, reason}` |
| `chat/attach` | `{panel}`: the host sends that panel `chat/out {panel, out}`, where `out` is a `FeedOut` (`state` / `patch`, docs/chat-wire.md) |
| `chat/message` | `{panel, msg}`: what the chat webview posted, verbatim (`resync` included) |
| `chat/detach` | `{panel}` |
| `chat/command` | `{op: open-thread\|new-chat\|open-chat, server, deployment, sessionId?}`: the tree's actions |
| `ports/list` · `ports/open` · `ports/close` · `ports/unshare` · `ports/forwards` | a shared app opened on this computer; the wire is zip-ties-client's docs/shared-apps.md |
| `policy/set` | `{permissionPolicy, editorAccess: full\|read\|off, acpCwd?, shared: {agentKey: bool}, detached: [agentKey], consent: ConsentPolicy}`; sharing is on for an agent unless `detached` names it (`shared` lists the agents the servers listed) |

### Host → extension

| Method | Params → result |
|---|---|
| `ui/permission` | `{agent, title, options: [{optionId, name, kind}], delegation?: {role?, worker?, tools?}}` → `{optionId: string \| null}` |
| `ui/consent` | `{agentKey, agent?, sessionId, request: ConsentRequest}` → `ConsentAnswer`; only when `policy/set` does not already allow it; unanswered in 5 min is a denial |
| `ui/confirm` | `{message, action, detail?}` → `{ok}` |
| `ui/openText` | `{content, language}` |
| `ui/openExternal` | `{url}`: a shared app opened here (`http://127.0.0.1:<port>/`, nothing else is opened) |
| `ports/forwards` | `{forwards, change}`: a shared app started or stopped forwarding here; the tree's Shared apps redraw |
| `ui/open` | `{surface: artifacts\|terminal, server, host, sessionId, title}` |
| `ui/workspace` | `{action: reload}` |
| `ui/reveal` | `{}`: bring the chat forward (a question arrived) |
| `ui/state` | `{openTabs, lastViewed}`: persist; handed back in the next `hello` |
| `ui/notify` | `{level: error\|warning, message}`: what the extension showed with `showErrorMessage` / `showWarningMessage` |
| `ui/readOpen` | `{path}` → `{text: string \| null}`: an open editor's unsaved text; `null` reads the disk |
| `ui/setBypass` | `{scope: agent\|session, id, on}`: the panel's Ask list; a new `policy/set` follows |
| `ui/setShared` | `{agentKey, on}`: the panel's share switch; a new `policy/set` follows |

`window` is the workspace's identity (its folder URIs, or VS Code's session id when it has none), so a reload finds
its chats still open. A window's chats, tabs and selection are its own; servers, discovery and feeds are shared.

## Chat

The chat engine is the host's (`src/host/chat/` in zip-ties-client): sessions, replay, the queue, permissions,
questions, the clients roster and reconnects. A panel's `state` and the `patch` wire are what `assets/chat/` reads
(docs/chat-wire.md). What only VS Code can do comes back as `ui/*`: Delete's confirmation, Open full output, the
artifacts and terminal surfaces, a shared app opened in the browser, the consent modal (`Allow once`, `Allow this session`, `Always…`, `Bypass
permissions`, `Show diff…`).

A tool call whose output names `zt-port:prt_…` (zip-ties plan 91) gets a card under it: the panel posts `{type:
"port", op: info|open|close|unshare, id}`, the host answers `{type: "portCard", id, card: {name, port, url?, closed?,
error?}}`. Open forwards it to 127.0.0.1, notes the address in the chat and sends `ui/openExternal`.

A chat whose window shares its folder advertises `fs`, `terminal`, `zip-ties/fs.sendFile`, `zip-ties/host` and
egress, and serves them in the host: files under the window's folders only, commands as process groups (killed with
SIGTERM, then SIGKILL after 2 s), 32 finished jobs kept, egress through a loopback CONNECT proxy per session. Every
action is checked against `policy/set` first and only then asked over `ui/consent`. Lending the folder to a huddle
(zip-ties 22 §22) is not in the host yet.

## Packaging

`just bins oci <dir> <tag> <channel>` pulls the five builds of a tag into a drop folder (also what
`patapscoRemote.backend.directory` reads). `just package-target <target> <dir>` packages one platform VSIX carrying
only its binary, and for Linux and Alpine a `remote-workspace-<target>.vsix` with it, to install in a remote;
`just package-all <dir>` does every target, and `just package-dev <zip-ties-client sha>` does all of it for a snapshot
build. CI embeds the release in `zip-ties-client.release` from ghcr on the default branch and tags, and the snapshot in
`zip-ties-client.tag` on branches and merge requests (`$ZTC_TAG` overrides either; a pin may name its channel,
`internal:<tag>` for a zip-ties-client main build); a private ghcr package needs
`GHCR_PULL_AUTH` (`user:token`) set in CI. It publishes the files laid out `target/dist/<os>/<arch>/`.
