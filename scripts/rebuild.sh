#!/usr/bin/env bash
# Nightly Vencord rebuild with the DaveRecovery userplugin.
# Swaps $OUT_ROOT/current only after a verified good build; any failure leaves
# the previous build in place, notifies, and exits 1.
set -Eeuo pipefail

VENCORD_SRC="${VENCORD_SRC:-$HOME/projects/vencord}"
# The plugin is exported from a committed ref, never from the working tree.
# PLUGIN_SRC (a plain directory) overrides that; the tests use it.
REPO="${REPO:-$HOME/projects/dave-recovery}"
PLUGIN_REF="${PLUGIN_REF:-master}"
PLUGIN_SRC="${PLUGIN_SRC:-}"
OUT_ROOT="${OUT_ROOT:-$HOME/.local/share/vesktop-vencord}"
PNPM="${PNPM:-corepack pnpm}"
SKIP_PULL="${SKIP_PULL:-}"
NOTIFY="${NOTIFY-notify-send}"
KEEP=3

export COREPACK_ENABLE_DOWNLOAD_PROMPT=0

step="startup"
dest=""
tmp=""
cleanup() { if [ -n "$tmp" ]; then rm -rf "$tmp"; fi; }
trap cleanup EXIT
on_err() {
  trap - ERR
  echo "Vencord rebuild failed: $step" >&2
  # A half-made build dir must never be mistaken for a good one.
  if [ -n "$dest" ]; then rm -rf "$dest"; fi
  if [ -n "$NOTIFY" ]; then
    "$NOTIFY" "Vencord rebuild failed" "$step" || true
  fi
  exit 1
}
trap on_err ERR

step="take lock"
mkdir -p "$OUT_ROOT"
exec 9>"$OUT_ROOT/.rebuild.lock"
if ! flock -n 9; then
  echo "[rebuild] another rebuild holds the lock; exiting"
  exit 0
fi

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

step="read vencord sha"
sha="$(git -C "$VENCORD_SRC" rev-parse --short HEAD)"

tmp="$(mktemp -d)"
if [ -n "$PLUGIN_SRC" ]; then
  step="hash plugin dir"
  plugin_dir="$PLUGIN_SRC"
  # Deterministic archive of the directory, hashed from a file (no pipeline to mask).
  (cd "$PLUGIN_SRC" && tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner -cf "$tmp/plugin.tar" .)
  sum="$(sha1sum < "$tmp/plugin.tar")"
  plugin_hash="${sum:0:7}"
else
  step="export plugin from $PLUGIN_REF"
  git -C "$REPO" archive "$PLUGIN_REF" plugin/daveRecovery | tar -x -C "$tmp" || on_err
  plugin_dir="$tmp/plugin/daveRecovery"
  step="hash plugin tree"
  plugin_hash="$(git -C "$REPO" rev-parse --short "$PLUGIN_REF:plugin/daveRecovery")"
fi
[ -n "$plugin_hash" ]

step="check for changes"
suffix="-$sha-$plugin_hash"
if [ -L "$OUT_ROOT/current" ]; then
  cur_target="$(readlink "$OUT_ROOT/current")"
  if [ -d "$cur_target" ] && [[ "$cur_target" == *"$suffix" ]]; then
    echo "[rebuild] up to date"
    exit 0
  fi
fi

step="copy plugin"
mkdir -p "$VENCORD_SRC/src/userplugins/daveRecovery"
rsync -a --delete "$plugin_dir/" "$VENCORD_SRC/src/userplugins/daveRecovery/"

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

step="create build dir"
builds="$OUT_ROOT/builds"
mkdir -p "$builds"
# Names are second-granular; wait for a fresh second instead of colliding.
while :; do
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  cand="$builds/$stamp$suffix"
  # Any build from this second counts: prune orders by name, so stamps must be unique.
  taken=0
  for e in "$builds/$stamp"-*; do
    if [ -e "$e" ]; then taken=1; fi
  done
  [ "$taken" -eq 0 ] && break
  sleep 1
done
mkdir "$cand"
dest="$cand"   # from here on, a failure removes this half-made dir
for f in "${files[@]}"; do
  cp "dist/$f" "$dest/"
done
for m in dist/vencordDesktop*.map; do
  if [ -e "$m" ]; then cp "$m" "$dest/"; fi
done

step="re-verify build dir"
for f in "${files[@]}"; do
  [ -f "$dest/$f" ]
done
grep -q DaveRecovery "$dest/vencordDesktopRenderer.js"

step="swap current"
ln -sfn "$dest" "$OUT_ROOT/current.tmp"
mv -T "$OUT_ROOT/current.tmp" "$OUT_ROOT/current"

# The swap is done: from here on everything is best-effort and exit is 0.
trap - ERR
dest_kept="$dest"
dest=""
set +e
echo "Vencord rebuild ok: $dest_kept"
shopt -s nullglob
all=("$builds"/*/)   # glob order is lexical, oldest first
target="$(readlink "$OUT_ROOT/current")" || target="$dest_kept"
excess=$(( ${#all[@]} - KEEP ))
for ((i = 0; i < excess; i++)); do
  d="${all[$i]%/}"
  [ "$d" = "$target" ] && continue
  rm -rf "$d" || echo "[rebuild] warn: could not prune $d" >&2
done
exit 0
