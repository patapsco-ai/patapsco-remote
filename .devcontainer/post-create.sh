#!/usr/bin/env bash
set -euo pipefail

echo "==> Setting up Patapsco Remote development environment..."

# Docker creates a bind mount's missing parents as root, and the opencode
# mounts target ~/.local — which leaves XDG_DATA_HOME unwritable for vscode.
for d in /home/vscode/.local /home/vscode/.local/share /home/vscode/.local/state; do
  if [ -d "$d" ] && [ ! -w "$d" ]; then
    sudo chown vscode:vscode "$d"
    echo "  ✓ reclaimed $d"
  fi
done

# ── fastfetch config ──
mkdir -p /home/vscode/.config/fastfetch
ln -sf /workspaces/patapsco-remote/.devcontainer/ff/config.jsonc \
       /home/vscode/.config/fastfetch/config.jsonc

# ── Git credentials (base64-encoded, passed via container env) ──
if [ -n "${GIT_CREDENTIALS_B64:-}" ]; then
  echo "$GIT_CREDENTIALS_B64" | base64 -d > /home/vscode/.git-credentials
  git config --global credential.helper store
  echo "  ✓ Git credentials configured"
fi

# ── GitLab token for npm registry (if needed) ──
if [ -n "${GITLAB_TOKEN_B64:-}" ]; then
  GITLAB_TOKEN=$(echo "$GITLAB_TOKEN_B64" | base64 -d)
  export GITLAB_TOKEN
  echo "  ✓ GitLab token available"
fi

# ── glab CLI (GitLab) ──
if ! command -v glab &> /dev/null; then
  GLAB_VERSION="1.92.1"
  ARCH=$(uname -m)
  case "$ARCH" in
    x86_64)  GLAB_ARCH="amd64" ;;
    aarch64) GLAB_ARCH="arm64" ;;
    *)       GLAB_ARCH="$ARCH" ;;
  esac
  curl -sL "https://gitlab.com/gitlab-org/cli/-/releases/v${GLAB_VERSION}/downloads/glab_${GLAB_VERSION}_linux_${GLAB_ARCH}.tar.gz" \
    -o /tmp/glab.tar.gz
  tar -xzf /tmp/glab.tar.gz -C /tmp
  sudo cp /tmp/bin/glab /usr/local/bin/glab
  sudo chmod +x /usr/local/bin/glab
  rm -rf /tmp/glab.tar.gz /tmp/bin
  echo "  ✓ glab CLI $(glab version --short 2>/dev/null || echo "$GLAB_VERSION") installed"
else
  echo "  ✓ glab CLI already installed"
fi

# ── glab auth (uses GITLAB_TOKEN from earlier) ──
if command -v glab &> /dev/null && [ -n "${GITLAB_TOKEN:-}" ]; then
  glab auth login --hostname gitlab.tools.basedweights.com --token "$GITLAB_TOKEN" 2>/dev/null
  echo "  ✓ glab authenticated with gitlab.tools.basedweights.com"
fi


#######################
# Coding agents
#######################
if ! command -v claude &> /dev/null; then
  echo "Installing Claude Code CLI..."
  curl -fsSL https://claude.ai/install.sh | bash \
    || echo "Warning: Claude Code install failed"
fi

if ! command -v opencode &> /dev/null; then
  echo "Installing opencode CLI..."
  curl -fsSL https://opencode.ai/install | bash \
    || echo "Warning: opencode install failed"
fi

# ── Node dependencies ──
if [ -f /workspaces/patapsco-remote/package.json ]; then
  cd /workspaces/patapsco-remote
  if command -v npm &> /dev/null; then
    npm install
    echo "  ✓ npm dependencies installed"
  elif command -v bun &> /dev/null; then
    bun install
    echo "  ✓ bun dependencies installed"
  else
    echo "  ⚠ No package manager found (npm/bun), skipping dependency install"
  fi
fi

# ── Playwright browser (UI tests drive the relay in a real Chromium) ──
if [ -f /workspaces/patapsco-remote/package.json ] && command -v npx &> /dev/null; then
  cd /workspaces/patapsco-remote
  if npx --no-install playwright install chromium 2>/dev/null; then
    echo "  ✓ Playwright Chromium installed"
  else
    echo "  ⚠ Playwright Chromium not installed — run 'npx playwright install chromium'"
  fi
fi

echo ""
echo "==> Patapsco Remote environment ready!"
echo ""
