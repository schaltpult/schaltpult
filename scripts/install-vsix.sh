#!/bin/sh
# Install the Schaltpult VSIX into server-side VSCodium (Remote-SSH extension host).
# Run ON the server, from a source checkout or next to the VSIX:
#   sh scripts/install-vsix.sh [path/to/schaltpult-<ver>.vsix]
# An explicit VSIX path is installed as-is; only the default
# (version-derived) VSIX is rebuilt when its inputs are newer.
# Override CLI detection:  CODIUM_CLI=/path/to/codium sh scripts/install-vsix.sh
# In a source checkout (package.json + src/) the VSIX is rebuilt first when it
# is missing or older than its inputs (src/, media/, MARKETPLACE.md, configs, lockfile).
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
# A checkout keeps this script in scripts/; a standalone copy sits next to the
# VSIX, where the script directory itself is the root candidate.
if [ "$(basename -- "$SCRIPT_DIR")" = "scripts" ]; then
  ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
  CHECKOUT=1
else
  ROOT=$SCRIPT_DIR
  CHECKOUT=0
fi

# Identity comes from package.json when it is beside the script. A standalone
# copy next to the VSIX has no manifest, so keep the release identity.
EXT_ID=""
if [ -f "$ROOT/package.json" ] && command -v node >/dev/null 2>&1; then
  EXT_ID=$(cd "$ROOT" && node -p "require('./package.json').publisher + '.' + require('./package.json').name" 2>/dev/null || true)
fi
[ -n "$EXT_ID" ] || EXT_ID="schaltpult-dev.schaltpult"

# Default VSIX name tracks the packaged version: .vsix-version holds the last
# built counter version (npm run package writes it; package.json is untouched),
# falling back to package.json before the first build. Re-read after any rebuild.
read_ext_ver() {
  if [ -f "$ROOT/.vsix-version" ]; then
    tr -d '[:space:]' < "$ROOT/.vsix-version"
    return
  fi
  ver=""
  if [ -f "$ROOT/package.json" ] && command -v node >/dev/null 2>&1; then
    if [ -f "$ROOT/scripts/package-version.mjs" ]; then
      ver=$(cd "$ROOT" && node --input-type=module -e "import { readBuildVersion } from './scripts/package-version.mjs'; process.stdout.write(readBuildVersion(process.cwd()));" 2>/dev/null || true)
    fi
    [ -n "$ver" ] || ver=$(cd "$ROOT" && node -p "require('./package.json').version" 2>/dev/null || true)
  fi
  [ -n "$ver" ] || ver=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$ROOT/package.json" 2>/dev/null | head -n 1)
  printf '%s' "$ver"
}

# The default VSIX path: artifacts/ in a checkout, beside the script standalone.
vsix_default_path() {
  if [ "$CHECKOUT" -eq 1 ]; then
    if command -v node >/dev/null 2>&1 && [ -f "$ROOT/scripts/package-version.mjs" ]; then
      path=$(cd "$ROOT" && node --input-type=module -e "import { readBuildVersion, vsixArtifactPath } from './scripts/package-version.mjs'; const root = process.cwd(); process.stdout.write(vsixArtifactPath(root, readBuildVersion(root)));" 2>/dev/null || true)
      if [ -n "$path" ]; then
        printf '%s\n' "$path"
        return
      fi
    fi
    printf '%s\n' "$ROOT/artifacts/schaltpult-$EXT_VER.vsix"
  else
    printf '%s\n' "$ROOT/schaltpult-$EXT_VER.vsix"
  fi
}

EXT_VER=$(read_ext_ver)
[ -n "$EXT_VER" ] || EXT_VER="0.1.0"
EXPLICIT_VSIX=0
[ -n "${1:-}" ] && EXPLICIT_VSIX=1
VSIX=${1:-$(vsix_default_path)}
case $VSIX in /*) ;; *) VSIX=$PWD/$VSIX ;; esac

say() { printf '%s\n' "$*"; }

# Rebuild from source when the VSIX is missing or stale.
if [ "$EXPLICIT_VSIX" -eq 1 ]; then
  [ -f "$VSIX" ] || { echo "!! VSIX not found: $VSIX" >&2; exit 1; }
  say "==> Explicit VSIX given — installing as-is (rebuild skipped)"
elif [ -f "$ROOT/package.json" ]; then
  rebuild=0
  if [ ! -f "$VSIX" ]; then
    rebuild=1
    say "==> VSIX not found: $VSIX"
  else
    newer=$(cd "$ROOT" && find src media MARKETPLACE.md package.json \
      package-lock.json webpack.config.js tsconfig.json .vscodeignore \
      scripts/package-vsix.mjs scripts/package-version.mjs scripts/lib/exec.mjs scripts/lib/fonts.mjs \
      -newer "$VSIX" -print 2>/dev/null || true)
    if [ -n "$newer" ]; then
      rebuild=1
      say "==> Inputs newer than $(basename "$VSIX"):"
      say "    $(printf '%s' "$newer" | tr '\n' ' ')"
    fi
  fi
  if [ "$rebuild" -eq 0 ]; then
    say "==> Rebuild not needed: $(basename "$VSIX") is up to date"
  fi
  if [ "$rebuild" -eq 1 ]; then
    command -v npm >/dev/null 2>&1 || { echo "!! rebuild needed but npm is not in PATH" >&2; exit 1; }
    if [ ! -x "$ROOT/node_modules/.bin/vsce" ]; then
      say "==> Build dependencies missing — installing"
      if [ -f "$ROOT/package-lock.json" ]; then
        (cd "$ROOT" && npm ci --no-fund --no-audit)
      else
        (cd "$ROOT" && npm install --no-fund --no-audit)
      fi
    fi
    say "==> Rebuilding (npm run package)"
    (cd "$ROOT" && npm run package)
    EXT_VER=$(read_ext_ver)
    [ -n "$EXT_VER" ] || EXT_VER="0.1.0"
    VSIX=$(vsix_default_path)
    [ -f "$VSIX" ] || { echo "!! rebuild did not produce $VSIX" >&2; exit 1; }
  fi
else
  say "==> No source checkout (package.json absent) — skipping rebuild check"
fi

[ -f "$VSIX" ] || { echo "!! VSIX not found: $VSIX" >&2; exit 1; }

# Locate a VSCodium CLI. Server install dirs win over a desktop `codium` on PATH:
# a remote window loads extensions from ~/.vscodium-server, not ~/.codium. Two
# server layouts: the devserver build (bin/<commit>/bin/codium-server, what
# Open Remote - SSH installs) and the CLI-managed server (cli/servers/...).
CLI=${CODIUM_CLI:-}
if [ -z "$CLI" ]; then
  for pat in \
    "$HOME/.vscodium-server/cli/servers/"*"/server/bin/codium-server" \
    "$HOME/.codium-server/cli/servers/"*"/server/bin/codium-server" \
    "$HOME/.vscodium-server/bin/"*"/bin/codium-server" \
    "$HOME/.codium-server/bin/"*"/bin/codium-server" \
    "$HOME/.vscode-server/cli/servers/"*"/server/bin/code-server" \
    "$HOME/.vscode-server/bin/"*"/bin/code-server" \
    "$HOME/.vscodium-server/bin/"*"/bin/codium" \
    "$HOME/.codium-server/bin/"*"/bin/codium"; do
    for c in $pat; do
      [ -x "$c" ] || continue
      if [ -z "$CLI" ] || [ "$c" -nt "$CLI" ]; then CLI=$c; fi
    done
  done
fi
if [ -z "$CLI" ]; then
  CLI=$(command -v codium 2>/dev/null || true)
fi

if [ -n "$CLI" ]; then
  # The CLI install goes through the server's own extension management: it keeps
  # extensions.json (the registry the extension host resolves at startup) and
  # .obsolete (pending deletions) consistent with the folders on disk.
  CLI_VERSION=$("$CLI" --version 2>/dev/null | head -n 1 || true)
  say "==> VSCodium CLI: $CLI (${CLI_VERSION:-version unknown})"
  say "==> Installing $VSIX"
  "$CLI" --install-extension "$VSIX" --force
  if "$CLI" --list-extensions --show-versions 2>/dev/null | grep -F "$EXT_ID@"; then
    say "==> OK: $EXT_ID installed."
    say "==> Reload the remote window (Developer: Reload Window), then open the Schaltpult view in the Activity Bar."
    exit 0
  fi
  echo "!! install ran but $EXT_ID is not in --list-extensions output" >&2
  exit 1
fi

# No CLI anywhere — stage and validate the replacement in the destination
# filesystem BEFORE touching any previous installation (B07: an invalid
# archive must never delete a working install).
say "==> No VSCodium CLI found — manual extraction fallback"
EXT_DIR=
for d in "$HOME/.vscodium-server/extensions" "$HOME/.codium-server/extensions" \
         "$HOME/.vscodium/extensions" "$HOME/.codium/extensions"; do
  [ -d "$d" ] && { EXT_DIR=$d; break; }
done
if [ -z "$EXT_DIR" ]; then
  EXT_DIR=$HOME/.vscodium-server/extensions
  mkdir -p "$EXT_DIR"
  say "==> No extensions dir found; created $EXT_DIR (set CODIUM_CLI if your layout differs)"
fi
command -v unzip >/dev/null 2>&1 || { echo "!! unzip is required for the manual fallback" >&2; exit 1; }

# Copying a folder behind the extension management service's back leaves two of
# its files stale unless we maintain them ourselves: extensions.json must name
# the folder being installed (the extension host resolves each entry with
# fs.access at startup and a dangling entry keeps the whole host from starting),
# and .obsolete must not name it (listed folders are deleted on the next
# cleanup). Both are JSON, so a JS runtime is required: node on PATH or the
# server's bundled node. Checked before anything on disk is touched.
NODE=$(command -v node 2>/dev/null || true)
if [ -z "$NODE" ]; then
  for n in "$HOME/.vscodium-server/bin/"*/node "$HOME/.codium-server/bin/"*/node \
           "$HOME/.vscode-server/bin/"*/node; do
    [ -x "$n" ] || continue
    [ -z "$NODE" ] || [ "$n" -nt "$NODE" ] && NODE=$n
  done
fi
[ -n "$NODE" ] || { echo "!! manual fallback needs node (PATH or the server's bundled node) to update the extension registry; set CODIUM_CLI instead" >&2; exit 1; }
REGISTRY_JS='
const fs = require("fs"), path = require("path");
const [dir, id, folder, version, mode] = process.argv.slice(1);
const key = id.toLowerCase();
const obsoletePath = path.join(dir, ".obsolete");
if (fs.existsSync(obsoletePath)) {
  const obsolete = JSON.parse(fs.readFileSync(obsoletePath, "utf8"));
  const kept = Object.fromEntries(Object.entries(obsolete).filter(([name]) => !name.toLowerCase().startsWith(key + "-")));
  if (Object.keys(kept).length !== Object.keys(obsolete).length) {
    if (Object.keys(kept).length) fs.writeFileSync(obsoletePath, JSON.stringify(kept));
    else fs.rmSync(obsoletePath);
    console.log("==> Registry: cleared pending-deletion marks for " + id + " in .obsolete");
  }
}
if (mode === "register") {
  const registryPath = path.join(dir, "extensions.json");
  let entries = [];
  if (fs.existsSync(registryPath)) {
    entries = JSON.parse(fs.readFileSync(registryPath, "utf8"));
    if (!Array.isArray(entries)) throw new Error(registryPath + " is not a JSON array");
  }
  const location = { $mid: 1, path: path.join(dir, folder), scheme: "file" };
  const index = entries.findIndex((e) => typeof e?.identifier?.id === "string" && e.identifier.id.toLowerCase() === key);
  const entry = { identifier: { id }, version, location, relativeLocation: folder };
  if (index < 0) entries.push(entry);
  else entries[index] = { ...entries[index], version, location, relativeLocation: folder };
  fs.writeFileSync(registryPath, JSON.stringify(entries));
  console.log("==> Registry: extensions.json lists " + id + "@" + version + " at " + folder);
}
'
registry() { "$NODE" -e "$REGISTRY_JS" "$EXT_DIR" "$EXT_ID" "$(basename "$DEST")" "$ARC_VER" "$1"; }

# Owned staging dir on the destination filesystem; the EXIT trap is the only
# cleanup path, so every failure below leaves prior installs untouched.
STAGE=$(mktemp -d "$EXT_DIR/.schaltpult-stage.XXXXXX") || { echo "!! could not create staging dir in $EXT_DIR" >&2; exit 1; }
BACKUP=
trap 'rm -rf "$STAGE" ${BACKUP:+"$BACKUP"}' EXIT

fail_stage() { echo "!! $*" >&2; exit 1; }

unzip -oq "$VSIX" 'extension/*' -d "$STAGE" \
  || fail_stage "could not extract $(basename "$VSIX")"
MANIFEST="$STAGE/extension/package.json"
[ -f "$MANIFEST" ] || fail_stage "archive has no extension/package.json"
ARC_PUB=$(sed -n 's/.*"publisher": *"\([^"]*\)".*/\1/p' "$MANIFEST" | head -n 1)
ARC_NAME=$(sed -n 's/.*"name": *"\([^"]*\)".*/\1/p' "$MANIFEST" | head -n 1)
ARC_VER=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$MANIFEST" | head -n 1)
[ -n "$ARC_PUB" ] && [ -n "$ARC_NAME" ] && [ -n "$ARC_VER" ] \
  || fail_stage "manifest is missing publisher, name, or version"
[ "$ARC_PUB.$ARC_NAME" = "$EXT_ID" ] \
  || fail_stage "archive identity $ARC_PUB.$ARC_NAME does not match $EXT_ID"
# The single host/browser/Windows bridge bundle every platform loads.
[ -f "$STAGE/extension/dist/extension.js" ] \
  || fail_stage "archive is missing the dist/extension.js runtime bundle"
if find "$STAGE" -type l | grep -q .; then
  fail_stage "archive contains unexpected symlinks"
fi

# Destination name comes from the validated archive manifest, not the source
# checkout, so the install matches what the archive actually contains.
DEST=$EXT_DIR/$ARC_PUB.$ARC_NAME-$ARC_VER

# Atomic promotion: back up a same-version destination, promote the staged
# tree by rename, restore the backup if promotion fails.
if [ -e "$DEST" ]; then
  BACKUP=$EXT_DIR/.schaltpult-backup.$$
  mv "$DEST" "$BACKUP" || fail_stage "could not back up existing $DEST"
fi
if mv "$STAGE/extension" "$DEST"; then
  if [ -n "$BACKUP" ]; then
    rm -rf "$BACKUP"
    BACKUP=
  fi
  rm -rf "$STAGE"
else
  echo "!! promotion of the staged install into $DEST failed" >&2
  if [ -n "$BACKUP" ]; then
    if mv "$BACKUP" "$DEST"; then
      BACKUP=
      say "==> Restored previous install from backup"
    else
      echo "!! could not restore backup $BACKUP into $DEST" >&2
      echo "!! previous install preserved at $BACKUP" >&2
      # Keep the backup — the EXIT trap must not delete the only surviving
      # copy of the prior install.
      BACKUP=
    fi
  fi
  exit 1
fi

# The registry must switch to the promoted folder before the old folders go, so
# the next extension-host start never sees an entry whose folder is gone.
registry register || { echo "!! installed at $DEST but the extension registry was not updated (see above)" >&2; exit 1; }

# Obsolete versions are removed only after the replacement is complete.
removed=0
for old in "$EXT_DIR/$EXT_ID"-*; do
  [ "$old" = "$DEST" ] && continue
  if [ -d "$old" ]; then
    rm -rf "$old"
    say "==> Removed previous install: $old"
    removed=1
  fi
done
if [ "$removed" -eq 0 ]; then
  say "==> No previous version found to remove"
fi
say "==> Installed at $DEST"
say "==> Reload the remote window (Developer: Reload Window), then open the Schaltpult view in the Activity Bar."
