# Patapsco Remote - VS Code Extension

# Prefer bun (dev container, CI); fall back to npm when bun is absent or broken.
# A zero-byte bun prints nothing and exits 0, which a bare `command -v` accepts.
bun_ok := `bun --version 2>/dev/null | grep -q '[0-9]' && echo 1 || echo 0`
run := if bun_ok == "1" { "bun run" } else { "npm run" }
bunx := if bun_ok == "1" { "bunx" } else { "npx --no-install" }
install_cmd := if bun_ok == "1" { "bun install" } else { "npm install" }

# Default: list all available recipes
_default:
    @just --list

# Install dependencies
install:
    {{ install_cmd }}

# Type-check only (no emit)
check:
    {{ run }} typecheck

# Compile and bundle with esbuild
compile:
    {{ bunx }} esbuild src/extension.ts \
      --bundle \
      --outfile=out/extension.js \
      --external:vscode \
      --format=cjs \
      --platform=node \
      --sourcemap
    {{ bunx }} esbuild src/workspace/extension.ts \
      --bundle \
      --outfile=workspace/out/extension.js \
      --external:vscode \
      --format=cjs \
      --platform=node \
      --sourcemap
    cp node_modules/@vscode/codicons/dist/codicon.css out/
    cp node_modules/@vscode/codicons/dist/codicon.ttf out/

# Watch mode for development
watch:
    {{ bunx }} esbuild src/extension.ts \
      --bundle \
      --outfile=out/extension.js \
      --external:vscode \
      --format=cjs \
      --platform=node \
      --sourcemap \
      --watch

# Drive both relay surfaces in a real browser (catches what npm test cannot)
ui:
    {{ run }} test:ui

# The relay against a real zip-ties gateway in Chromium (ZT_PYTHON: a zip-ties checkout's interpreter; ZTC_BIN: a zip-ties-client build)
ui-zt python=env_var_or_default('ZT_PYTHON', '/opt/venv/bin/python'):
    ZT_PYTHON={{ python }} {{ run }} test:ui:zt

# Browser-hosted client + relay on localhost (shortest edit -> exercise loop)
web *ARGS:
    {{ bunx }} esbuild src/web/cli.ts \
      --bundle \
      --outfile=out/web/cli.js \
      --format=cjs \
      --platform=node \
      --target=node20 \
      --sourcemap
    cp node_modules/@vscode/codicons/dist/codicon.css out/
    cp node_modules/@vscode/codicons/dist/codicon.ttf out/
    node out/web/cli.js --verbose {{ARGS}}

# The workspace extension, binary-less, which the UI one carries and installs into remotes
[private]
package-workspace:
    rm -rf workspace/bin patapsco-remote-workspace-*.vsix
    cd workspace && {{ bunx }} @vscode/vsce package --no-dependencies --skip-license --out ..
    cp patapsco-remote-workspace-*.vsix out/remote-workspace.vsix
    sha256sum workspace/out/extension.js | cut -c1-12 > out/remote-workspace.build

# One VSIX for every platform with no zip-ties-client in it (each machine pulls its own)
# HOST_BINS: a zip-ties-client build dir, a SHA256SUMS file, or `oci` (pull HOST_TAG from HOST_CHANNEL's registry)
package HOST_BINS="" HOST_TAG="" HOST_CHANNEL="dev": compile
    {{ if HOST_BINS != "" { "just host-bins manifest " + HOST_BINS + " " + HOST_TAG + " " + HOST_CHANNEL } else { "@test -f bin/manifest.json || echo 'no bin/manifest.json: backend zip-ties-client will need patapscoRemote.backend.path'" } }}
    find bin -mindepth 1 -maxdepth 1 -type d -exec rm -rf {} +
    just package-workspace
    rm -f remote-[0-9]*.vsix
    {{ bunx }} @vscode/vsce package --no-dependencies --skip-license

# A platform VSIX carrying only its own zip-ties-client (FROM: a drop folder from `just bins`); a Linux or Alpine one
# also gets a workspace VSIX with that binary, to install in a remote of that platform
package-target TARGET FROM: compile package-workspace
    #!/usr/bin/env bash
    set -euo pipefail
    mkdir -p dist/vsix
    just host-bins stage {{ FROM }} {{ TARGET }} bin
    {{ bunx }} @vscode/vsce package --no-dependencies --skip-license --target {{ TARGET }} -o dist/vsix/remote-{{ TARGET }}.vsix
    case "{{ TARGET }}" in linux-*|alpine-*)
      cp -r bin workspace/bin
      (cd workspace && {{ bunx }} @vscode/vsce package --no-dependencies --skip-license --target {{ TARGET }} -o ../dist/vsix/remote-workspace-{{ TARGET }}.vsix)
      rm -rf workspace/bin;;
    esac
    find bin -mindepth 1 -maxdepth 1 -type d -exec rm -rf {} +
    ls -la dist/vsix/*{{ TARGET }}.vsix

# Every platform VSIX from one drop folder
package-all FROM:
    for t in darwin-arm64 darwin-x64 linux-arm64 linux-x64 alpine-arm64 alpine-x64 win32-x64; do just package-target $t {{ FROM }}; done

# Every platform VSIX pinned to the snapshot build of a zip-ties-client commit (its branch or MR pipeline publishes it)
package-dev SHA:
    #!/usr/bin/env bash
    set -euo pipefail
    tag=0.1.0-g$(echo {{ SHA }} | cut -c1-8)
    rm -rf dist/host-stage && just bins oci dist/host-stage "$tag" dev
    just package-all dist/host-stage
    echo "zip-ties-client $tag. Install on your computer the VSIX of its platform (remote-darwin-arm64.vsix on Apple silicon);"
    echo "a dev container or SSH host needs nothing: the extension copies its binary over, or install remote-workspace-<platform>.vsix there."

# Build both and install them together (a lone VSIX looks the other up on the Marketplace)
# An offline drop folder (<os>-<arch>/zip-ties-client[.exe] + manifest.json) for patapscoRemote.backend.directory; FROM: a build dir or `oci`
bins FROM OUT TAG CHANNEL="dev":
    just host-bins drop {{ FROM }} {{ OUT }} {{ TAG }} {{ CHANNEL }}

[private]
host-bins *ARGS:
    {{ bunx }} esbuild scripts/host-bins.ts --bundle --platform=node --format=cjs --outfile=out/host-bins.cjs --log-level=warning
    node out/host-bins.cjs {{ ARGS }}

install-ext: package
    #!/usr/bin/env bash
    set -euo pipefail
    ws=$(ls patapsco-remote-workspace-*.vsix); ui=$(ls remote-[0-9]*.vsix)
    if [ -n "${REMOTE_CONTAINERS:-}${SSH_CONNECTION:-}${WSL_DISTRO_NAME:-}" ]; then
      code --install-extension "$ws" --force
      echo "Installed $ws into this remote, where it serves agents. A remote refuses the UI extension;"
      echo "on your own machine, from this folder, run:"
      echo "  code --install-extension $ws --install-extension $ui --force"
    else
      code --install-extension "$ws" --install-extension "$ui" --force
    fi

# Build and install in one step
dev: install-ext

alias install-host := install-ext

# Clean build artifacts
clean:
    rm -rf out workspace/out *.vsix

# Full rebuild
rebuild: clean compile

# Publish to VS Code Marketplace
publish: package
    {{ bunx }} @vscode/vsce publish --packagePath patapsco-remote-workspace-*.vsix
    {{ bunx }} @vscode/vsce publish --allow-proposed-apis resolvers --packagePath remote-[0-9]*.vsix

# Publish to Open VSX
publish-ovsx: package
    {{ if bun_ok == "1" { "bunx ovsx" } else { "npx --yes ovsx" } }} publish patapsco-remote-workspace-*.vsix
    {{ if bun_ok == "1" { "bunx ovsx" } else { "npx --yes ovsx" } }} publish remote-[0-9]*.vsix

# Lint the source
lint:
    {{ run }} lint

# Prose is everything that is not a machine-read annotation (JSDoc @param,
# eslint directives, shebangs). --show lists every prose line, --base main
# scores a whole branch, --all gives the repo baseline.
# Score prose comments against code. Run before asking for human review.
comments *ARGS='':
    @python3 scripts/check_comments.py {{ ARGS }}

alias cm := comments

# The chat panel through zip-ties-client host against a real gateway (python: a zip-ties checkout's interpreter; ZTC_BIN: a zip-ties-client build)
zt-live python=env_var_or_default('ZT_PYTHON', '/opt/venv/bin/python'):
    ZT_PYTHON={{ python }} npx vitest run src/backend/host.zt.live.test.ts
