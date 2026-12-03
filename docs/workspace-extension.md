# The workspace extension

Patapsco Remote is two extensions. `PatapscoAI.remote` (the repo root) is the UI: the chat panel, the tree, settings
and the remote authority resolver, which VS Code only allows on the UI side. `PatapscoAI.patapsco-remote-workspace`
(`workspace/`, built from `src/workspace/`) is `extensionKind: ["workspace"]`: in a dev container, SSH or WSL window it
runs in the remote extension host, beside the files. Its one job is starting `zip-ties-client host` there
(`patapscoRemote.workspace.host`), so an agent's commands run with the remote's toolchain
([zip-ties-client-backend.md](zip-ties-client-backend.md)); `patapscoRemote.workspace.ping` says which build answers.

The UI extension lists it in `extensionPack`, so one Marketplace install brings both. Not `extensionDependencies`:
VS Code refuses to activate an extension whose dependency is loaded in no extension host, which is every remote window
the workspace extension is not installed in yet.

## Installing it in a remote

The UI extension ships the workspace VSIX (`out/remote-workspace.vsix`, so no Marketplace listing is needed and the
versions always match). A remote window whose workspace extension does not answer gets it installed at once: the VSIX
is copied into the remote through `workspace.fs` (the remote's server reads it itself) into a directory with an
unguessable name, installed, and removed. Builds share a version number, so each carries the first 12 hex of its
bundle's sha256 (`out/remote-workspace.build`, and the ping's `build`); an older one is updated, keeps serving, and
VS Code offers **Reload Window** to run the new code.

`just install-ext` packages both and installs them; inside a remote it installs the workspace one there and prints the
command to run on your machine. Publishing: the workspace extension goes to a marketplace first, since the UI one
names it in its pack.
