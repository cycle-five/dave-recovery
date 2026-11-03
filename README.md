# dave-recovery

A Vencord userplugin, `DaveRecovery`, that recovers Discord voice calls from
libdave (DAVE E2EE) WASM aborts without restarting Vesktop. It is built into a
local Vencord checkout nightly and loaded by Vesktop from a symlink.
Design: [docs/superpowers/specs/2026-11-03-dave-recovery-design.md](docs/superpowers/specs/2026-11-03-dave-recovery-design.md).

## Install

1. Clone upstream Vencord to `~/projects/vencord` and run `corepack pnpm install --frozen-lockfile` there (run pnpm as `COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm ...`).
2. Run the first build: `scripts/rebuild.sh`. It creates `~/.local/share/vesktop-vencord/builds/<UTC>-<sha>` and the `current` symlink. On failure it prints and notifies `Vencord rebuild failed: <step>` and leaves `current` alone.
3. Quit Vesktop. In `~/.config/vesktop/state.json` set `vencordDir` to `/home/lothrop/.local/share/vesktop-vencord/current` (or use Settings > Vencord Location). Vesktop rewrites that file on exit, so edit it only while it is not running.
4. In `~/.config/vesktop/settings/settings.json` turn `autoUpdate` and `autoUpdateNotification` off. The in-app updater cannot work on a build copy; the timer is the updater.
5. Enable the timer:
   ```
   mkdir -p ~/.config/systemd/user
   ln -sf ~/projects/dave-recovery/systemd/dave-recovery-rebuild.{service,timer} ~/.config/systemd/user/
   systemctl --user daemon-reload
   systemctl --user enable --now dave-recovery-rebuild.timer
   ```
6. Start Vesktop and enable `DaveRecovery` under Plugins.

The timer runs at 04:30 (up to 15 min later). A new build takes effect on
Vesktop's next start or reload; Vesktop is never restarted automatically. The
newest 3 builds are kept.

## Testing a recovery: `armFault`

In DevTools (Ctrl+Shift+I):

```js
Vencord.Plugins.plugins.DaveRecovery.armFault("commit")   // or "welcome", "proposals"
Vencord.Plugins.plugins.DaveRecovery.armFault("commit", {path: "reload"})  // force the reload path
```

The next real call at that site gets a corrupted input (one `0xff` byte).

**WARNING: this deliberately crashes the live libdave instance.** Your current
voice call will break until the plugin recovers it. Run it only when you are
ready to be disconnected. The arm is single-shot, not persisted, and expires after 10 minutes.

## Settings

Plugin settings in Vesktop:

- In-place presentation: `notification` (default), `modal` or `silent`.
- Restore timeout: seconds to wait before escalating to a reload (default 15).
- In-place limit: recoveries per page load before reloading (default 3).
- History: a read-only list of recent incidents.

## Escape hatch

Clear Vesktop's Vencord location (Settings > Vencord Location > reset, or remove
`vencordDir` from `~/.config/vesktop/state.json` while Vesktop is closed) and
restart. Vesktop goes back to its built-in Vencord. To stop rebuilds:
`systemctl --user disable --now dave-recovery-rebuild.timer`.

## Where to look

- Incident history: the plugin's settings page (last 50, stored in Vencord's DataStore).
- Console: DevTools lines prefixed `[DaveRecovery]` (`detected`, `remediating via`, `restored in`, `escalating`).
- Rebuild log: `journalctl --user -u dave-recovery-rebuild`.
