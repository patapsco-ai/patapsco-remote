# ACP

ACP (Agent Client Protocol) is how a chat talks to a zip-ties agent. The zip-ties
gateway owns the session — its transcript, replay, reattach and history
(`docs/zip-ties.md`); this file covers the ACP layer on top of one socket.

### Protocol versions

The client speaks both ACP v1 and the draft v2, and the agent chooses. At
`initialize` it advertises the highest it supports and sends both capability
spellings — v1's `clientCapabilities` and v2's `capabilities` plus the `info`
v2 requires. A v1 agent ignores the v2 fields and answers `1`; this is verified
against the reference Python server, which returns its own version regardless of
what was asked.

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
(`cancelGraceMs`) and then closes the connection so the next turn reconnects.

A turn belongs to the session it started in: new-chat while it streams leaves
its connection open, and patches carry the session id so the webview drops ones
for a session it is not showing.

## Sessions and slash commands

A chat is one zip-ties session on one socket. The gateway's greeting
(`_zipties/session`) supplies the session id, protocol version and agent
capabilities; a new chat sends `session/new`, a resumed one replays through the
greeting instead of `session/load`. The history list is zip-ties' sessions
(`GET /api/v1/sessions`), never ACP `session/list`.

The agent advertises its commands with a `session/update` notification carrying
`available_commands_update`; each entry is a `name`, a `description` and an
optional `input.hint`. There is no request that asks for the list, and no
argument-completion method anywhere in ACP — everything typed after the command
name is passed through verbatim, and `hint` is only a placeholder. A command is
invoked as ordinary prompt text: `/plan ship it`.

The notification arrives unsolicited, often while `session/new` is still in
flight, so `AcpClient` captures it *before* the filter that drops updates
addressed to another session — the id in the notification is authoritative,
`this.sessionId` is not. The controller keeps the latest list and the chat's
slash menu completes from it.

## Local access: letting the agent touch this machine

An agent deployed on a pod can, over the same connection, call back into the
client to read files, write files and run commands. `initialize` advertises
what this window will actually serve:

```json
{"clientCapabilities": {"fs": {"readTextFile": true, "writeTextFile": true}, "terminal": true,
                        "elicitation": {"form": {}}}}
```

`elicitation.form` is declared whenever this client can show a question, which
the extension always can; the browser relay cannot, so it leaves it out and the
gateway hands it a choice question as a permission prompt instead (or refuses
one with several fields).

Hermes gates its editor tools on that declaration: with `fs.readTextFile` it
gains `editor_read_file`, with `fs.writeTextFile` `editor_write_file`, with
`terminal` `editor_run`, and its system prompt tells the model which tools act
where. Advertise nothing and the agent is pod-only. That is what
`patapscoRemote.chat.editorAccess: off` produces, and what a window with no
folder open produces — and one case more: a window attached to **that agent's
own workspace**, where the bridge would only hand it a slower path to files it
already has. Any other remote session — dev container, SSH, WSL, a different
agent's workspace — is served. Capabilities are fixed per connection, which is
one per chat, so two chats with one agent can differ.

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
- The shield in the agent's title bar opens the bypass menu: *Ask first*,
  *Allow in this chat*, or *Allow in every chat* with this agent; it turns red
  when not asking. The modal's "Bypass permissions" answer sets the same
  persisted state. Beside it, the link icon shares this window's folder (on by
  default, kept per agent); turned off, the chat reconnects without fs / terminal
  capabilities, the shield goes, and the agent runs only its own pod-side tools,
  which nothing here can gate.
- A denial is a JSON-RPC error naming what was refused (`developer denied write
  to /w/src/main.rs`). Hermes surfaces it to the model, which then asks again or
  works pod-side. Nothing hangs.

Every path and `cwd` is resolved against the window's workspace folders and
refused outside them, before the gate is asked — a path the agent may not touch
never becomes a prompt the developer might approve by reflex. Resolution is
lexical: a symlink inside the workspace that points out of it is not caught.

### Questions

The agent's form questions arrive as ACP `elicitation/create`
(`message` + `requestedSchema.properties`): one VS Code input per field, an
enum as a quick pick, and an answer of `{action: accept, content}` (decline and
cancel map to their own actions). `onPermissionRequest` and `onElicitation`
both receive the JSON-RPC id of the gateway's request: another window's answer
arrives as `_zipties/resolved {requestId}` and closes the prompt here with
`cancel`.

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
