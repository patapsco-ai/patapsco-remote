# Changelog

## Unreleased

- **Shared apps.** When an agent shares an app it serves (and you said yes), its card in the chat has **Open shared
  app**: zip-ties-client forwards it to `127.0.0.1` on this computer, puts the address in the chat and opens it. Stop
  here and Close share are on the card too. Agents and huddles in the sidebar list their **Shared apps** (open, copy
  link, stop here, close share). Needs a zip-ties-client with `ports/*`.

## 0.2.2

- **The workspace extension is `PatapscoAI.patapsco-remote-workspace`.** The Visual Studio Marketplace refused
  `remote-workspace` (extension names are unique across all publishers). Open VSX keeps the 0.2.1 release under the
  old name.

## 0.2.1

- **Several workspaces, one agent.** Attach one or more workspaces to an agent's session: every window you open on a
  chat lends its folders (a multi-root window lends each), so one coding agent works across several repositories.
- **The back end is zip-ties-client.** The extension runs the Zip Ties client binary for its chats and the folders it
  lends, so a sleeping window no longer drops them. The same binary is an ACP agent for any ACP editor and a terminal
  UI. Each platform's extension carries its build; a remote gets one copied over or downloaded.
- **A visual overhaul.** Conversation threads styled like the Zip Ties web console: grouped tool calls, short tool
  names, chat titles first on tabs.
- **Legacy Patapsco AI Platform agents are no longer supported.** Agents are Zip Ties agents, reached directly or
  through a platform that hosts Zip Ties. Dev pods are unchanged.
- Chats open in tabs; a message typed during the agent's turn queues (edit or withdraw it, or send it now).
- A long chat opens on its recent past and loads earlier pages on demand ("Load earlier" above the transcript).
- A second extension, **Patapsco Remote - Workspace**, serves agents' files and commands from the remote (dev
  container, SSH, WSL) so a napping window no longer stalls them. Offered from the chat when missing or out of date;
  it holds a one-time ticket per session, never the credential ([docs/workspace-extension.md](https://github.com/patapsco-ai/patapsco-remote/blob/main/docs/workspace-extension.md)).
- An agent's command in this window goes out through its own egress on the gateway, so stored secrets work here as
  they do in the agent's container ([docs/zip-ties-client-backend.md](https://github.com/patapsco-ai/patapsco-remote/blob/main/docs/zip-ties-client-backend.md)).
- `scripts/install.sh` verifies the workspace extension's VSIX against its manifest digest.

## 0.2.0

- Requires Patapsco AI Platform v0.2.0 or newer. Agents on Patapsco AI Platform
  v0.1.0 are no longer supported.
- Connects directly to Zip Ties deployments, as well as through the platform.

## 0.1.0

- Initial release.
