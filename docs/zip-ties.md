# zip-ties

Agent chat is zip-ties. A server is one of two shapes, and the extension is not
told which — it asks:

- **A zip-ties gateway**, directly, with a zip-ties access token.
- **Through the platform**, where the platform's `zip-ties` module serves
  zip-ties under `/zip-ties` with the caller's identity.

On first contact the extension fetches `GET /api/v1/discovery`, then
`GET /zip-ties/api/v1/discovery`. The document names the API prefix and the
authorize / redeem / consent paths (`service: zip-ties`; `hosted_by` marks the
platform shape). Every request after that is the same against that prefix.

Dev pods and agent workspaces still come from the platform where it has them.
A zip-ties server is not a place to author agents; it is a working surface for
the agents, chats, groups and collaborations that already exist there.

## Setup

### Login

1. Settings → **Sign in with a URL**: the platform's address or a zip-ties
   one (a `/zip-ties` path is fine: discovery resolves from where its document
   is served). Choose **All my agents, now and later** or **Choose agents in the
   browser** (`scope=all|agents` on the grant page).
2. The browser opens the server's grant page. Approve the request; a zip-ties
   page lets you limit the grant to some agents (`deployment_ids`), a platform
   grant reaches all of yours. The page hands a single-use code back to a
   loopback listener.
3. The extension redeems it for a token, stores it for that host and asks
   `GET <api>/whoami` to show the principal. **Test** repeats the probe.

A direct zip-ties gateway and a platform that hosts zip-ties run the same flow:
only the discovered paths differ, never the instructions.

The grant page opens in your browser at the server's own address, with your
session there and the certificate exception your browser already keeps. A
server this computer does not trust is shown to you before signing in: who the
certificate is issued to and by, its expiry and SHA-256 fingerprint. **Trust it
and sign in** saves what the server presented (extension storage, or
`<config-root>/certs` for the relay) as that server's CA, so verification stays
on and a different certificate later is refused; each server's **Trust its
certificate…** does the same after a rotation. Skipping verification stays a
per-server switch.

A loopback proxy for the grant page (`browserProxy`) remains for a browser
that cannot open the server at all; it refuses socket upgrades at once and
streams event streams, so the app it serves cannot hold the browser's
connections.

### A credential you minted

Mint one in the zip-ties app: **Settings → Access tokens**, or
`POST /api/v1/access-tokens`. Add it as a server with that id and token, or in a
seeded credentials file:

```
https://me:zt_xxx@zipties.example.test
https://me:zt_xxx@apps.example.test/zt   # served under /zt
```

A path on the credential URL is the zip-ties prefix. `zipties=` overrides it,
and the settings view's zip-ties path does the same:

```
https://me:zt_xxx@apps.example.test zipties=/zt
https://me:pat_xxx@platform.example.test zipties=off   # no zip-ties on this host
```

zip-ties sees whoever the platform says you are: the module mints a short-lived
JWT for your platform identity (zip-ties plan 37), and zip-ties maps your
platform roles to its own. **Test** shows that principal.

TLS is per host as for the platform: a CA path or the insecure switch applies
to the zip-ties server the same way.

### Sockets

Every socket presents a one-time ticket: `POST <base>/api/v1/ws/ticket`, then
`WS <base>/…?ticket=…`, where `<base>` is the gateway or the platform's
`/zip-ties`. Through the platform the upgrade also carries the platform
credential (`Authorization`, `X-PatapscoAI-Token`); the module checks it, drops
it and forwards the ticket. A credential never rides a URL.

A socket lives as long as the credential behind its ticket. Through the platform
that is the module's five-minute identity, so zip-ties asks a minute ahead
(`{"type": "credential"}` on the feed, `_zipties/credential` on a chat) and the
extension presents a fresh ticket on the open socket (`{"type": "refresh"}`,
`_zipties/refresh {ticket}`) instead of reconnecting.

## What the tree shows

A zip-ties gateway of its own has four categories, and none of the platform's.
Behind the platform the tree also keeps Dev Pods and Agent Workspaces:

| Category | Source | Action |
| --- | --- | --- |
| Agents | `GET /api/v1/deployments` | click: the Main thread · **+**: a new chat |
| Chats | `GET /api/v1/sessions-with-meta`, root sessions of purpose `chat` or `thread` | click: reopen it |
| Groups | `GET /api/v1/groups`, rooms with one person | click: the room view |
| Collaborations | rooms of several people, and `GET /api/v1/collabs` requests with their state | click: the room it led to |

A separate **Projects** view lists shared projects and repositories for
reading (below).

The listing is fetched once and then kept live from the feed WebSocket:
a ticketed `WS /api/v1/ws` with `subscribe`
frames for `deployments`, `sessions`, `groups`, `collabs`. Every snapshot the
feed pushes replaces that category; the poll never overwrites a topic the
feed has streamed. One feed socket per server is shared by the tree, the chat
dock and any room view, pinged every 30s (the gateway drops a silent socket at
90s), and reconnects with backoff.

## Chat

A zip-ties agent appears in the chat dock. Underneath: **one socket is one session**. A new chat opens
`WS /api/v1/deployments/{id}/acp` and sends `initialize` then `session/new`;
the `sessionId` that comes back is the zip-ties session id. Reopening a
listed chat opens `WS /api/v1/sessions/{id}/acp`, which resumes a closed or
interrupted session too. Nothing is multiplexed and nothing is cached on disk:
the gateway holds the transcript, so the local session store is not used for
zip-ties agents. Several windows (this editor, a browser tab, a phone) can be
attached to one chat at once; see below.

The first frame on any socket is `_zipties/session {sessionId, resumed}`. What
follows depends on `resumed`:

- `false`: the client handshakes as usual (the gateway may answer from a warm
  pool).
- `true`: `_zipties/replay {seq, direction, ts, message}` frames carry the
  transcript, ended by `_zipties/replay_done`. `foldReplay`
  (`src/core/zipties/replay.ts`) folds them into user/assistant messages: a
  north `session/prompt` is a user turn, `session/update`s stream into the
  assistant turn through the same folder the live path uses, a reply to the
  prompt's id ends it. The greeting carries `protocolVersion` and
  `agentCapabilities`, so no `initialize` is sent again. A prompt with no reply
  yet means the turn is still running, and the chat streams into it.

The other gateway frames:

| Frame | Rendered as |
| --- | --- |
| `_zipties/injected {message}` | a user bubble marked **delivered** (a message another agent, a channel or a schedule put into the session), and a streaming reply |
| `_zipties/injected {message, origin: "client"}` | your own message, typed in another window: a plain user bubble, and the turn runs here too |
| a reply to an id this client never sent (`zt-…`) | that turn ended; a stop reason other than `end_turn` is noted |
| `_zipties/policy {outcome, summary, rule, by}` | a quiet line where it happened: stopped, needs your permission, allowed… (zip-ties plan 51); replayed `internal` rows render the same |
| `_zipties/restarted {loaded, reason}` | a notice: the agent was restarted under this chat, with or without its memory |
| `_zipties/editor {state, role, verbs, reason…}` | a banner with **Revoke** (`POST /api/v1/sessions/{id}/editor/revoke`) while a sub-agent holds the editor |
| `_zipties/resolved {toolCallId, requestId, by}` | another window answered a permission request or a question first: this window's open prompt is dropped unanswered, and a notice says so |
| `_zipties/clients {event, clients[]}` | the roster of attached windows changed (`id`, `name`, `workspace`, `person`, `capabilities`); kept on the chat state |
| `_zipties/auto_approved` | a notice |

Close codes decide what happens next. `4401`/`4403`/`4404`/`4409`, and a
`1000` whose reason says the session ended (`south_closed`, `closed`,
`detached_ttl`, `purged`, `trashed`) make the chat read-only with the reason;
`superseded` means it was opened elsewhere and is never reattached. `4503` and
a dropped network reattach the same session with backoff, at most 12 times; the
budget refills only after a connection has held for 30 s, so two clients that
keep evicting each other give up instead of looping. A close without a code
(1005/1006, which is all the platform's proxy passes on today) first asks
`GET /api/v1/sessions/{id}`: a closed, failed, trashed, missing or refused
session ends the chat read-only instead of reattaching.

## Several windows on one chat

A gateway with multi-attach (zip-ties `fix/multi-attach`) keeps every client
attached: each gets the replay, live updates go to all, answers to a client's
own requests only to it. The greeting's `clientId` says which roster entry is
this window; the chat lists every window under its header (app, folder, person),
and the tree and chat lists say where each chat is open from the session's
`meta.clients`. This window introduces itself as `clientInfo.name:
"vscode"` (with `title: "Patapsco Remote"`), so the gateway labels it **VS
Code** in the agent's preamble and in `_zipties/clients`; every window keeps
that roster. In the extension:

- A message you send in another window arrives as `_zipties/injected` with
  `origin: "client"`: shown as yours, and this window streams that turn until
  it ends (the reply under an id this window never sent).
- A permission question goes to every window; the first answer counts. The
  others get `_zipties/resolved` and drop theirs. The same holds for an agent's
  form question (`elicitation/create`), which this window shows as one input per
  field.
- Editor requests (`fs/*`, `terminal/*`) go to the window that offered them
  at `initialize`: the latest one that did.

An older gateway closes the previous client with `superseded`; that chat goes
read-only and stays so until you reopen it.

Replayed `session/request_permission` requests nobody answered are asked again
on attach and answered with their original id.

Nothing is created until you send. Clicking an agent selects it: an empty
composer with its recent chats under it (the Main thread is in the agent's
menu, since opening it creates one). Opening a chat reads its transcript over
REST (`GET /sessions/{id}/transcript`); a live one attaches, a closed one
resumes on your first send. **New chat** opens its socket on the first send;
trash and rename go through the REST API. Slash commands come from
`available_commands_update` as on the platform.

What the agent accepts is read on every attach, again after
`_zipties/restarted`: `initialize` on the open socket. Other ACP clients keep their first answer for the whole session.
The attach button follows `promptCapabilities.image`.

Turns render as the zip-ties app renders them: two or more tool calls and
thoughts in a row fold into one **Worked · N tool calls** row (spinning while
live) until the agent speaks, following zip-ties' `work_groups` switch from
`whoami`. Prompt blocks addressed to the agent only are not shown as yours,
gateway notices (`_meta["zip-ties/notices"]`) are one quiet line, and a message
from another window or person carries its byline (`zip-ties/client`,
`zip-ties/from`).

## Artifacts

The toolbar's files button lists a conversation's artifacts
(`GET /api/v1/sessions/{id}/artifacts`) and previews the selected one:
HTML in a sandboxed iframe (its own document never runs on this origin), SVG
and images in an `<img>`, audio/video in native players, text in a `<pre>`.
Model and archive kinds offer **Save…** instead; **Delete** removes the artifact
for the whole conversation. A room's Files tab opens one artifact directly by
id. The same content route is used, so no preview path bypasses the gateway's
access check.

## Agent terminal

The terminal button opens the agent's own shell through the path the web UI's
Computer tab uses: `WS /api/v1/sessions/{id}/terminal` with a one-time ticket,
binary frames as terminal bytes and text frames as pty-bridge control
(`{"type":"resize",…}` in, `exit` out, a first `{"type":"ready"}`). It is a VS
Code `Pseudoterminal`, so resize, Ctrl+C and scrollback behave as usual. The
gateway authorizes it exactly as for the app: the `terminal` switch, the
workspace window, the action, and ownership of both chat and agent.

## Projects

**Projects** in the activity bar lists `GET /api/v1/projects`, then a project's
repositories, branches (`/repos/{repo}/branches`), and the tree at a branch
(`/tree?ref=&path=`). Clicking a file opens it through a read-only
`zt-project:` file-system provider (`/raw?ref=&path=`), so VS Code's editor,
search and breadcrumbs work; writes are refused. A project or repository the
account cannot reach never appears; with the projects switch off the view is
empty.

## Editor delegation

zip-ties lets an orchestrator borrow this editor for a sub-agent
(`docs/plans/16` in the zip-ties repo). The ask arrives as an ordinary
`session/request_permission` whose `toolCall.rawInput.delegate` is `"editor"`.
It is **always** put to the user in a modal naming the role, the worker session
and the tools, regardless of `chat.acpPermissionPolicy` — `allow_once` never
covers it, and `deny` does not swallow it either.

After an allow, the sub-agent's `fs/read_text_file`, `fs/write_text_file` and
`terminal/*` requests arrive on the root session with gateway-minted ids
(`zt-north-…`), exactly like the agent's own. The existing local-access
handlers serve them, behind the same per-capability prompts and workspace
bounds (`src/core/acp/delegation.test.ts` proves the sequence). What this
window advertises at `initialize` — and so what a lease can hand over — is
still `chat.editorAccess`.

## Groups and collaborations

The room view shows the members (handle, agent, and whose agent it is in a
collaboration), **Main** and the room's threads as tabs, and the log: humans
right-aligned, members with their tool summaries and a collapsed thinking
trace, turns in progress dashed, and permission and question cards answered in
place (`POST /api/v1/groups/{id}/permissions/{key}` with `{option_id}` or
`{answer: {action, content}}`). **+ Thread** creates a thread, **Stop all**
cuts every member's turn (the room pauses), and **Release** lets agents read
messages held for them now. The **Files** tab lists one folder per member with
what its seat published, following `group.<id>.files`; **Open** shows the
artifact. The log comes from `GET /api/v1/groups/{id}/messages` and then from
the `group.<id>` feed topic; posting is
`POST /api/v1/groups/{id}/messages` (`@handle` addresses an agent, as in the
app).

Collaboration requests are listed with their state (pending, approved, denied)
and the agent offered; one that led to a room opens it. Creating, approving
and denying requests, and adding or removing members, stay in the zip-ties app.

## What the platform still has to do

Checked against `patapsco-ai-platform` `feature/zip-ties-embed` (798a445d) and
`aictl` main (b088c96), 2026-10-24:

- **Pass close codes through.** aictl's `wsproxy` ends a relayed socket with a
  bare TCP close (`internal/core/wsproxy/session.go`: `pumpUpstream` calls
  `s.Close()` on the upstream's close frame, and `Close()` does
  `downstream.Close()` without writing one), so every zip-ties close (4401,
  4404, 4409, 4503, `1000 closed`, `superseded`) arrives as 1006. The extension
  copes (above); other clients behind the platform see a network drop and
  reconnect. Fix: on a `*websocket.CloseError` from either side, write the same
  code and text to the other before closing.
- **Turn on `zip-ties/agents`** (`config/components/modules/zip-ties.yaml`,
  `default: false`). Until then the module answers 404 at both discovery paths
  and the server lists no agents.
- **Ship an aictl with #150** (b088c96: `url`, `ready_check: tcp`, `headers` on
  `host_start_ws_proxy`). The module already asks for them
  (`modules/zip-ties/proxy.go`, `ReadyCheck: "tcp"`, `HoldTimeout: 2`); an
  older aictl cannot dial a URL, and its websocket readiness dial would spend
  the ticket (every socket 4401).

## Testing against a real gateway

`just zt-live [python]` runs `src/zipties/live.test.ts`: it starts a zip-ties
gateway from a checkout (`test/zipties/gateway.py`: temp data dir, API keys,
the echo agent, a fake LLM upstream, the platform's JWT trusted) and a stand-in
for the platform's module in front of it (`/zip-ties` prefix, platform token in,
minted identity upstream, sockets keep only the ticket). It lists agents, keeps
them live over the feed, chats, reattaches with replay, does both through the
stand-in, puts two windows on one chat (shared turns and first-answer
permissions on a multi-attach gateway; read-only without a loop on an older
one), and checks a proxy that drops close codes: a lost socket reattaches, an
ended session does not. `python` is the checkout's interpreter (default
`$ZT_PYTHON`, else `/opt/venv/bin/python`).

For a real server (a dev gateway, or a platform in front of one):

```bash
ZT_LIVE_SERVER=http://127.0.0.1:8400 \
ZT_LIVE_TOKEN=zt_api_… ZT_LIVE_AGENT=dep_… \
  npx vitest run src/zipties/real-live.test.ts
```

It discovers the server, lists agents, follows the deployments feed, prompts a
real agent, and replays the chat on reattach. A server whose deployed build
predates discovery can be reached by naming the API explicitly
(`ZT_LIVE_API=/zip-ties/api/v1 ZT_LIVE_VIA=platform`); `ZT_LIVE_INSECURE=1`
trusts a staging/self-signed certificate. Both tests skip without their env.

`src/zipties/platform-signin.live.test.ts` signs in to a real platform the way
Settings does (URL, browser consent driven by Playwright) with
`ZT_PLATFORM_URL`, `ZT_PLATFORM_USER`, `ZT_PLATFORM_PASS`; `ZT_PLATFORM_SOAK=1`
then holds the feed open past the platform's identity lifetime and fails on a
drop, and `ZT_PLATFORM_CHAT=1` asks every ready agent for a one-word answer
(a session only on the send, none on reopening; it spends tokens).

`just ui-zt [python]` drives the relay against the same local gateway in
Chromium: picking the agent creates nothing, a run of tool calls folds, the chat
comes back from the recent list without creating another.

## Not done here

- No agent creation, deployment editing, files, automation or project editing:
  the app owns those; this extension reads projects.
- The browser relay has no editor or terminal surface of its own; it chats
  through zip-ties with the same agents and grants.
- An agent workspace opened as a remote window lists the server's zip-ties
  deployments, not a per-workspace agent list.
- Creating, approving and denying collaboration requests, and adding or
  removing room members, is in the app.
- A chat that is streaming when you switch away keeps its socket until the
  turn ends; a chat you switch away from at rest is closed and reattached (with
  a replay) when you return.
