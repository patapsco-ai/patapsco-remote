#!/usr/bin/env bash

# Patapsco Remote — VS Code Extension Installer
# One-line install:
#   curl -sSL https://gitlab.tools.basedweights.com/patapsco-ai-labs/clients/patapsco-remote/-/raw/main/scripts/install.sh | bash
#
# Copyright The Patapsco AI Authors.
# Licensed under the Apache License, Version 2.0

: "${EXTENSION_ID:="PatapscoAI.remote"}"
: "${VSIX_NAME:="patapsco-remote.vsix"}"
: "${USE_SUDO:="false"}"
: "${DEBUG:="false"}"
: "${VERIFY_CHECKSUM:="true"}"
: "${REG:="harbor.tools.basedweights.com"}"
: "${REPO:="patapsco.ai-libs/patapsco-remote"}"

HAS_CURL="$(type "curl" &> /dev/null && echo true || echo false)"
HAS_WGET="$(type "wget" &> /dev/null && echo true || echo false)"
HAS_OPENSSL="$(type "openssl" &> /dev/null && echo true || echo false)"
HAS_JQ="$(type "jq" &> /dev/null && echo true || echo false)"
HAS_CODE="$(type "code" &> /dev/null && echo true || echo false)"

# verifySupported checks that required tools are present
verifySupported() {
  if [ "${HAS_CODE}" != "true" ]; then
    echo "✖ VS Code CLI (code) is required but not found on \$PATH"
    echo "  Install VS Code from https://code.visualstudio.com/ or ensure 'code' is in your PATH"
    exit 1
  fi

  if [ "${HAS_CURL}" != "true" ] && [ "${HAS_WGET}" != "true" ]; then
    echo "✖ Either curl or wget is required"
    exit 1
  fi

  if [ "${HAS_JQ}" != "true" ]; then
    echo "✖ jq is required for parsing OCI manifests"
    exit 1
  fi

  if [ "${VERIFY_CHECKSUM}" == "true" ] && [ "${HAS_OPENSSL}" != "true" ]; then
    echo "✖ In order to verify checksum, openssl must first be installed."
    echo "  Install openssl or set VERIFY_CHECKSUM=false in your environment."
    exit 1
  fi
}

# checkDesiredVersion sets TAG from DESIRED_VERSION or defaults to latest
checkDesiredVersion() {
  if [ -z "${DESIRED_VERSION:-}" ]; then
    TAG="latest"
  else
    TAG="$DESIRED_VERSION"
  fi
}

# getSemverFromTag extracts the semantic version from a given string.
getSemverFromTag() {
  local version_string="$1"
  if [[ "$version_string" =~ ([0-9]+\.[0-9]+\.[0-9]+) ]]; then
    echo "${BASH_REMATCH[1]}"
  else
    echo ""
  fi
}

# fetch_latest_version retrieves the latest semver tag from Harbor.
fetch_latest_version() {
  local tags_json
  if [ "${HAS_CURL}" = "true" ]; then
    if [ -n "${TOKEN:-}" ]; then
      tags_json=$(curl -fsSL -H "Authorization: Bearer $TOKEN" "https://$REG/v2/$REPO/tags/list")
    else
      tags_json=$(curl -fsSL "https://$REG/v2/$REPO/tags/list")
    fi
  elif [ "${HAS_WGET}" = "true" ]; then
    if [ -n "${TOKEN:-}" ]; then
      tags_json=$(wget -qO- --header="Authorization: Bearer $TOKEN" "https://$REG/v2/$REPO/tags/list")
    else
      tags_json=$(wget -qO- "https://$REG/v2/$REPO/tags/list")
    fi
  else
    echo "✖ Neither curl nor wget is available to fetch tags."
    return 1
  fi
  echo "$tags_json" | jq -r '.tags[]' | grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -n1
}

# checkInstalledVersion checks if the extension is already installed and compares versions
checkInstalledVersion() {
  local installed_ver
  installed_ver=$(code --list-extensions --show-versions 2>/dev/null \
    | grep -i "^${EXTENSION_ID}@" \
    | head -1 \
    | sed 's/.*@//')

  if [ -z "$installed_ver" ]; then
    return
  fi

  CURRENT_VER=$(getSemverFromTag "$installed_ver")

  if [ -z "$CURRENT_VER" ]; then
    echo "⚠ Unable to determine installed extension version"
    return
  fi

  # When piped from curl, stdin is not a TTY — auto-accept upgrades
  local interactive="false"
  if [ -t 0 ] && [ "${AUTOYES:-}" != "true" ]; then
    interactive="true"
  fi

  if [ "$TAG" = "latest" ]; then
    local latest_tag latest_semver
    latest_tag=$(fetch_latest_version)
    if [ -z "$latest_tag" ]; then
      echo "⚠ Could not determine latest version from registry, proceeding with install."
      return
    fi
    latest_semver=$(getSemverFromTag "$latest_tag")
    if [ "$CURRENT_VER" = "${latest_semver:-$latest_tag}" ]; then
      echo "✓ ${EXTENSION_ID} is already at the latest version $CURRENT_VER"
      exit 0
    else
      if [ "$interactive" = "true" ]; then
        read -r -p "A newer version $latest_tag is available (installed: $CURRENT_VER). Upgrade? [y/N] " answer
        case "$answer" in
          [Yy]*) echo "Proceeding with upgrade...";;
          *) echo "Skipping upgrade."; exit 0;;
        esac
      else
        echo "Upgrading from $CURRENT_VER to $latest_tag..."
      fi
    fi
  else
    local desired_semver
    desired_semver=$(getSemverFromTag "$TAG")
    if [ -z "$desired_semver" ]; then
      echo "⚠ Unable to parse desired version '$TAG' for comparison."
      return
    fi
    if [ "$CURRENT_VER" = "$desired_semver" ]; then
      echo "✓ ${EXTENSION_ID} is already at desired version $desired_semver"
      exit 0
    else
      if [ "$interactive" = "true" ]; then
        read -r -p "Upgrade from $CURRENT_VER to $desired_semver? [y/N] " answer
        case "$answer" in
          [Yy]*) echo "Proceeding with upgrade...";;
          *) echo "Skipping upgrade."; exit 0;;
        esac
      else
        echo "Upgrading from $CURRENT_VER to $desired_semver..."
      fi
    fi
  fi
}

# authenticate obtains a token from Harbor (anonymous if no credentials provided)
authenticate() {
  local auth_url="https://$REG/v2/$REPO/manifests/$TAG"
  local auth_head
  if [ "${HAS_CURL}" == "true" ]; then
    if [ "${DEBUG}" == "true" ]; then echo "Fetching auth head from: $auth_url"; fi
    auth_head=$(curl -fsSI "$auth_url" 2>&1 || true)
  elif [ "${HAS_WGET}" == "true" ]; then
    if [ "${DEBUG}" == "true" ]; then echo "Fetching auth head from: $auth_url"; fi
    auth_head=$(wget --spider --server-response "$auth_url" 2>&1 || true)
  fi

  local realm service scope
  realm=$(echo "$auth_head" | sed -n 's/.*realm="\([^"]*\)".*/\1/p')
  service=$(echo "$auth_head" | sed -n 's/.*service="\([^"]*\)".*/\1/p')
  scope=$(echo "$auth_head" | sed -n 's/.*scope="\([^"]*\)".*/\1/p')

  if [ "${DEBUG}" == "true" ]; then
    echo "REALM: ${realm}, SERVICE: ${service}, SCOPE: ${scope}"
  fi

  if [ -n "${HARBOR_USER:-}" ] && [ -n "${HARBOR_PASS:-}" ]; then
    if [ "${DEBUG}" == "true" ]; then echo "Authenticating with credentials..."; fi
    if [ "${HAS_CURL}" == "true" ]; then
      TOKEN=$(curl -fsS -u "$HARBOR_USER:$HARBOR_PASS" "$realm?service=$service&scope=$scope" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
    elif [ "${HAS_WGET}" == "true" ]; then
      TOKEN=$(wget -qO- --user="$HARBOR_USER" --password="$HARBOR_PASS" "$realm?service=$service&scope=$scope" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
    fi
  else
    if [ "${DEBUG}" == "true" ]; then echo "Fetching anonymous token..."; fi
    if [ "${HAS_CURL}" == "true" ]; then
      TOKEN=$(curl -fsS "$realm?service=$service&scope=$scope" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
    elif [ "${HAS_WGET}" == "true" ]; then
      TOKEN=$(wget -qO- "$realm?service=$service&scope=$scope" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
    fi
  fi

  if [ -z "$TOKEN" ]; then
    echo "✖ Failed to obtain token from registry"
    exit 1
  fi

  export TOKEN
}

# downloadVsix downloads the .vsix from the OCI registry
downloadVsix() {
  TMP_ROOT="$(mktemp -dt patapsco-remote-installer-XXXXXX)"
  MANIFEST_FILE="$TMP_ROOT/manifest.json"
  VSIX_FILE="$TMP_ROOT/$VSIX_NAME"

  echo "Downloading ${EXTENSION_ID} version [${TAG}]..."

  # 1. Fetch the OCI manifest (platform-agnostic, single manifest)
  if [ "${HAS_CURL}" == "true" ]; then
    curl -fSL --progress-bar -o "$MANIFEST_FILE" -H "Authorization: Bearer $TOKEN" \
         -H "Accept: application/vnd.oci.image.manifest.v1+json, application/vnd.oci.image.index.v1+json" \
         "https://$REG/v2/$REPO/manifests/$TAG"
  elif [ "${HAS_WGET}" == "true" ]; then
    wget --show-progress -qO "$MANIFEST_FILE" --header="Authorization: Bearer $TOKEN" \
         --header="Accept: application/vnd.oci.image.manifest.v1+json, application/vnd.oci.image.index.v1+json" \
         "https://$REG/v2/$REPO/manifests/$TAG"
  fi

  # 2. If this is an index with sub-manifests, resolve to the single manifest
  local media_type
  media_type=$(jq -r '.mediaType // empty' "$MANIFEST_FILE")

  if [[ "$media_type" == "application/vnd.oci.image.index.v1+json" ]] || \
     [[ "$(jq -r '.manifests | length // 0' "$MANIFEST_FILE" 2>/dev/null)" -gt 0 ]]; then
    # Platform-agnostic artifact — pick the first (and likely only) manifest
    local sub_digest
    sub_digest=$(jq -r '.manifests[0].digest' "$MANIFEST_FILE")
    if [ -z "$sub_digest" ] || [ "$sub_digest" = "null" ]; then
      echo "✖ Could not resolve manifest from OCI index"
      exit 1
    fi
    if [ "${DEBUG}" == "true" ]; then echo "Resolving sub-manifest: $sub_digest"; fi
    if [ "${HAS_CURL}" == "true" ]; then
      curl -fSL --progress-bar -o "$MANIFEST_FILE" -H "Authorization: Bearer $TOKEN" \
           -H "Accept: application/vnd.oci.image.manifest.v1+json" \
           "https://$REG/v2/$REPO/manifests/$sub_digest"
    elif [ "${HAS_WGET}" == "true" ]; then
      wget --show-progress -qO "$MANIFEST_FILE" --header="Authorization: Bearer $TOKEN" \
           --header="Accept: application/vnd.oci.image.manifest.v1+json" \
           "https://$REG/v2/$REPO/manifests/$sub_digest"
    fi
  fi

  # 3. Find the .vsix blob layer
  local blob_digest
  blob_digest=$(jq -r '
    .layers[]
    | select(
        (.mediaType == "application/vsix") or
        (.mediaType == "application/octet-stream") or
        (.annotations["org.opencontainers.image.title"] // "" | test("\\.vsix$"))
      )
    | .digest' "$MANIFEST_FILE" | head -1)

  if [ -z "$blob_digest" ] || [ "$blob_digest" = "null" ]; then
    # Fallback: take the first layer
    blob_digest=$(jq -r '.layers[0].digest' "$MANIFEST_FILE")
  fi

  if [ -z "$blob_digest" ] || [ "$blob_digest" = "null" ]; then
    echo "✖ Could not find .vsix blob in OCI manifest"
    if [ "${DEBUG}" == "true" ]; then
      echo "Manifest contents:"
      cat "$MANIFEST_FILE"
    fi
    exit 1
  fi

  if [ "${DEBUG}" == "true" ]; then echo "Pulling blob $blob_digest"; fi

  # 4. Download the .vsix blob
  if [ "${HAS_CURL}" == "true" ]; then
    curl -fL --progress-bar -o "$VSIX_FILE" -H "Authorization: Bearer $TOKEN" \
         "https://$REG/v2/$REPO/blobs/$blob_digest"
  elif [ "${HAS_WGET}" == "true" ]; then
    wget --show-progress -qO "$VSIX_FILE" --header="Authorization: Bearer $TOKEN" \
         "https://$REG/v2/$REPO/blobs/$blob_digest"
  fi

  if [ ! -s "$VSIX_FILE" ]; then
    echo "✖ Downloaded file is empty"
    exit 1
  fi

  echo "✓ Downloaded $VSIX_NAME ($(du -h "$VSIX_FILE" | cut -f1))"
}

# installExtension installs the .vsix into VS Code
installExtension() {
  echo "Installing ${EXTENSION_ID} into VS Code..."
  code --install-extension "$VSIX_FILE" --force
  echo "✓ Extension installed"
}

# uninstall removes the extension from VS Code
uninstall() {
  local installed
  installed=$(code --list-extensions 2>/dev/null | grep -i "^${EXTENSION_ID}$" || true)

  if [ -z "$installed" ]; then
    echo "✖ ${EXTENSION_ID} is not installed"
    exit 1
  fi

  echo "Removing ${EXTENSION_ID}..."
  code --uninstall-extension "$EXTENSION_ID"
  echo "✓ Extension removed"
}

# testInstall verifies the extension is installed
testInstall() {
  local installed
  installed=$(code --list-extensions --show-versions 2>/dev/null \
    | grep -i "^${EXTENSION_ID}@" || true)

  if [ -z "$installed" ]; then
    echo "✖ Extension not found after installation"
    exit 1
  fi

  echo "✓ $installed"
}

# fail_trap is executed if an error occurs.
fail_trap() {
  result=$?
  if [ "$result" != "0" ]; then
    echo ""
    echo "✖ Failed to install ${EXTENSION_ID:-unknown} (exit code: $result)"
    if [[ -n "${INPUT_ARGUMENTS:-}" ]]; then
      echo "  Arguments: $INPUT_ARGUMENTS"
    fi
    echo "  Re-run with --debug for more detail"
  fi
  cleanup
  exit $result
}

# help provides possible cli arguments
help() {
  echo "================================================"
  echo "Patapsco Remote Extension Installer"
  echo "================================================"
  echo "Accepted cli arguments are:"
  echo -e "\t[--help|-h ]                       ->> prints this help"
  echo -e "\t[--version|-v <desired_version>]   ->> when not defined it fetches the latest release tag"
  echo -e "\t[--debug]                          ->> enable debug logging"
  echo -e "\t[--yes|-y]                         ->> non-interactively confirm prompts"
  echo -e "\t[--uninstall]                      ->> remove the extension from VS Code"
}

# cleanup temporary files
cleanup() {
  if [[ -d "${TMP_ROOT:-}" ]]; then
    rm -rf "$TMP_ROOT"
  fi
}

main() {
  trap "fail_trap" EXIT
  set -e

  export INPUT_ARGUMENTS="${*}"
  set -u

  while [[ $# -gt 0 ]]; do
    case $1 in
      '--version'|-v)
        shift
        if [[ $# -ne 0 ]]; then
          export DESIRED_VERSION="${1}"
        else
          echo -e "✖ Please provide the desired version. e.g. --version 0.1.0"
          exit 0
        fi
        ;;
      '--debug')
        DEBUG="true"
        ;;
      '--help'|-h)
        help
        exit 0
        ;;
      '--yes'|-y)
        AUTOYES="true"
        ;;
      '--uninstall')
        UNINSTALL="true"
        ;;
      *) exit 1
        ;;
    esac
    shift
  done
  set +u

  # Handle uninstall
  if [ "${UNINSTALL:-}" == "true" ]; then
    uninstall
    exit 0
  fi

  if [ "${DEBUG}" == "true" ]; then
    set -x
  fi

  echo ""
cat <<'BANNER'
 ____       _
|  _ \ __ _| |_ __ _ _ __  ___  ___ ___
| |_) / _` | __/ _` | '_ \/ __|/ __/ _ \
|  __/ (_| | || (_| | |_) \__ \ (_| (_) |
|_|   \__,_|\__\__,_| .__/|___/\___\___/
     / \  |_ _|     |_|
    / _ \  | |  Remote
   / ___ \ | |
  /_/   \_\___|  VS Code Extension
================================================
BANNER

  echo "=> Extension: ${EXTENSION_ID}"
  echo "=> Version: ${DESIRED_VERSION:-latest}"
  echo ""

  echo "=> Checking prerequisites..."
  verifySupported
  checkDesiredVersion
  echo "=> Authenticating with registry..."
  authenticate
  checkInstalledVersion
  echo "=> Downloading extension..."
  downloadVsix
  echo "=> Installing extension..."
  installExtension
  testInstall
  cleanup

  echo ""
  echo "Get started:"
  echo "  1. Open the Patapsco Remote panel in the VS Code activity bar"
  echo "  2. Add a Patapsco server via the settings view"
  echo "  3. Create or connect to a development pod"
  echo ""
}

main "$@"
