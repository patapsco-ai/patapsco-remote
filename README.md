# Patapsco Remote

VS Code extension for Zip Ties coding agents: chat with an agent and lend it the repositories you have open, from
one window or several. It also connects VS Code to dev pods on the Patapsco AI Platform.

## Features

- **Several workspaces, one agent** — attach one or more workspaces to an agent's session and work across multiple
  repositories with a single coding agent. Every window you open on a chat lends its folders (a multi-root window
  lends each of them); the agent reads, edits and runs commands in each one, with your toolchain, and asks before it
  does unless you allow it.
- **Agent chat** — chats open in tabs, a message typed while the agent works waits in a queue, and tool calls,
  thinking and media show inline. The agent owns the conversation, so a chat started here continues in another
  window, a browser or a terminal.
- **A new look** — conversation threads styled like the Zip Ties web console: grouped tool calls, short tool names,
  chat titles first on tabs.
- **Built on zip-ties-client** — the extension's back end is the Zip Ties client binary, which keeps chats and the
  folders you lend alive while the window sleeps. The same binary is an ACP agent for any ACP editor and a terminal
  UI (`zip-ties-client`, no arguments). Each platform's build ships with the extension.
- **Huddles, artifacts, projects and agent terminals** from the same panel.
- **Dev pods** — create, connect to and delete Kubernetes dev pods on the Patapsco AI Platform; the matching VS Code
  Server is set up for you.
- **Browser login** — add a server, sign in, and approve one grant in the browser.

## Requirements

- VS Code 1.93 or later
- A Zip Ties gateway, or a Patapsco AI Platform server that hosts Zip Ties, and an account on it. Agents from the
  Patapsco AI Platform before Zip Ties are no longer supported.

## Install

Search for **Patapsco Remote** in the Extensions view (`Ctrl+Shift+X`, or `Cmd+Shift+X` on macOS) and select
Install, or:

```bash
code --install-extension PatapscoAI.remote
```

This also installs **Patapsco Remote - Workspace**, which serves agents from inside dev containers, SSH and WSL
windows.

## Getting started

1. Open the **Patapsco Remote** panel in the activity bar.
2. In **Settings**, sign in with your server's URL and approve the grant in the browser.
3. Open the **Agents** panel, pick an agent and start a chat. The window's folders are lent to it.
4. To add another repository, open it in another window and open the same chat there.

### Servers with private or self-signed certificates

If a server's certificate isn't signed by a publicly trusted CA, the tree shows the reason beside the failing
entry, such as `error: fetch failed: UNABLE_TO_GET_ISSUER_CERT_LOCALLY`. Fix it per server in the settings view:

- **CA certificate** — point at the issuing CA: a PEM file, or a directory of `.pem`/`.crt` files (`~` is
  expanded). Certificate verification stays on. This is the preferred option.
- **Trust self-signed certificate** — skips verification for that server entirely. Overrides the CA field. Use it
  only for servers you control.

Both are stored per server, so enabling one never affects the others.

## License

Apache-2.0
