# Patapsco Remote — documentation

Documentation for the Patapsco Remote VS Code extension. End-user install and
getting-started instructions live in the [project README](../README.md).

## Contents

- **[internal-install.md](internal-install.md)** — Installing from the internal
  Harbor registry, for `main` builds and pre-release testing.
- **[certificates.md](certificates.md)** — TLS and certificates. Diagnosing
  connection failures, trusting a private or internal CA, and the per-server
  certificate settings.
- **[development.md](development.md)** — Contributing. Prerequisites, build and
  test commands, project architecture, and the release process.
- **[browser-client.md](browser-client.md)** — Running the UI in a browser over
  localhost instead of as a VS Code extension, for a fast edit/exercise loop.
- **[zip-ties-client-backend.md](zip-ties-client-backend.md)** — `zip-ties-client
  host`, the process every zip-ties surface talks to: where it runs, how its
  binary is found, and the wire between it and the extension.
- **[workspace-extension.md](workspace-extension.md)** — The second extension,
  which starts the host where a remote window's files are.
- **[chat-wire.md](chat-wire.md)** — What the chat panel receives: state and
  incremental patches.
- **[zip-ties.md](zip-ties.md)** — Agent chat through zip-ties, on a gateway or
  behind the platform: setup, what the tree lists, chat over its
  session-per-socket ACP surface, several windows on one chat, editor
  delegation, groups and collaborations, what the platform still needs.
