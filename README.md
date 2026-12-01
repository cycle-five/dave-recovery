# dave-recovery

A Vencord userplugin, `DaveRecovery`, that recovers Discord voice calls from
libdave (DAVE E2EE) WASM aborts without restarting Vesktop. It is built into a
local Vencord checkout nightly and loaded by Vesktop from a symlink.
Design: [docs/superpowers/specs/2026-11-03-dave-recovery-design.md](docs/superpowers/specs/2026-11-03-dave-recovery-design.md).

**Video explainer (3 min):** [what the bug looks like, why it happens, and how the plugin recovers](https://youtu.be/cqNqNtdA_Fg). Its source is in [`video/`](video/).

## Status

Version 0.1.1. Built for one machine (Linux, Vesktop) and published as-is.

- The quick, in-place recovery works on real crashes. On 2026-12-01 it caught two that happened on their own, five minutes apart, and restored decryption in 576 ms and 450 ms; the call carried on both times. A forced crash (`armFault("commit")`) on 2026-11-30 recovered in 206 ms.
- The welcome path, the reload-and-rejoin fallback and the reload cooldown have unit tests but have not been tested live.
- The patches match Discord's web client as of 2026-11-30. Discord can change that code at any time; `patchStatus()` then stops returning `"applied"` and only the reload fallback remains.

The bug is reported upstream as [discord/libdave#21](https://github.com/discord/libdave/issues/21); the underlying library fix is [cisco/mlspp#473](https://github.com/cisco/mlspp/pull/473).

## License

GPL-3.0-or-later, the same as Vencord, whose APIs the plugin imports and into which it is compiled. See [LICENSE](LICENSE).

## Install

1. Clone upstream Vencord to `~/projects/vencord` and run `corepack pnpm install --frozen-lockfile` there (run pnpm as `COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm ...`).
2. Run the first build: `scripts/rebuild.sh`. The plugin is exported from the committed `master` of `~/projects/dave-recovery` (`REPO` and `PLUGIN_REF` override), never from the working tree. It creates `~/.local/share/vesktop-vencord/builds/<UTC>-<vencord sha>-<plugin tree hash>` and the `current` symlink. On failure it prints and notifies `Vencord rebuild failed: <step>` and leaves `current` alone.
3. Quit Vesktop. In `~/.config/vesktop/state.json` set `vencordDir` to the absolute path of `~/.local/share/vesktop-vencord/current`, for example `/home/you/.local/share/vesktop-vencord/current`; `~` is not expanded there (or use Settings > Vencord Location). Vesktop rewrites that file on exit, so edit it only while it is not running.
4. In `~/.config/vesktop/settings/settings.json` turn `autoUpdate` and `autoUpdateNotification` off. The in-app updater cannot work on a build copy; the timer is the updater.
5. Install and enable the timer. `scripts/install.sh` copies `rebuild.sh` from the committed `master` to `~/.local/lib/dave-recovery/rebuild.sh` (the unit runs that copy) and links the units; it does not enable the timer:
   ```
   scripts/install.sh
   systemctl --user daemon-reload
   systemctl --user enable --now dave-recovery-rebuild.timer
   ```
6. Start Vesktop and enable `DaveRecovery` under Plugins.

The timer runs at 04:30 (up to 15 min later). A new build takes effect on
Vesktop's next start or reload; Vesktop is never restarted automatically. The
newest 3 builds are kept. A run with no new Vencord commit and no plugin change logs `[rebuild] up to date` and builds nothing; a run that finds another rebuild holding `~/.local/share/vesktop-vencord/.rebuild.lock` exits 0.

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

- In-place presentation: `notification` (default), `modal` or `silent`. A notification is a single one, sent after the recovery: "Detected and recovered in 0.45 s".
- Restore timeout: whole seconds, 5 to 120, to wait before escalating to a reload (default 15). Read once at plugin start.
- In-place limit: whole number, 1 to 10, of recoveries per page load before reloading (default 6). Read once at plugin start.
- History: a read-only list of recent incidents.

## Escape hatch

Clear Vesktop's Vencord location (Settings > Vencord Location > reset, or remove
`vencordDir` from `~/.config/vesktop/state.json` while Vesktop is closed) and
restart. Vesktop goes back to its built-in Vencord. To stop rebuilds:
`systemctl --user disable --now dave-recovery-rebuild.timer`.

## Where to look

- Incident history: the plugin's settings page (last 50, stored in Vencord's DataStore).
- Console: DevTools lines prefixed `[DaveRecovery]`, one per line:
  - `patches applied (module evaluated)`
  - `detected <site> transition=<id|-> path=<in-place|reload>` (`detected global abort` for an error outside the guards)
  - `remediating via in-place (site=<site> transition=<id|->)`
  - `restored in <ms>ms (in-place)`
  - `escalating: <reason>` (reason is `global`, `limit`, `forced` or `timeout`)
  - `reload skipped: not in a voice channel (reason=<reason>)`
  - `reload refused: cooldown`
  - `reload already scheduled (reason=<reason>)`
  - `reloading (reason=<reason>)`
  - `rejoining voice channel`
  - `restored after reload in <ms>ms`
  - `unconfirmed after reload (30000ms)`
  - `fault armed for next <site> (path=<in-place|reload>)`
- Rebuild log: `journalctl --user -u dave-recovery-rebuild`.
