#!/usr/bin/env bash
# Self-contained tests for scripts/rebuild.sh: temp dirs, fake git repo, stub pnpm.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(dirname "$HERE")"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

fails=0
ok() { echo "ok - $1"; }
nok() { echo "not ok - $1"; fails=$((fails + 1)); }

# Stub pnpm: `build` writes the four dist files; env flags force failures.
cat > "$TMP/pnpm-stub" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
case "${1:-}" in
  install) exit 0 ;;
  build)
    [ "${STUB_FAIL:-}" = build ] && { echo "stub: build failed" >&2; exit 1; }
    mkdir -p dist
    body="renderer"
    [ "${STUB_NO_PLUGIN:-}" = 1 ] || body="renderer DaveRecovery"
    echo main > dist/vencordDesktopMain.js
    echo preload > dist/vencordDesktopPreload.js
    echo "$body" > dist/vencordDesktopRenderer.js
    echo css > dist/vencordDesktopRenderer.css
    ;;
  *) exit 2 ;;
esac
STUB
chmod +x "$TMP/pnpm-stub"

PLUGIN="$TMP/plugin/daveRecovery"
mkdir -p "$PLUGIN"
echo "export default {}" > "$PLUGIN/index.tsx"
echo "x" > "$PLUGIN/extra.ts"

SRC="$TMP/vencord"
mkdir -p "$SRC"
git -C "$SRC" init -q
git -C "$SRC" -c commit.gpgsign=false -c user.name=t -c user.email=t@t commit -q --allow-empty -m init
SHA="$(git -C "$SRC" rev-parse --short HEAD)"

OUT="$TMP/out"

n=0
bump() { n=$((n + 1)); echo "$n" > "$PLUGIN/ver"; }  # new plugin content => new build (else "up to date")

run() { # extra env assignments as args
  env VENCORD_SRC="$SRC" PLUGIN_SRC="$PLUGIN" OUT_ROOT="$OUT" PNPM="$TMP/pnpm-stub" \
      SKIP_PULL=1 NOTIFY="" "$@" bash "$REPO/scripts/rebuild.sh" >"$TMP/stdout" 2>"$TMP/stderr"
}

cur() { readlink "$OUT/current" 2>/dev/null || echo none; }

# 1. success
bump
if run && t="$(cur)" && [[ "$t" == "$OUT"/builds/*-"$SHA"-??????? ]] \
   && [ -f "$t/vencordDesktopMain.js" ] && [ -f "$t/vencordDesktopPreload.js" ] \
   && [ -f "$t/vencordDesktopRenderer.js" ] && [ -f "$t/vencordDesktopRenderer.css" ]; then
  ok "success: current points at builds/<stamp>-$SHA-<hash> with all four files"
else nok "success: current points at builds/<stamp>-$SHA-<hash> with all four files"; fi
good="$(cur)"

# 1b. second run with nothing changed builds nothing
nb="$(ls "$OUT/builds" | wc -l)"
if run && [ "$(cur)" = "$good" ] && [ "$(ls "$OUT/builds" | wc -l)" -eq "$nb" ] \
   && grep -q "up to date" "$TMP/stdout"; then
  ok "up to date: second run with no changes exits 0 and creates no new build dir"
else nok "up to date: second run with no changes exits 0 and creates no new build dir"; fi

# 1c. the build uses the committed ref, not the working tree
PR="$TMP/pluginrepo"
mkdir -p "$PR/plugin/daveRecovery"
git -C "$PR" init -q -b master
echo "export const v = 'A'" > "$PR/plugin/daveRecovery/index.tsx"
git -C "$PR" add -A
git -C "$PR" -c commit.gpgsign=false -c user.name=t -c user.email=t@t commit -q -m a
TREE="$(git -C "$PR" rev-parse --short master:plugin/daveRecovery)"
echo "export const v = 'B'" > "$PR/plugin/daveRecovery/index.tsx"   # uncommitted
if run PLUGIN_SRC= REPO="$PR" PLUGIN_REF=master && t="$(cur)" && [[ "$t" == *-"$SHA"-"$TREE" ]] \
   && grep -q "'A'" "$SRC/src/userplugins/daveRecovery/index.tsx" \
   && ! grep -q "'B'" "$SRC/src/userplugins/daveRecovery/index.tsx"; then
  ok "builds from the committed ref, not the working tree"
else nok "builds from the committed ref, not the working tree"; cat "$TMP/stderr"; fi

# 1d. a concurrent run while the lock is held exits 0 without building
bump
before="$(cur)"; nb="$(ls "$OUT/builds" | wc -l)"
exec 8>"$OUT/.rebuild.lock"
flock -n 8
if run && [ "$(cur)" = "$before" ] && [ "$(ls "$OUT/builds" | wc -l)" -eq "$nb" ] \
   && grep -q "holds the lock" "$TMP/stdout"; then
  ok "lock held: concurrent run exits 0 without building"
else nok "lock held: concurrent run exits 0 without building"; fi
exec 8>&-
good="$(cur)"

# 2. build fails
bump
if ! run STUB_FAIL=build && [ "$(cur)" = "$good" ] && grep -q "Vencord rebuild failed: pnpm build" "$TMP/stderr"; then
  ok "build failure: non-zero exit, current unchanged, reason on stderr"
else nok "build failure: non-zero exit, current unchanged, reason on stderr"; fi

# 3. plugin missing from bundle
bump
if ! run STUB_NO_PLUGIN=1 && [ "$(cur)" = "$good" ]; then
  ok "plugin absent from renderer: non-zero exit, current unchanged"
else nok "plugin absent from renderer: non-zero exit, current unchanged"; fi

# 5. plugin copied in, deletions propagate (before the prune case)
rm "$PLUGIN/extra.ts"
bump
if run && [ -f "$SRC/src/userplugins/daveRecovery/index.tsx" ] \
   && [ ! -e "$SRC/src/userplugins/daveRecovery/extra.ts" ]; then
  ok "plugin copied into userplugins and deletions propagate"
else nok "plugin copied into userplugins and deletions propagate"; fi

# 4. keep newest 3 (script waits for a fresh second rather than colliding)
for _ in 1 2 3 4 5; do bump; run || true; done
shopt -s nullglob
dirs=("$OUT"/builds/*/)
t="$(cur)"
found=0
for d in "${dirs[@]}"; do [ "${d%/}" = "$t" ] && found=1; done
if [ "${#dirs[@]}" -eq 3 ] && [ "$found" -eq 1 ]; then
  ok "prune: exactly 3 builds remain and current is among them"
else nok "prune: ${#dirs[@]} builds remain, current found=$found"; fi


# 6. prune failure after a successful swap is non-fatal (undeletable old dir)
if [ "$(id -u)" -eq 0 ]; then
  echo "ok - prune failure after a successful swap still exits 0 # skip (root)"
else
  mkdir -p "$OUT/builds/20200101T000000Z-aaaaaaa/sub"
  echo x > "$OUT/builds/20200101T000000Z-aaaaaaa/sub/f"
  chmod 555 "$OUT/builds/20200101T000000Z-aaaaaaa/sub"
  bump
  before="$(cur)"
  if run && [ "$(cur)" != "$before" ] && [ -d "$OUT/builds/20200101T000000Z-aaaaaaa" ] \
     && grep -q "could not prune" "$TMP/stderr"; then
    ok "prune failure after a successful swap still exits 0 and current points at the new build"
  else nok "prune failure after a successful swap still exits 0 and current points at the new build"; fi
  chmod -R u+w "$OUT/builds/20200101T000000Z-aaaaaaa"
fi

# 7. nvm fallback: node absent from PATH, real ~/.nvm/nvm.sh must supply it
if [ ! -s "$HOME/.nvm/nvm.sh" ]; then
  echo "ok - nvm fallback finds node # skip (no nvm)"
else
  # PATH holding only the tools the script needs, deliberately without node.
  NONODE="$TMP/nonode-bin"; mkdir -p "$NONODE"
  for t in bash env git rsync mkdir cp rm ln mv date sleep readlink grep dirname cat uname sed tr tail head ls sort awk wc find xargs basename cut tac printf test expr flock tar sha1sum mktemp; do
    p="$(command -v "$t" 2>/dev/null)" && ln -sf "$p" "$NONODE/$t"
  done
  bump
  before="$(cur)"
  if env -i HOME="$HOME" PATH="$NONODE" VENCORD_SRC="$SRC" PLUGIN_SRC="$PLUGIN" \
       OUT_ROOT="$OUT" PNPM="$TMP/pnpm-stub" SKIP_PULL=1 NOTIFY="" \
       bash "$REPO/scripts/rebuild.sh" 2>"$TMP/stderr" && [ "$(cur)" != "$before" ]; then
    ok "nvm fallback finds node when PATH lacks it"
  else nok "nvm fallback finds node when PATH lacks it"; cat "$TMP/stderr"; fi
fi

# 8. node on PATH but no corepack (Arch nodejs): nvm fallback must supply corepack.
# Offline: COREPACK_ENABLE_NETWORK=0 makes `corepack pnpm install` fail fast, so we
# prove the script got past "find node"/"find corepack" and really ran nvm's corepack
# (failing at "pnpm install" is the expected, network-free outcome).
nvm_has_corepack=0
if [ -s "$HOME/.nvm/nvm.sh" ]; then
  if env -i HOME="$HOME" PATH="$NONODE" bash -c '. "$HOME/.nvm/nvm.sh"; nvm use --silent default; command -v corepack' >/dev/null 2>&1; then
    nvm_has_corepack=1
  fi
fi
if [ ! -s "$HOME/.nvm/nvm.sh" ]; then
  echo "ok - corepack missing from a PATH that has node -> nvm fallback provides corepack # skip (no nvm)"
elif [ "$nvm_has_corepack" -ne 1 ]; then
  echo "ok - corepack missing from a PATH that has node -> nvm fallback provides corepack # skip (nvm default lacks corepack)"
elif [ ! -x /usr/bin/node ]; then
  echo "ok - corepack missing from a PATH that has node -> nvm fallback provides corepack # skip (no /usr/bin/node)"
else
  HASNODE="$TMP/hasnode-bin"; mkdir -p "$HASNODE"
  for t in "$NONODE"/*; do [ -e "$t" ] && ln -sf "$(readlink -f "$t")" "$HASNODE/$(basename "$t")"; done
  ln -sf /usr/bin/node "$HASNODE/node"
  rc=0
  bump
  env -i HOME="$HOME" PATH="$HASNODE" VENCORD_SRC="$SRC" PLUGIN_SRC="$PLUGIN" \
      OUT_ROOT="$OUT" PNPM="corepack pnpm" SKIP_PULL=1 NOTIFY="" COREPACK_ENABLE_NETWORK=0 \
      bash "$REPO/scripts/rebuild.sh" 2>"$TMP/stderr" || rc=$?
  if [ "$rc" -ne 0 ] && grep -q "Vencord rebuild failed: pnpm install" "$TMP/stderr" \
     && ! grep -qE "failed: find (node|corepack)" "$TMP/stderr"; then
    ok "corepack missing from a PATH that has node -> nvm fallback provides corepack"
  else nok "corepack missing from a PATH that has node -> nvm fallback provides corepack"; cat "$TMP/stderr"; fi
fi

[ "$fails" -eq 0 ]
