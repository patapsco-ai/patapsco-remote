# Internal install

How to install Patapsco Remote from the internal Harbor registry, for builds
that haven't been published to a public marketplace — `main` builds, and
pre-release testing.

Public installation instructions are in the [project README](../README.md).

Both routes need network access to the internal GitLab and Harbor hosts.

## Install script

Requires `code`, `curl` (or `wget`), and `jq` on your PATH. It installs the VSIX of this machine's platform.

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

A branch whose packaging differs from `main`'s (per-platform VSIXes arrived on `feature/ztc-backend`) needs that
branch's script: replace `-/raw/main/` with `-/raw/<branch>/` in the URL.

`--revision` reads the snapshot builds (`patapsco.ai-libs-snapshots/patapsco-remote`);
`--snapshot --version <tag>` names any of their tags directly. A draft is always
installed, whatever version is there; the last line names the build's commit.
To go back to the release, run the script without options.

Uninstall:

```bash
curl -sSL https://gitlab.tools.basedweights.com/patapsco-ai-labs/clients/patapsco-remote/-/raw/main/scripts/install.sh | bash -s -- --uninstall
```

The script resolves the latest semver tag from Harbor, pulls the `.vsix` out of
the OCI artifact (this machine's platform entry), checks it against its own `.sha256`, and hands
it to `code --install-extension`. It reads
`HARBOR_USER`/`HARBOR_PASS` if the registry requires authentication, and
supports `--debug` and `--yes`.

## Manual

Download from [Harbor](https://harbor.tools.basedweights.com) under `patapsco.ai-libs/patapsco-remote` the
`remote-<platform>.vsix` for your computer (`remote-darwin-arm64.vsix` on Apple silicon, `remote-linux-x64.vsix`,
`remote-win32-x64.vsix`…) and `patapsco-remote-workspace.vsix`, then install them together:

```bash
code --install-extension patapsco-remote-workspace.vsix --install-extension remote-darwin-arm64.vsix
```

A dev container or SSH host needs nothing more: the extension installs the workspace one there and copies the
remote's zip-ties-client over from this computer. To give a remote its own copy instead (no copy over, or a remote this
computer cannot serve), install the platform workspace VSIX in it, for example from `devcontainer.json`:

```jsonc
"postCreateCommand": "code --install-extension /workspaces/.vsix/remote-workspace-linux-arm64.vsix"
```

or, once published to the Marketplace, `"customizations": {"vscode": {"extensions": ["PatapscoAI.patapsco-remote-workspace"]}}`,
which fetches the container's platform build by itself.

**Install it locally, not into a remote.** The extension registers a remote
authority resolver, and VS Code requires those to run on the UI side, so it is
declared `extensionKind: ["ui"]`. Running `code --install-extension` from a
terminal inside a dev container or an SSH host targets that remote and is
refused with *"declared to not run in this setup"*. Run it from a local
terminal, or use the Extensions view's **Install Locally**.

That placement is deliberate: a locally-installed extension drives a remote
window fine. What an agent does in the window's files is served by
zip-ties-client on the remote — see
[zip-ties-client-backend.md](zip-ties-client-backend.md).

## Where builds come from

`main` pipelines publish the `.vsix` to Harbor under
`patapsco.ai-libs/patapsco-remote`; merge request pipelines publish theirs under
`patapsco.ai-libs-snapshots/patapsco-remote`, tagged with the commit's first 8
characters and `<branch slug>-latest`. Tag pipelines additionally expose manual
jobs to publish to the VS Code Marketplace and Open VSX — see
[development.md](development.md#releasing).
