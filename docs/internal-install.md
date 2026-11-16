# Internal install

How to install Patapsco Remote from the internal Harbor registry, for builds
that haven't been published to a public marketplace — `main` builds, and
pre-release testing.

Public installation instructions are in the [project README](../README.md).

Both routes need network access to the internal GitLab and Harbor hosts.

## Install script

Requires `code`, `curl` (or `wget`), and `jq` on your PATH.

```bash
curl -sSL https://gitlab.tools.basedweights.com/patapsco-ai-labs/clients/patapsco-remote/-/raw/main/scripts/install.sh | bash
```

Install a specific version:

```bash
curl -sSL https://gitlab.tools.basedweights.com/patapsco-ai-labs/clients/patapsco-remote/-/raw/main/scripts/install.sh | bash -s -- --version 0.1.0
```

Install a draft build — a merge request's, not on `main` yet — by its branch
(that branch's newest build) or by a commit (8 or more characters):

```bash
curl -sSL https://gitlab.tools.basedweights.com/patapsco-ai-labs/clients/patapsco-remote/-/raw/main/scripts/install.sh | bash -s -- --revision feature/zip-ties
curl -sSL https://gitlab.tools.basedweights.com/patapsco-ai-labs/clients/patapsco-remote/-/raw/main/scripts/install.sh | bash -s -- --revision 869b9a9f
```

`--revision` reads the snapshot builds (`patapsco.ai-libs-snapshots/patapsco-remote`);
`--snapshot --version <tag>` names any of their tags directly. A draft is always
installed, whatever version is there; the last line names the build's commit.
To go back to the release, run the script without options.

Uninstall:

```bash
curl -sSL https://gitlab.tools.basedweights.com/patapsco-ai-labs/clients/patapsco-remote/-/raw/main/scripts/install.sh | bash -s -- --uninstall
```

The script resolves the latest semver tag from Harbor, pulls the `.vsix` out of
the OCI artifact, checks it against the `.sha256` published beside it, and hands
it to `code --install-extension`. It reads
`HARBOR_USER`/`HARBOR_PASS` if the registry requires authentication, and
supports `--debug` and `--yes`.

## Manual

Download the `.vsix` from [Harbor](https://harbor.tools.basedweights.com) under
`patapsco.ai-libs/patapsco-remote`, then:

```bash
code --install-extension patapsco-remote.vsix
```

**Install it locally, not into a remote.** The extension registers a remote
authority resolver, and VS Code requires those to run on the UI side, so it is
declared `extensionKind: ["ui"]`. Running `code --install-extension` from a
terminal inside a dev container or an SSH host targets that remote and is
refused with *"declared to not run in this setup"*. Run it from a local
terminal, or use the Extensions view's **Install Locally**.

That placement is deliberate and costs nothing: a locally-installed extension
drives a remote window fine. It reads and writes the window's files through
`workspace.fs`, which proxies to the remote, and runs commands through the
window's own terminal, which belongs to the remote — see
[acp.md](acp.md#local-access-letting-the-agent-touch-this-machine).

## Where builds come from

`main` pipelines publish the `.vsix` to Harbor under
`patapsco.ai-libs/patapsco-remote`; merge request pipelines publish theirs under
`patapsco.ai-libs-snapshots/patapsco-remote`, tagged with the commit's first 8
characters and `<branch slug>-latest`. Tag pipelines additionally expose manual
jobs to publish to the VS Code Marketplace and Open VSX — see
[development.md](development.md#releasing).
