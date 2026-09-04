# ACP

ACP (Agent Client Protocol) is the only way this client talks to a deployed
agent. Three parts: how a connection is made, how sessions stay continuous
across machines, and how a pod-side agent reaches back into this one.

## Transports

The client speaks ACP over two transports. Both are JSON-RPC 2.0 and share
everything above `JsonRpcTransport` — the session stream folder, tool-call
correlation, permission prompts. Only the framing differs.

| | WebSocket | Streamable HTTP |
| --- | --- | --- |
| Framing | one JSON-RPC message per text frame | POST per message, SSE GET for the reply stream |
| Auth | bearer on the upstream query string | `Authorization: Bearer` |
| Fails at | the upgrade | per request |
| `session/load` resume | works | works against a conformant server (see below) |

Both come from `@agentclientprotocol/sdk` (`experimental/ws-client`,
`experimental/http-client`). `src/node/acpTransport.ts` is the only local code:
it adapts the SDK's `Stream` to `JsonRpcTransport`, injects per-server TLS, and
supplies a `ws` constructor because the browser one the SDK is typed against
ignores headers. Taking only those two entrypoints avoids the `zod` peer, which
the typed entrypoints require.

Selection is list-driven. A deployment declares `acp: {protocol_version, transports}`
and the declaration order is the preference order; `chat.acpTransport` overrides
it. A deployment declaring no transports is tried over WebSocket, which is what
every ACP-declaring deployment has served. A deployment declaring only
transports this client does not implement is not tried at all — that is
information, not absence of it — and the turn fails saying so.

### A declaration is not a reachable socket

`acp` on a `DeploymentInfo` means the manifest declares the block and its
`gated_by` field is truthy on the deployment. The BFF sets it from the resource,
not from a dial, so a deployment whose image never starts the bridge — a TUI
runtime is the common case — reports `acp` and then answers `502` at the
upgrade. `default/hermes-tui` is exactly that.

Chat capability keys off the declaration anyway, because probing every listed
agent to draw the picker would cost a 75s dial each. The reachability question
is answered where it is cheap: when a turn's dial fails with `AcpUnreachable`
and the agent has a pty, the client opens the terminal instead of leaving the
error in the chat box.

The pty is offered only to agents that are *not* chat-capable: on a chat agent
it is an unaudited shell on a pod whose intended surface is the protocol, and
the BFF serves that route to any holder of a deployment-scoped token — not
drawing the button is a UI choice, not an access control. Raised with the
platform side.

### Reattach over Streamable HTTP depends on the server

A session-scoped `GET` is what registers a session for routing, and the
reference implementation expects it **before** the reattach: its test suite
opens the session stream for an id the server has never seen, expects `200`,
and sends `Acp-Session-Id` on `session/load`. `@agentclientprotocol/sdk`
conforms — `sendMessage` awaits `openSessionSse` for any message whose params
carry a `sessionId` — and `acpTransport.test.ts` asserts that ordering so it
cannot regress.

Python `agent-client-protocol` 0.12.1 contradicts the reference on both halves:
`validate_stream` 404s a session-scoped `GET` for an unknown id, and it
registers a session only when a **response result** carries a `sessionId`,
which neither `LoadSessionResponse` nor `ResumeSessionResponse` does. Against a
stock 0.12.1 server every reattach therefore fails (`session/load` → 202, then
the session `GET` and the next prompt → 404). Its own Python client never
notices: it also omits the header and never opens the stream first, so the two
halves cancel out without ever looking wrong on the wire.

WebSocket is unaffected: it multiplexes one connection and never consults the
session registry. The platform's own adapter registers the session when the
session-scoped `GET` opens, so reattach works there over both transports; a stock
0.12.1 server elsewhere still fails. This matters more under ACP v2, which
removes `session/load` and makes `session/resume` the only way to reattach.

### Protocol versions

The client speaks both ACP v1 and the draft v2, and the agent chooses. At
`initialize` it advertises the highest it supports and sends both capability
spellings — v1's `clientCapabilities` and v2's `capabilities` plus the `info`
v2 requires. A v1 agent ignores the v2 fields and answers `1`; this is verified
against the reference Python server, which returns its own version regardless of
what was asked. `chat.acpProtocolVersion: "1"` pins the advertisement for an
agent that rejects the handshake outright.

What the negotiated version changes:

| | v1 | v2 |
| --- | --- | --- |
| Reattach | `session/load`, gated on the `loadSession` capability | `session/resume`, always available |
| Authenticate | `authenticate` | `auth/login` |
| Capabilities / info | `agentCapabilities`, `agentInfo` | `capabilities`, `info` |
| Tool call created | `tool_call`, then `tool_call_update` | `tool_call_update` only |
| Tool output | resent whole on each update | streamed via `tool_call_content_chunk` |
| Plan | `plan` with inline `entries` | `plan_update` nesting them under `plan` |
| Statuses | `pending`/`in_progress`/`completed`/`failed` | adds `cancelled`, `other` |

Update kinds are self-describing, so the stream folder handles both sets
unconditionally rather than switching on the negotiated version. Unknown kinds —
`state_update`, `terminal_update`, `terminal_output_chunk`, and v2's explicit
`other` — are ignored rather than treated as errors, which is what lets a v2
agent add updates without breaking this client.

v2 is `2.0.0-alpha` and no released agent SDK serves it: the Python SDK is
schema v1.19.0 / wire version 1. The v2 path is verified against a stub that
speaks only v2, so a regression to v1 assumptions fails rather than degrades.

### Stopping a turn

`session/cancel` is a notification; the agent then answers the original
`session/prompt` with `stopReason: cancelled`. hermes checks `is_running`
under a lock and cancel does not clear it, so a prompt sent before that answer
is treated as a correction to the live turn and echoed back as
`Redirected the active turn with your correction.` — never as a reply.

Both hosts therefore keep the turn `streaming` (the button reads *Stopping…*)
until the cancelled stop arrives. `AcpClient.prompt` gives the agent 10s
(`cancelGraceMs`) and then closes the connection so the next turn redials.

A turn belongs to the session it started in: new-chat while it streams leaves
its connection open, patches carry the session id so the webview drops ones
for a session it is not showing, and the transcript is saved to that session.

### Redialling

The BFF answers 502 for a few seconds after it tears down an idle
port-forward. `probeAcp` redials a candidate once, 1.5s later, when the failure
looks transient (502/503/504, close code 1006, `ECONNRESET`).

## Remote sessions: the agent owns the conversation

A chat started on one machine shows up in the history on every other, with the
whole transcript. The agent is the source of truth; what this client keeps on
disk is a cache, authoritative only for rendering offline.

`session/list` is ACP v1, gated by `agentCapabilities.sessionCapabilities.list`
in the `initialize` response. Params `{cwd?, cursor?}`, response
`{sessions: [{sessionId, cwd, title?, updatedAt?}], nextCursor?}`; page until
`nextCursor` is absent. `session/load` (v1) / `session/resume` (v2) replays the
whole transcript as `session/update` notifications before its response arrives.

Hermes (`>= 8062050a`) advertises `list`, `resume` and `fork`, titles each
session from its first user prompt, and reports `updatedAt` as ISO 8601 on its
own clock. Sessions hermes kept for its own OpenAI-gateway path live in a
different store and do not appear.

`AcpClient.listRemoteSessions()` answers `null` when the agent does not serve
`session/list` — a different answer from an empty list, and the one that keeps
the picker behaving as it always did against an older agent.

### One connection, many sessions

Capabilities are negotiated at `initialize`, so they belong to the connection,
not the chat. `src/agentDriver.ts` therefore holds **one transport per agent per
window** (`AcpLink`) and multiplexes every chat's session over it. Each link
tracks which agent sessions it has already rehydrated: `session/load` replays
the entire conversation, so it must happen once per session per connection and
never per turn. Switching chats after that is a `useSession` call and nothing on
the wire.

A chat's agent session id is held in two places on purpose: `acpSessionMemory`
(what the driver reattaches with) and the index entry's `agentSessionId` (what
`session/list` is matched against). Without the second, a chat started in this
window would be adopted a second time under the agent's id and the same
conversation would appear twice in the picker.

### Slash commands

The agent advertises its commands with a `session/update` notification carrying
`available_commands_update`; each entry is a `name`, a `description` and an
optional `input.hint`. There is no request that asks for the list, and no
argument-completion method anywhere in ACP — everything typed after the command
name is passed through verbatim, and `hint` is only a placeholder. A command is
invoked as ordinary prompt text: `/plan ship it`.

Two consequences shape the client. The notification arrives unsolicited, often
while `session/new` is still in flight, so `AcpClient` captures it *before* the
filter that drops updates addressed to another session — the id in the
notification is authoritative, `this.sessionId` is not. And because it only
arrives once a session is open, a window that has not prompted yet would have
nothing to complete against; `SessionStore.saveCommands` caches the last list in
`commands.json` beside the partition's transcripts, so the menu is populated
from the previous run and replaced the moment the agent speaks.

For an agent this machine has never talked to there is nothing cached either, so
selecting one calls `warmAgentSession`: the session a first prompt would have
opened, opened early. It is deliberately narrow. It skips an agent whose commands
are already known, and skips a chat with a remembered agent session, because
reattaching to one replays the entire conversation — a first-prompt cost, not a
menu's. A dial that fails restores the previous availability verdict, so a warm-up
never grays an agent out; the send path still owns that, and it reports the failure
and falls back to a terminal. `attachSession` dedupes by chat, so typing straight
into a warming chat cannot open a second agent session.

### Staleness

`planSessionSync` in `src/core/sessions/plan.ts` is the whole rule, and it is
pure. The one thing it never touches is a clock of its own: **agent time is only
ever compared with agent time.**

`syncedAt` on an index entry is the agent's `updatedAt` that the cached
transcript matches, and `stale` is `listed.updatedAt > syncedAt`. There is no
skew allowance and no `Date.now()` in the comparison, because both readings come
from the agent. `syncedAt` is written in exactly two places:

- a replay, from the listing taken **before** it — a stamp taken afterwards
  would swallow a turn that landed in between;
- this client's own finished turn, from one `session/list` taken after the
  transcript is saved. Without that second write the next sync reads our own
  turn as somebody else's and replays over it.

A local write never changes `syncedAt`. That is the trap: `updatedAt` on the
entry is bumped by every persist, so comparing the agent against it makes the
cache look permanently newer, and a skew guard on top of that hides a turn
another client finished a few seconds after ours — hermes stamps `updatedAt` at
turn end, within about 100ms.

The rest:

- A listed session this client does not drive is **adopted** — the agent's
  `sessionId` becomes the local id, `remote` and `stale` are set, and the
  transcript starts empty.
- A session it does drive gets a missing title filled in. A title already
  present is never overwritten and never pushed back; hermes retitles sessions
  over time and ACP has no rename.
- The session with a turn in flight is never flagged and never stamped.

Replay happens on switching to a session whose cache is empty or stale, and for
the active session after a sync. Once a replay lands it is the only copy: it
never overwrites a session that is streaming, the panel drops it if the user
moved on while it was in flight, and the webview refuses a patch for a message
the current list no longer holds rather than putting the superseded turn back.
Every failure leaves the cache in place — a chat that renders its local copy
beats one that renders nothing.

### Sync cadence and the picker

Nothing pushes "this session changed elsewhere": hermes sends `session/update`
only to the connection that prompted, and ACP has no such notification. So the
list is polled — every 20s while the surface is visible and no turn is
streaming, on window focus, and on panel attach, history open and session
switch. The poll is driven from the webview, so both the extension and the
relay get it from one implementation. An agent that cannot serve `session/list`
is remembered as such after the first attempt: without that, a
declared-but-unreachable endpoint would spend a 75s connect on every tick.

Picker rows carry an "updated elsewhere" badge while stale. Sessions group by
`cwd`, defaulting to the group matching a folder open in this window — but the
grouping only appears when some session's `cwd` actually names a local folder,
since every session the web client started carries the pod's `/workspace` and
filtering on that would empty the list.

### Traps

- Reattaching within a second or two of a dropped socket can replay the turn the
  drop cut short (hermes-side, open). `settleAfterDrop` holds the next
  `session/load` for 2.5s after a close.
- `session/load` rewrites a session's `cwd` to the loader's, so a chat started
  in VS Code reads `/workspace` once the web client opens it. Group by `cwd`,
  but do not read it as where the session began.
- `initialize.clientInfo.name` is read by hermes and announced to the model when
  the client behind a session changes, so it carries a real name.
- Titles are hermes'. A local rename stays local.

## Local access: letting the agent touch this machine

An agent deployed on a pod can, over the same connection, call back into the
client to read files, write files and run commands. `initialize` advertises
what this window will actually serve:

```json
{"clientCapabilities": {"fs": {"readTextFile": true, "writeTextFile": true}, "terminal": true}}
```

Hermes gates its editor tools on that declaration: with `fs.readTextFile` it
gains `editor_read_file`, with `fs.writeTextFile` `editor_write_file`, with
`terminal` `editor_run`, and its system prompt tells the model which tools act
where. Advertise nothing and the agent is pod-only. That is what
`patapscoRemote.chat.editorAccess: off` produces, and what a window with no
folder open produces — and one case more: a window attached to **that agent's
own workspace**, where the bridge would only hand it a slower path to files it
already has. Any other remote session — dev container, SSH, WSL, a different
agent's workspace — is served. Capabilities are fixed per connection, which is
one per window, so two windows on one agent can differ.

The methods served, all in `src/core/acp/localAccess.ts`:

| Method | Answer |
| --- | --- |
| `fs/read_text_file {path, line?, limit?}` | `{content}`; `line` is 1-based |
| `fs/write_text_file {path, content}` | `{}` |
| `terminal/create {command, args?, cwd?, env?, outputByteLimit?}` | `{terminalId}` |
| `terminal/output {terminalId}` | `{output, truncated, exitStatus?}` |
| `terminal/wait_for_exit {terminalId}` | `{exitCode, signal}` |
| `terminal/kill` / `terminal/release` | `{}` |

`env` is accepted both as ACP's `[{name, value}]` and as a plain object.
`outputByteLimit` bounds a ring of the most recent output; older bytes are
dropped and `truncated` says so. Hermes applies its own timeout (120s by
default) and calls `terminal/kill` when it expires, so nothing here needs a
deadline of its own. Dropping the connection releases every live terminal.

Reads prefer the open `TextDocument` over disk, so the agent sees unsaved
edits. Writes go through a `WorkspaceEdit` and are then saved: the change shows
in the editor, stays on the undo stack, and is on disk for whatever the agent
does next.

### Permission model

The agent runs on a remote pod and is asking to act on the developer's machine.
Hermes sends **no** `session/request_permission` for these tools, so this client
is the only gate — `patapscoRemote.chat.acpPermissionPolicy` does not apply to
them, and its `allow_once` default must never be read as covering them.

- One prompt per agent identity (`<host>/<namespace>/<name>`), per window, per
  capability. Read, write and execute are asked for separately.
- The prompt is modal and names the exact thing: the workspace-relative path, or
  the command line — environment pairs included — and its working directory. A
  write offers a diff against the current file before it is applied.
- Five answers: once, this session, always for this agent, bypass, deny. Only
  "always" and "bypass" are persisted (workspace state); **Patapsco Remote:
  Reset Agent Permissions for Local Access** clears them along with the session
  grants.
- A **bypass** switch answers every request for one chat, or for every chat with
  one agent, without asking. It is the shield in the chat title bar, the session
  picker and the agent rows — a switch that silences a safety prompt has to be
  visible from wherever you are — and the modal's "Bypass permissions" answer
  flips the same persisted state, so the red shield is the standing reminder it
  is on. It appears only where this window actually bridges something: with
  nothing bridged the agent runs its own pod-side tools, which no switch here
  can gate.
- A denial is a JSON-RPC error naming what was refused (`developer denied write
  to /w/src/main.rs`). Hermes surfaces it to the model, which then asks again or
  works pod-side. Nothing hangs.

Every path and `cwd` is resolved against the window's workspace folders and
refused outside them, before the gate is asked — a path the agent may not touch
never becomes a prompt the developer might approve by reflex. Resolution is
lexical: a symlink inside the workspace that points out of it is not caught.

### Deliberately not done

- **Commands go through the window's own terminal, not `child_process`.** A dev
  container, SSH or WSL window's folders are `vscode-remote:`; a spawned process
  would run wherever the extension host is, which is not where those files live.
  `terminal/create` therefore runs the command through shell integration in a
  real terminal — beside the files in every window type, and inspectable from
  the terminal dropdown. One terminal per agent, reused for every command
  (`cd` moves it, `env` carries per-command environment), because VS Code never
  reaps terminals and anything keyed finer buries the developer's own. The cost
  is the dependency on shell integration: if it does not come up within 10s the
  call fails saying so, rather than running the command somewhere the developer
  did not mean.
- **The browser relay advertises nothing.** The core is host-agnostic and the
  Node adapters are shared, but the relay has no elicitation channel to the
  browser, and an ungated gate is not a gate.
- **`cwd` is one value doing two jobs.** Hermes uses `session/new`'s `cwd` as
  both the editor project root and the pod's working directory. We send this
  window's first workspace folder, because that is what ACP means by `cwd` and
  it is the only value that makes the agent's relative editor paths land inside
  the roots we will actually serve. `chat.acpCwd` pins it to something else —
  set it to `/workspace` if the pod-side tools need their own directory back.
- **`diff` and `terminal` tool-call content blocks render as raw text.** Hermes
  does not emit them yet; when it does, `toolResultText` is where they land.
