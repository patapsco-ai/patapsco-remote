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
- **[acp.md](acp.md)** — How the client drives an agent over ACP: transports,
  session continuity across machines, and the local-access bridge with its
  permission gate.
