#!/usr/bin/env bash
# Install the nightly rebuild: the script runs from a copy of the COMMITTED master
# (never the working tree), and the units are linked into the user manager.
# Does NOT enable the timer; do that after merging:
#   systemctl --user daemon-reload && systemctl --user enable --now dave-recovery-rebuild.timer
set -Eeuo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LIB_DIR="${LIB_DIR:-$HOME/.local/lib/dave-recovery}"
UNIT_DIR="${UNIT_DIR:-$HOME/.config/systemd/user}"

mkdir -p "$LIB_DIR" "$UNIT_DIR"

tmp="$(mktemp "$LIB_DIR/.rebuild.sh.XXXXXX")"
trap 'rm -f "$tmp"' EXIT
git -C "$REPO" show master:scripts/rebuild.sh > "$tmp"
chmod 755 "$tmp"
mv -f "$tmp" "$LIB_DIR/rebuild.sh"

for u in dave-recovery-rebuild.service dave-recovery-rebuild.timer; do
  ln -sfn "$REPO/systemd/$u" "$UNIT_DIR/$u"
done

echo "installed $LIB_DIR/rebuild.sh and linked units into $UNIT_DIR"
echo "timer not enabled; run: systemctl --user daemon-reload && systemctl --user enable --now dave-recovery-rebuild.timer"
