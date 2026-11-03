# DaveRecovery — design

Date: 2026-11-03. Status: approved direction (operator handed off: "take it away").
For one user (the operator), on one machine (`method`, Vesktop 1.6.8 on Linux).

## Why

Discord voice/video calls in Vesktop freeze a few times a week. Everyone else's
audio and video stop, while the operator's own video keeps going. Only a renderer reload fixes it.

The root cause was captured and proven on 2026-11-03. Full write-up:
`~/.local/state/vesktop-freeze/libdave-issue-draft.md`. Evidence:
`~/.local/state/vesktop-freeze/evidence-excerpt-redacted.log`.

1. On a membership change (someone left), libdave's `Session::ProcessCommit`
   threw a C++ exception. What threw is unknown.
2. Discord's production libdave WASM is built **without C++ exception catching**
   (no wasm tag section, no JS EH wrappers). The function-try-block that should
   turn the error into `failed_t` is dead code, so the throw becomes
   `abort()`, which surfaces as `WebAssembly.RuntimeError: Aborted(undefined)`.
3. In Discord's client (`web.48946ead1e279bd2.js`), the call site is:
   ```js
   prepareMLSCommitTransition(e,t,n){let i=this.mlsSession.ProcessCommit(t),r=null!=i.rosterUpdate;
     r&&this.prepareSecureFramesRatchets(e,this.mlsSession.GetProtocolVersion()),
     i.ignored||n(r,this.mlsSession.GetProtocolVersion(),i.rosterUpdate)}
   ```
   The exception escapes, and the callback `n` never runs. Had it run with
   `r=false`, Discord's own code would have recovered:
   `warn("Failed to process MLS commit for transition ID …")` →
   `_flagMLSInvalidCommitWelcome(id)` (sends **opcode 31**; disconnects after
   5 consecutive) → `_handleSecureFramesInit(version)` (reset, new key package). The
   gateway then removes and re-adds us to the MLS group with fresh keys, all
   without leaving the voice channel.
4. Instead, the transition is never recorded. The gateway's "execute
   transition 64" is answered with `Transition ID 64 not found, ignoring`, and every
   inbound frame fails to decrypt until reload.

The WASM module is a page-lifetime singleton (`eK`). Its `ABORT` flag (`x`) is
read only at module start-up, so calls into the instance keep working after an
abort. That is what makes in-place recovery plausible. The cost is that an abort
skips unwinding: the shadow-stack pointer isn't restored, and destructors don't
run. A few aborts per page lifetime should be tolerable, but not unlimited.

## What it is

A Vencord **userplugin**, `DaveRecovery`, loaded by Vesktop from a Vencord
build made on this machine, plus the tooling that keeps that build current.

**Operator's words:** it notices the crash itself and fixes it without asking. The
operator sees "DAVE Decryption Discrepancy Detected… Remediating… Restored". If the fix is fast
enough, a modal would be "an awkward imposition".

## Goals

1. **In-place recovery (primary).** Convert a libdave abort at the three
   message-processing call sites into the result Discord's code already handles
   as failure, so Discord's own opcode-31 recovery runs. Stay in the call.
2. **Fallback recovery.** If in-place recovery isn't available (patch didn't
   apply), didn't work (not restored within a timeout), or has been used too
   often this page lifetime, reload the renderer and get back into the same voice
   channel.
3. **Tell the operator, proportionately.** A non-blocking notification for the fast
   path and a modal for the reload path, using the three-stage wording.
4. **Leave a record.** Every incident is logged with a `[DaveRecovery]` prefix
   to the console (so it lands in `~/.local/state/vesktop-chromium.log`) and kept
   in a short persisted history.
5. **Testable on demand.** A fault-injection trigger exercises the *real* abort in
   the real module, so recovery can be proven without waiting days.
6. **Self-maintaining build.** A nightly rebuild from upstream Vencord, swapped in
   only on success. Vesktop's built-in copy remains the escape hatch.

## Non-goals

- Fixing libdave or Discord's client (that's the upstream issue).
- The separate "one member silent" symptom. It's uncaptured and may be a different mechanism.
- Packaging for anyone else, upstreaming to Vencord, or Equicord.
- Other platforms, browsers, or the native Discord client.

## Anti-goals (a failure even if it "works")

- **A false positive that disrupts a healthy call.** A reload must never fire unless
  an abort was actually observed. Timers and heuristics may *escalate* a known
  incident but never *start* one.
- **A nightly rebuild that leaves Discord broken or plugin-less.** A failed
  build changes nothing. A build that doesn't contain the plugin is a failed build.
- **Silent loss of protection.** If Discord changes its code and the patches stop
  applying, the operator is told at startup, and the fallback still works.
- **Hand-written JSON or brittle magic.** Keep the code small, typed and readable.

## Behaviour

### Detection

There are two independent signals, and only an observed abort counts:
- **D1, patched call sites (primary).** The wrapped `ProcessCommit`,
  `ProcessWelcome` and `ProcessProposals` catch a thrown error. Only
  `WebAssembly.RuntimeError` whose message starts with `Aborted(` is treated as
  an incident. Anything else is rethrown unchanged.
- **D2, global listener (fallback).** A `window` `error` /
  `unhandledrejection` listener that sees a `RuntimeError` with `Aborted(`,
  meaning an abort somewhere not wrapped, or the patches didn't apply. It goes
  straight to the reload path.

The `Transition ID … not found, ignoring` warning is a useful *confirmation* to
log, but it is not a trigger.

### In-place recovery (fast path, after D1)

Return the failure value Discord already handles:

| Call site | JS shape on failure | What Discord then does |
|---|---|---|
| `ProcessCommit(t)` | `{failed: true, ignored: false, rosterUpdate: null}` | warn, op 31, `_handleSecureFramesInit` |
| `ProcessWelcome(t)` | `null` | op 31, `_sendMLSKeyPackage` |
| `ProcessProposals(e)` | `null` | sends nothing, so the following commit fails with "without queued proposals", which goes through the `ProcessCommit` path |

These shapes come from libdave's `bindings_wasm.cpp` and the minified client.
The builder must confirm them against the live objects.

**"Restored"** is the first successful MLS result after the incident: a
`ProcessWelcome` returning non-null, or a `ProcessCommit` with a non-null
`rosterUpdate`. Record the time taken.

**Escalation to reload** happens when either:
- it isn't restored within **15 s** (setting), or
- this is the **4th** in-place recovery in this page lifetime (default limit 3,
  a setting), because each abort leaks shadow stack. At the limit, go straight
  to the reload path.

### Reload path (slow path)

1. Record `{voiceChannelId, guildId, reason, startedAt}` in `sessionStorage`.
2. Show the modal: "DAVE Decryption Discrepancy Detected", then "Remediating…".
3. Reload the renderer (`location.reload()`).
4. On plugin start, if a pending record exists: wait for Discord to be ready.
   - If not back in that voice channel within a few seconds, rejoin it.
     Whether Discord auto-rejoins after a reload is **unknown**: verify it, and keep the
     rejoin either way, guarded so it never double-joins.
   - Show "Restored" (modal or notification) on the first successful MLS result.
   - Clear the record. Records older than 2 min are discarded, never acted on.
5. **Loop guard (added while planning):** at most one automatic reload per
   10 min. Inside that window, the modal says `Repeated DAVE failures — not
   reloading automatically` and nothing reloads.
6. **Never move the operator:** rejoin only if the record has a channel *and*
   the operator is currently in no voice channel.

### Notifying

| Path | Default presentation |
|---|---|
| In-place | Non-blocking notification: "DAVE Decryption Discrepancy Detected — remediating…", updated or followed by "Restored (1.2 s)" |
| Reload | Modal with the three stages, the last one after reload |
| Patches not applied (startup) | A notification saying in-place recovery is unavailable and the reload fallback is active |

A setting chooses the in-place presentation: `notification` (default), `modal`
or `silent`. This is my call. The operator's "awkward imposition" comment suggests
non-blocking by default, and the setting makes it reversible.

### Record

- Console lines: `[DaveRecovery] detected <site> transition=<id>`,
  `remediating via <in-place|reload>`, `restored in <ms>` / `escalating: <reason>`.
- A persisted ring buffer (Vencord DataStore, last 50) with
  `{at, site, transitionId?, path, outcome, ms}`. A small read-only list in the
  plugin's settings is enough.

### Fault injection (testing)

- An exposed function, callable from DevTools as `Vencord.Plugins.plugins.DaveRecovery.armFault("commit")`
  (also `"welcome"` and `"proposals"`). It makes the **next real call** at that
  site pass a corrupted copy of its input bytes to the real libdave. That gives a
  genuine C++ throw and a genuine abort in the live module, then the plugin's own
  handling. Single-shot, never persisted, off on reload, and it expires after 10 min
  so a forgotten arm can't fire in an unrelated later call. The corrupted input
  is a single `0xff` byte, which no MLS message parses as.
- Also a way to force the reload path (`armFault("commit", {path: "reload"})`) to test it.
- ⚠️ This crashes the live libdave instance. The operator asked for a heads-up
  before any live run.

## The build (how it gets made)

These were decided with the operator:
- A plain upstream Vencord checkout on this machine, with the plugin added as a
  userplugin. Vesktop's `vencordDir` points at our build. The operator loved this.
- A nightly timer pulls upstream and rebuilds, and the result is **swapped in only if
  the build succeeds**. A failure leaves yesterday's build in place and sends a desktop
  notification.
- Escape hatch: clearing `vencordDir` returns Vesktop to its built-in Vencord.

Layout (my call; the builder may adjust names):
- `~/projects/dave-recovery`: this repo (plugin source, scripts, systemd units, docs).
- `~/projects/vencord`: upstream clone, `origin` = `Vendicated/Vencord`, branch `main`.
- `~/projects/vencord/src/userplugins/daveRecovery/`: the plugin, **not a
  symlink**. Either the plugin directory copied in by the build script, or
  a nested clone of this repo. Esbuild resolves symlinks to their real path,
  which can break Vencord's import aliases. Vencord gitignores `src/userplugins`.
- `~/.local/share/vesktop-vencord/builds/<UTC-timestamp>-<vencord-sha>/`:
  each successful build's `vencordDesktopMain.js`, `vencordDesktopPreload.js`,
  `vencordDesktopRenderer.js` and `vencordDesktopRenderer.css` (+ maps). That set
  is what Vesktop's `isValidVencordInstall` requires.
- `~/.local/share/vesktop-vencord/current` → symlink to the newest good build.
  Swapped atomically (`ln -sfn` to a temp name, then `mv -T`). Keep the last 3.
- Vesktop `vencordDir` = `/home/lothrop/.local/share/vesktop-vencord/current`.
  This lives in `~/.config/vesktop/state.json`, is read once at startup, and
  Vesktop rewrites state.json on exit. Set it through Vesktop's UI (Settings › Vencord
  Location) or edit it while Vesktop is not running.

Rebuild script (`scripts/rebuild.sh`, run by `dave-recovery-rebuild.timer`, nightly):
1. `git -C ~/projects/vencord pull --ff-only`. Refresh the plugin from this repo.
2. `pnpm install --frozen-lockfile` and `pnpm build` (non-standalone). pnpm isn't
   installed. Vencord pins `pnpm@12.15.0`, and corepack 0.36.0 ships with node
   24.22.1 (nvm, user-owned), so use it without sudo.
3. Verify: the four files exist, **and** the renderer bundle contains the plugin's
   name. Otherwise the build counts as failed.
4. Copy to a new `builds/` dir, swap `current`, prune old builds.
5. On any failure: leave `current` alone, `notify-send` the reason, exit non-zero.
6. A successful swap takes effect on Vesktop's next start or reload. Don't restart
   Vesktop automatically.

🪤 **Vencord's in-app updater.** A non-standalone build uses Vencord's *git*
updater, rooted at `join(__dirname, "..")`. With builds under `builds/`, that's
not a git repo, so the in-app updater just fails, and nothing can overwrite our build.
Turn Vencord's `autoUpdate` and `autoUpdateNotification` off (both currently
on in `~/.config/vesktop/settings/settings.json`), because the timer is the updater.
Verify this rather than assume it.

Facts to rely on: Vesktop 1.6.8's bundled Vencord is `8d64c8b`, which was upstream
HEAD on 2026-11-03, so the switch involves no version jump. Vencord's plugin glob
imports every non-`_`/`.` entry under `src/userplugins`.

## Patches (for the builder)

- Vencord patch `find` strings must be stable and unique. Candidates:
  `"[TAG] Transition ID "` (DaveSessionManager) or `this.mlsSession.ProcessCommit(`.
- Use `\i` for minified identifiers. Wrap each call as
  `$self.guard("commit", () => this.mlsSession.ProcessCommit(t), FAILED_COMMIT)`.
  Keep the logic in plugin code, not in the replacement string.
- If a patch doesn't apply, Vencord logs it. The plugin should also detect it at
  start (for example, a flag set by the replaced code the first time it runs is
  not enough on its own, because it only runs in a call). Find Vencord's
  patch-applied signal.

## Testing

- **Unit (no Discord):** the incident state machine (detect → in-place → restored
  / timeout → escalate; limit counter; reload record lifecycle and expiry) is pure
  TypeScript, tested with `node:test`. The error classifier (only
  `RuntimeError`/`Aborted(` counts) is tested the same way.
- **Build:** the rebuild script, run with a failing step (e.g. a bad
  `pnpm build`), leaves `current` unchanged.
- **Live (operator present, heads-up first):**
  1. Switch Vesktop to the custom build. Confirm Vencord works, the plugin is
     enabled, and the patches applied.
  2. In a voice channel with a second participant (e.g. the operator's phone),
     `armFault("commit")`, then have the phone leave or join to force a commit.
     Expect: one `Aborted(undefined)` in the log, `Failed to process MLS commit`,
     `Flagging invalid MLS commit/welcome`, then a welcome, and the phone's audio and
     video keep or resume playing. Notification shows "Restored".
  3. The same for `"welcome"` (join a channel with the fault armed).
  4. The reload path, forced. Confirm we end up back in the channel, with no double join.
  5. Nightly rebuild run by hand, then Vesktop restart onto it.

## Left to the builder

Names, file layout inside the plugin, how notifications and the modal are
built (Vencord's notification, toast and modal utilities), how to find
the voice channel and rejoin (Vencord's common stores and actions), and how the
plugin detects its patches applied. Any change that contradicts an anti-goal
comes back to the operator.
