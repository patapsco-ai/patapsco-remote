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

# The relay against a real zip-ties gateway in Chromium (ZT_PYTHON: a zip-ties checkout's interpreter)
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

# Package as .vsix
package: compile
    {{ bunx }} @vscode/vsce package --no-dependencies --skip-license

# Install into the current VS Code instance (devcontainer/remote)
install-ext: package
    code --install-extension remote-*.vsix --force

# Install on the HOST/local VS Code (required for remote connections)
install-host: package
    code --install-extension remote-*.vsix --force --extensions-dir ~/.vscode/extensions 2>/dev/null || \
    echo "Copy the .vsix to your host and run: code --install-extension remote-0.1.0.vsix"

# Build and install in one step
dev: install-ext

# Clean build artifacts
clean:
    rm -rf out *.vsix

# Full rebuild
rebuild: clean compile

# Publish to VS Code Marketplace
publish: package
    {{ bunx }} @vscode/vsce publish --allow-proposed-apis resolvers --no-dependencies --skip-license

# Publish to Open VSX
publish-ovsx: package
    {{ if bun_ok == "1" { "bunx ovsx" } else { "npx --yes ovsx" } }} publish remote-*.vsix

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

# Chat against a real zip-ties gateway, direct and behind a stand-in platform (python: a zip-ties checkout's interpreter)
zt-live python=env_var_or_default('ZT_PYTHON', '/opt/venv/bin/python'):
    ZT_PYTHON={{ python }} npx vitest run src/zipties/live.test.ts
