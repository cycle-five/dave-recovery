#!/usr/bin/env bash
# Nightly Vencord rebuild with the DaveRecovery userplugin.
# Swaps $OUT_ROOT/current only after a verified good build; any failure leaves
# the previous build in place, notifies, and exits 1.
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VENCORD_SRC="${VENCORD_SRC:-$HOME/projects/vencord}"
PLUGIN_SRC="${PLUGIN_SRC:-$SCRIPT_DIR/../plugin/daveRecovery}"
OUT_ROOT="${OUT_ROOT:-$HOME/.local/share/vesktop-vencord}"
PNPM="${PNPM:-corepack pnpm}"
SKIP_PULL="${SKIP_PULL:-}"
NOTIFY="${NOTIFY-notify-send}"
KEEP=3

export COREPACK_ENABLE_DOWNLOAD_PROMPT=0

step="startup"
on_err() {
  trap - ERR
  echo "Vencord rebuild failed: $step" >&2
  if [ -n "$NOTIFY" ]; then
    "$NOTIFY" "Vencord rebuild failed" "$step" || true
  fi
  exit 1
}
trap on_err ERR

uses_corepack=0
case "$PNPM" in corepack*) uses_corepack=1 ;; esac

step="find node"
# Distro nodejs may lack corepack, so fall back to nvm in that case too.
need_nvm=0
command -v node >/dev/null 2>&1 || need_nvm=1
if [ "$uses_corepack" -eq 1 ] && ! command -v corepack >/dev/null 2>&1; then need_nvm=1; fi
if [ "$need_nvm" -eq 1 ] && [ -s "$HOME/.nvm/nvm.sh" ]; then
  # nvm.sh returns non-zero internally; suspend errexit and the ERR trap.
  set +eEu
  trap - ERR
  # shellcheck disable=SC1091
  . "$HOME/.nvm/nvm.sh"
  nvm use --silent default
  set -eEu
  trap on_err ERR
fi
command -v node >/dev/null 2>&1

step="find corepack"
if [ "$uses_corepack" -eq 1 ]; then
  command -v corepack >/dev/null 2>&1
fi

if [ -z "$SKIP_PULL" ]; then
  step="git pull"
  git -C "$VENCORD_SRC" pull --ff-only
fi

step="copy plugin"
mkdir -p "$VENCORD_SRC/src/userplugins/daveRecovery"
rsync -a --delete "$PLUGIN_SRC/" "$VENCORD_SRC/src/userplugins/daveRecovery/"

step="enter vencord dir"
cd "$VENCORD_SRC"

step="pnpm install"
$PNPM install --frozen-lockfile

# Stale output must never satisfy the verification below.
step="clear stale dist"
rm -f dist/vencordDesktop*

step="pnpm build"
$PNPM build

step="verify build output"
files=(vencordDesktopMain.js vencordDesktopPreload.js vencordDesktopRenderer.js vencordDesktopRenderer.css)
for f in "${files[@]}"; do
  [ -f "dist/$f" ]
done
grep -q DaveRecovery dist/vencordDesktopRenderer.js

step="read vencord sha"
sha="$(git rev-parse --short HEAD)"

step="create build dir"
builds="$OUT_ROOT/builds"
mkdir -p "$builds"
# Names are second-granular; wait for a fresh second instead of colliding.
while :; do
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  dest="$builds/$stamp-$sha"
  [ -e "$dest" ] || break
  sleep 1
done
mkdir "$dest"
for f in "${files[@]}"; do
  cp "dist/$f" "$dest/"
done
for m in dist/vencordDesktop*.map; do
  if [ -e "$m" ]; then cp "$m" "$dest/"; fi
done

step="swap current"
ln -sfn "$dest" "$OUT_ROOT/current.tmp"
mv -T "$OUT_ROOT/current.tmp" "$OUT_ROOT/current"

# The swap is done: from here on everything is best-effort and exit is 0.
trap - ERR
set +e
echo "Vencord rebuild ok: $dest"
shopt -s nullglob
all=("$builds"/*/)   # glob order is lexical, oldest first
target="$(readlink "$OUT_ROOT/current")" || target="$dest"
excess=$(( ${#all[@]} - KEEP ))
for ((i = 0; i < excess; i++)); do
  d="${all[$i]%/}"
  [ "$d" = "$target" ] && continue
  rm -rf "$d" || echo "[rebuild] warn: could not prune $d" >&2
done
exit 0
