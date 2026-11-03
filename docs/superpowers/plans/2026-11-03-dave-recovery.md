# DaveRecovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Vencord userplugin that turns Discord's libdave WASM abort into the failure result Discord already recovers from (opcode 31), falls back to a guarded reload, tells the operator proportionately, and ships from a nightly, swap-on-success Vencord build.

**Architecture:** All decision logic lives in pure TypeScript under `plugin/daveRecovery/core/`, tested with `node:test`, with no Vencord, DOM or Discord imports. `plugin/daveRecovery/index.tsx` is thin wiring: Vencord patches, settings, flux, UI and storage. `scripts/rebuild.sh` builds upstream Vencord with the plugin copied in and swaps `current` only on success.

**Tech Stack:** TypeScript (Vencord userplugin, esbuild via Vencord's build), Node 24.22.1 built-in type stripping plus `node:test`, bash, systemd user units, `corepack pnpm` (Vencord pins `pnpm@12.15.0`).

**Spec:** `docs/superpowers/specs/2026-11-03-dave-recovery-design.md`. Read it first. It holds the root-cause evidence and the verbatim minified call sites.

## Global Constraints

- **Erasable TypeScript only in `core/`:** no `enum`, `namespace`, parameter properties or `import =`. Use `import type` for types. Relative imports include the `.ts` extension (`./classify.ts`). Node 24 runs these files directly.
- `core/` imports nothing from `@api/*`, `@utils/*`, `@webpack*`, `@components/*`, React, `window` or `document`. It's standard JS plus `WebAssembly.RuntimeError`.
- The plugin `name` is exactly `DaveRecovery`, the directory `daveRecovery`, and the patch `find` exactly `"[TAG] Transition ID "`.
- Copy (exact strings):
  - In-place notification: title `DAVE Decryption Discrepancy Detected`, body `Remediating…`.
  - Restore notification: title `DAVE Decryption Restored`, body `Restored in {s} s`, with one decimal.
  - Modal stage labels: `DAVE Decryption Discrepancy Detected` → `Remediating…` → `Restored`.
  - Unconfirmed after reload: `Could not confirm restoration`.
  - Reload refused by cooldown: `Repeated DAVE failures — not reloading automatically`.
  - Patch missing: title `DaveRecovery: in-place recovery unavailable`, body `Discord's code changed; the reload fallback is still active.`
  - Console prefix: `[DaveRecovery]`.
- Defaults:
  - restore timeout 15 000 ms
  - in-place limit 3 per page
  - reload record max age 120 000 ms
  - auto-reload cooldown 600 000 ms
  - fault arm TTL 600 000 ms
  - history size 50
  - delay before `location.reload()` 1 500 ms
  - rejoin check 5 000 ms after `CONNECTION_OPEN`
  - post-reload confirmation window 30 000 ms
- Failure values: commit → `{ failed: true, ignored: false, rosterUpdate: null }` (a fresh object per call); welcome → `null`; proposals → `null`.
- Only an error that is a `WebAssembly.RuntimeError` (or has `name === "RuntimeError"`) **and** whose message starts with `Aborted(` is an incident. Everything else is rethrown untouched.
- The fault input is `new Uint8Array([0xff])`. One byte can't be parsed as any MLS message, so libdave throws, which in this build means a real abort.
- Bash: `set -euo pipefail`. Never assign a pipeline into a bare `var=$(…)` without handling its failure (this estate's characteristic defect).
- Paths: `VENCORD_SRC=~/projects/vencord`, `OUT_ROOT=~/.local/share/vesktop-vencord`, builds `OUT_ROOT/builds/<UTC %Y%m%dT%H%M%SZ>-<vencord short sha>`, the `OUT_ROOT/current` symlink, keep the newest 3.
- Run pnpm as `COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm …`.
- Every commit message ends with exactly these two lines, and no other `Co-Authored-By`:
  ```
  Claude-Session: https://claude.ai/code/session_017zqkEBCHZqeMzQ8mPipNDH
  Co-Authored-By: Claude & Lothrop (cycle.five@proton.me)
  ```
- Tasks 1–5 are **delegated** (subagents write code, then a review). Tasks 6–7 are **direct ops** in the main session: they touch the operator's running Vesktop, and every live step that crashes or restarts Discord is announced to the operator first.

## Review Focus

1. **A non-libdave error inside a guarded call** (a `TypeError` in Discord's code, or a `RuntimeError: unreachable`) must propagate unchanged and must never be swallowed or turned into a failure value. Tested in Task 3 (`guard rethrows non-abort errors`).
2. **Reload loops.** If every join aborts, the fallback must not reload more than once per 10 min. After that, the operator sees the cooldown message and nothing reloads. Tested in Task 2 (`canAutoReload`).
3. **Rejoining after a reload must never move the operator.** Rejoin only if the record has a channel *and* the operator is in no voice channel at check time. Tested in Task 2 (`shouldRejoin`).
4. **A fault armed and forgotten** must not fire in an unrelated call much later. Arms expire after 10 min. Tested in Task 2 (`fault arm expires`).
5. **Two aborts in one incident** (proposals, then the commit that follows) are one incident: one notification, and each abort counts toward the limit. Tested in Task 1 (`second abort folds into pending incident`).

---

### Task 1: Repo scaffold, classifier, failure values, incident tracker *(delegated)*

**Files:**
- Create: `package.json`, `.gitignore`, `plugin/daveRecovery/core/types.ts`, `plugin/daveRecovery/core/classify.ts`, `plugin/daveRecovery/core/failureValues.ts`, `plugin/daveRecovery/core/incidents.ts`
- Test: `tests/core/classify.test.ts`, `tests/core/failureValues.test.ts`, `tests/core/incidents.test.ts`

**Interfaces:**
- Produces, in `core/types.ts`:
  ```ts
  export type Site = "commit" | "welcome" | "proposals";
  export type Path = "in-place" | "reload";
  export type EscalationReason = "global" | "limit" | "forced" | "timeout";
  export type Outcome = "pending" | "restored" | "escalated" | "unconfirmed";
  export interface Incident { id: number; at: number; site: Site | "global"; transitionId: number | null;
    path: Path; outcome: Outcome; ms: number | null; reason: EscalationReason | null; aborts: number; }
  export interface Decision { path: Path; incident: Incident; isNew: boolean; reason: EscalationReason | null; }
  ```
- `core/classify.ts`: `isLibdaveAbort(err: unknown): boolean` and `isLibdaveAbortEvent(message: string | undefined, error: unknown): boolean`. The event form is true if `error` qualifies *or* `message` contains `RuntimeError: Aborted(`.
- `core/failureValues.ts`: `failureValueFor(site: Site): unknown` and `isSuccessResult(site: Site, result: unknown): boolean`. Commit is a success iff `result.rosterUpdate != null`. Welcome is a success iff `result != null`. Proposals is never a success.
- `core/incidents.ts`: `class IncidentTracker` with `constructor(opts: { restoreTimeoutMs: number; inPlaceLimit: number; now: () => number })`, `onAbort(site: Site | "global", transitionId: number | null, force?: Path): Decision`, `onMlsSuccess(): Incident | null`, `onTimeoutCheck(): Incident | null`, `get pending(): Incident | null`, `get inPlaceCount(): number`.

- [ ] **Step 1: Scaffold.** `package.json`: `{"name":"dave-recovery","version":"0.1.0","private":true,"type":"module","scripts":{"test":"node --test \"tests/**/*.test.ts\""}}`. `.gitignore`: `node_modules/`.
- [ ] **Step 2: Write the failing tests**
  ```ts
  // classify.test.ts
  test("libdave abort is recognised", () => assert.equal(isLibdaveAbort(new WebAssembly.RuntimeError("Aborted(undefined). Build with -sASSERTIONS for more info.")), true));
  test("other wasm traps are not", () => assert.equal(isLibdaveAbort(new WebAssembly.RuntimeError("unreachable")), false));
  test("plain Error with Aborted( is not", () => assert.equal(isLibdaveAbort(new Error("Aborted(x)")), false));
  test("name-typed RuntimeError counts", () => assert.equal(isLibdaveAbort({ name: "RuntimeError", message: "Aborted(undefined)" }), true));
  test("non-objects are not", () => { for (const v of [null, undefined, "Aborted(", 7]) assert.equal(isLibdaveAbort(v), false); });
  test("event message fallback", () => {
    assert.equal(isLibdaveAbortEvent("Uncaught RuntimeError: Aborted(undefined). Build with -sASSERTIONS for more info.", undefined), true);
    assert.equal(isLibdaveAbortEvent("Uncaught TypeError: x is undefined", undefined), false);
  });
  // failureValues.test.ts
  test("commit failure shape", () => { assert.deepEqual(failureValueFor("commit"), { failed: true, ignored: false, rosterUpdate: null });
    assert.notEqual(failureValueFor("commit"), failureValueFor("commit")); });
  test("welcome and proposals fail as null", () => { assert.equal(failureValueFor("welcome"), null); assert.equal(failureValueFor("proposals"), null); });
  test("success detection", () => {
    assert.equal(isSuccessResult("commit", { failed: false, ignored: false, rosterUpdate: {} }), true);
    assert.equal(isSuccessResult("commit", { failed: true, ignored: false, rosterUpdate: null }), false);
    assert.equal(isSuccessResult("welcome", {}), true); assert.equal(isSuccessResult("welcome", null), false);
    assert.equal(isSuccessResult("proposals", {}), false);
  });
  // incidents.test.ts: a fake clock `let t = 1000; const now = () => t;`, tracker with { restoreTimeoutMs: 15000, inPlaceLimit: 3, now }
  test("first abort goes in-place", …)               // path "in-place", isNew true, reason null, inPlaceCount 1, pending.outcome "pending"
  test("restore records elapsed ms", …)              // t += 1200; onMlsSuccess() → outcome "restored", ms 1200; pending null
  test("success with nothing pending is null", …)
  test("timeout escalates at exactly 15000 ms", …)   // t += 14999 → onTimeoutCheck() null; t += 1 → outcome "escalated", reason "timeout", path "reload"
  test("4th in-place abort escalates for limit", …)  // three abort+restore cycles, then onAbort → path "reload", reason "limit"
  test("global abort reloads without counting", …)   // onAbort("global", null) → path "reload", reason "global", inPlaceCount 0
  test("forced reload", …)                           // onAbort("commit", 7, "reload") → path "reload", reason "forced", incident.transitionId 7
  test("second abort folds into pending incident", …) // abort proposals, then abort commit: same incident.id, isNew false, aborts 2, inPlaceCount 2
  ```
- [ ] **Step 3: Run them to verify they fail.** Run `npm test`. Expected: FAIL, modules not found.
- [ ] **Step 4: Implement the three modules** to the interfaces above. A pending incident is the only state that `onMlsSuccess` and `onTimeoutCheck` act on. Folding happens only while an incident is `pending`. A fold that reaches the limit escalates that same incident with reason `"limit"`.
- [ ] **Step 5: Run the tests to verify they pass.** Run `npm test`. Expected: all pass.
- [ ] **Step 6: Commit:** `feat: incident model, abort classifier, libdave failure values`.

### Task 2: Reload record, rejoin and cooldown rules, fault injector *(delegated)*

**Files:**
- Create: `plugin/daveRecovery/core/reload.ts`, `plugin/daveRecovery/core/fault.ts`
- Test: `tests/core/reload.test.ts`, `tests/core/fault.test.ts`

**Interfaces:**
- Consumes: `Site`, `Path` and `EscalationReason` from `core/types.ts`.
- Produces, in `core/reload.ts`:
  ```ts
  export interface ReloadRecord { v: 1; site: Site | "global"; transitionId: number | null; reason: EscalationReason;
    voiceChannelId: string | null; startedAt: number; }
  export function encodeReloadRecord(r: ReloadRecord): string;
  export function decodeReloadRecord(raw: string | null, now: number, maxAgeMs?: number /* 120000 */): ReloadRecord | null;
  export function canAutoReload(lastReloadAt: number | null, now: number, cooldownMs?: number /* 600000 */): boolean;
  export function shouldRejoin(record: ReloadRecord, currentVoiceChannelId: string | null): boolean;
  ```
- In `core/fault.ts`:
  `export const FAULT_INPUT: Uint8Array` (= `[0xff]`) and `class FaultInjector`, with `constructor(now: () => number, ttlMs?: number /* 600000 */)`, `arm(site: Site, opts?: { path?: Path }): void`, and `take(site: Site): { site: Site; path: Path } | null`.

- [ ] **Step 1: Write the failing tests**
  ```ts
  test("record round-trips", …)                                // decode(encode(r), r.startedAt + 1000) deepEquals r
  test("record rejects junk", …)  // null for: null, "", "{", JSON with v:2, missing reason, voiceChannelId:5
  test("record expires after 120 s", …)                        // now = startedAt + 120001 → null; startedAt + 120000 → record
  test("record from the future is rejected", …)                // now = startedAt - 1 → null
  test("canAutoReload cooldown", …)  // (null, t) true; (t, t + 599999) false; (t, t + 600000) true
  test("shouldRejoin only into a channel when in none", …)
  // ({voiceChannelId:"1"}, null) true; ({…"1"}, "1") false; ({…"1"}, "2") false; ({voiceChannelId:null}, null) false
  test("fault take is single-shot and per-site", …)
  // arm("commit"); take("welcome") null; take("commit") {site:"commit",path:"in-place"}; take("commit") null
  test("fault path option", …)                                 // arm("commit",{path:"reload"}) → take path "reload"
  test("re-arm replaces", …)                                   // arm commit then arm welcome → take("commit") null
  test("fault arm expires", …)                                 // arm at t; t += 600001 → take null
  test("fault input is one 0xff byte", …)                      // assert.deepEqual([...FAULT_INPUT], [0xff])
  ```
- [ ] **Step 2: Run them to verify they fail.** Run `npm test`. Expected: the new files FAIL.
- [ ] **Step 3: Implement both modules.** The decoder validates every field's type and `v === 1`. It never throws.
- [ ] **Step 4: Run the tests to verify they pass.** Run `npm test`. Expected: all pass.
- [ ] **Step 5: Commit:** `feat: reload record, rejoin/cooldown rules, fault injector`.

### Task 3: Guard and patch definitions *(delegated)*

**Files:**
- Create: `plugin/daveRecovery/core/guard.ts`, `plugin/daveRecovery/core/patches.ts`
- Test: `tests/core/guard.test.ts`, `tests/core/patches.test.ts`

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces, in `core/guard.ts`:
  ```ts
  export interface GuardDeps { tracker: IncidentTracker; faults: FaultInjector;
    onDecision(d: Decision): void; onRestored(i: Incident): void; onSuccess(site: Site): void; log(msg: string): void; }
  export function createGuard(deps: GuardDeps):
    <R>(site: Site, transitionId: number | null, input: unknown, call: (input: unknown) => R) => R;
  ```
  Behaviour: `take(site)`. If armed, call with `FAULT_INPUT` and remember the arm's path. On a return, if `isSuccessResult`: first, if the tracker has a pending incident, `onRestored(tracker.onMlsSuccess()!)`; then always `onSuccess(site)`. Then return the result. On a throw, if `!isLibdaveAbort(err)`, rethrow; otherwise `d = tracker.onAbort(site, transitionId, arm?.path === "reload" ? "reload" : undefined)`, `onDecision(d)`, and return `failureValueFor(site)`. Log one `[DaveRecovery]` line per abort: `detected <site> transition=<id|-> path=<path>`.
- In `core/patches.ts`: `export const DAVE_FIND = "[TAG] Transition ID "` and `export const DAVE_REPLACEMENTS: ReadonlyArray<{ match: RegExp; replace: string }>`, three entries, using Vencord's `\i` and `$self`:
  - commit: `/(prepareMLSCommitTransition\((\i),(\i),\i\)\{let \i=)this\.mlsSession\.ProcessCommit\(\3\)/` → `$1$self.guard("commit",$2,$3,b=>this.mlsSession.ProcessCommit(b))`
  - welcome: `/(processMLSWelcome\((\i),(\i),\i\)\{let \i=)this\.mlsSession\.ProcessWelcome\(\3\)/` → `$1$self.guard("welcome",$2,$3,b=>this.mlsSession.ProcessWelcome(b))`
  - proposals: `/(processMLSProposals\((\i),\i\)\{let \i=)this\.mlsSession\.ProcessProposals\(\2\)/` → `$1$self.guard("proposals",null,$2,b=>this.mlsSession.ProcessProposals(b))`

- [ ] **Step 1: Write the failing tests**
  ```ts
  // patches.test.ts: canonicalise exactly as Vencord does:
  const canon = (re: RegExp) => new RegExp(re.source.replaceAll(/(\\*)\\i/g, (m, e) => e.length % 2 === 0 ? `${e}(?:[A-Za-z_$][\\w$]*)` : m.slice(1)), re.flags);
  // Fixture, verbatim from Discord build 660103 (web.48946ead1e279bd2.js):
  const SRC = 'processMLSProposals(e,t){let n=this.mlsSession.ProcessProposals(e);n&&t(n)}prepareMLSCommitTransition(e,t,n){let i=this.mlsSession.ProcessCommit(t),r=null!=i.rosterUpdate;r&&this.prepareSecureFramesRatchets(e,this.mlsSession.GetProtocolVersion()),i.ignored||n(r,this.mlsSession.GetProtocolVersion(),i.rosterUpdate)}processMLSWelcome(e,t,n){let i=this.mlsSession.ProcessWelcome(t);i&&this.prepareSecureFramesRatchets(e,this.mlsSession.GetProtocolVersion()),n(null!=i,this.mlsSession.GetProtocolVersion(),i)}';
  test("each replacement matches exactly once", …)   // for each r: SRC.match(new RegExp(canon(r.match).source, "g")).length === 1
  test("commit rewrite", …)    // output includes 'prepareMLSCommitTransition(e,t,n){let i=$self.guard("commit",e,t,b=>this.mlsSession.ProcessCommit(b)),r=null!=i.rosterUpdate'
  test("welcome rewrite", …)   // includes 'processMLSWelcome(e,t,n){let i=$self.guard("welcome",e,t,b=>this.mlsSession.ProcessWelcome(b));'
  test("proposals rewrite", …) // includes 'processMLSProposals(e,t){let n=$self.guard("proposals",null,e,b=>this.mlsSession.ProcessProposals(b));'
  test("rewritten module still parses", …)  // new Function(`class X{${applied}}`) does not throw
  test("renamed minified identifiers still match", …) // SRC with e→a, t→o, n→s, i→l everywhere still matches all three
  // guard.test.ts: real IncidentTracker and FaultInjector with a fake clock; deps record calls into arrays
  const abort = () => { throw new WebAssembly.RuntimeError("Aborted(undefined). Build with -sASSERTIONS for more info."); };
  test("guard passes results through", …)            // guard("commit", 1, "x", i => ({ got: i })) deepEquals { got: "x" }, no decisions
  test("guard turns abort into failure value", …)    // returns { failed: true, ignored: false, rosterUpdate: null }; onDecision called once with path "in-place"
  test("guard rethrows non-abort errors", …)         // TypeError and RuntimeError("unreachable") propagate as the same object; no decision
  test("guard reports restore on next success", …)   // abort commit; then guard("welcome", 2, w, () => ({})) → onRestored called with outcome "restored"
  test("guard reports every success via onSuccess", …) // no incident; guard("welcome", 3, w, () => ({})) → onSuccess(["welcome"]), onRestored not called; a failed commit result → no onSuccess
  test("armed fault feeds FAULT_INPUT", …)           // faults.arm("commit"); call receives FAULT_INPUT, not the real input
  test("armed reload fault forces reload", …)        // arm("commit",{path:"reload"}); call aborts → decision path "reload", reason "forced"
  ```
- [ ] **Step 2: Run them to verify they fail.** Run `npm test`. Expected: the new files FAIL.
- [ ] **Step 3: Implement `createGuard` and the patch constants.**
- [ ] **Step 4: Run the tests to verify they pass.** Run `npm test`. Expected: all pass.
- [ ] **Step 5: Commit:** `feat: libdave call guard and Vencord patch definitions`.

### Task 4: Plugin wiring and UI *(delegated)*

**Files:**
- Create: `plugin/daveRecovery/index.tsx`, `plugin/daveRecovery/ui/StageModal.tsx`, `plugin/daveRecovery/ui/HistoryList.tsx`, `plugin/daveRecovery/runtime.ts`
- One-time setup outside the repo: `~/projects/vencord`

**Interfaces:**
- Consumes: everything in `core/`.
- Produces (used by Task 6's live checks):
  - `Vencord.Plugins.plugins.DaveRecovery.armFault(site: Site, opts?: { path?: Path }): void`
  - `….guard` (patch target)
  - `….patchStatus(): "applied" | "missing" | "module-not-found"`
  - DataStore key `DaveRecovery_history`: `Incident[]`, newest first, capped at 50
  - sessionStorage keys `DaveRecovery.pendingReload` (a `ReloadRecord`) and `DaveRecovery.lastAutoReloadAt` (an epoch-ms string)

- [ ] **Step 1: Prepare a Vencord checkout.**
  - `git clone https://github.com/Vendicated/Vencord.git ~/projects/vencord`
  - `cd ~/projects/vencord && COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm install --frozen-lockfile`
  - Expected: install succeeds, and `git log -1 --format=%h` prints a hash.
  - Then `rsync -a --delete <repo>/plugin/daveRecovery/ ~/projects/vencord/src/userplugins/daveRecovery/`.
- [ ] **Step 2: Implement `index.tsx`** with `definePlugin({ name: "DaveRecovery", description, authors: [{ name: "Cycle Five", id: 0n }], settings, patches: [{ find: DAVE_FIND, replacement: DAVE_REPLACEMENTS.map(r => ({ ...r })) }], flux, start, stop, guard, armFault, patchStatus })`.
  - **Settings** (`definePluginSettings`):
    - `inPlacePresentation`, a SELECT of `notification` (default), `modal` or `silent`
    - `restoreTimeoutSeconds`, NUMBER, 15
    - `inPlaceLimit`, NUMBER, 3
    - `history`, a COMPONENT rendering `HistoryList`
  - **`guard`** is built once at module load by `createGuard`, with deps from `runtime.ts`. `onDecision` works as follows:
    - in-place and `isNew` → present (according to the setting), then `setTimeout(restoreTimeoutMs)` → `tracker.onTimeoutCheck()`, and on escalation → `startReload`.
    - reload → `startReload`.
  - **`startReload(reason)`** (in `runtime.ts`):
    1. If `!canAutoReload(lastAutoReloadAt)`, show the cooldown copy in the modal and stop.
    2. Otherwise write `ReloadRecord` with `voiceChannelId = SelectedChannelStore.getVoiceChannelId()` and set `lastAutoReloadAt`.
    3. Open `StageModal` at "Remediating…", then after 1 500 ms call `location.reload()`.
  - **On `start()`**:
    - Install `window` `error` and `unhandledrejection` listeners. When `isLibdaveAbortEvent(…)`, do `tracker.onAbort("global", null)`, then `startReload`.
    - Read and immediately delete `pendingReload`. If valid, open `StageModal` at "Remediating…" and keep the record in memory for the flux handlers.
  - **Flux:**
    - `CONNECTION_OPEN`: after 5 000 ms, if `shouldRejoin(record, SelectedChannelStore.getVoiceChannelId())`, call `selectVoiceChannel(record.voiceChannelId)` (`findByPropsLazy("selectVoiceChannel", "selectChannel")`).
    - `RTC_CONNECTION_STATE` with `state === "RTC_CONNECTED"`: on the first one per page, run `patchStatus()`. If it isn't `"applied"`, show the patch-missing notification.
  - **After a reload**, the tracker is fresh, so the signal is the guard's `onSuccess` while a post-reload record is held: the first `onSuccess("welcome" | "commit")`. Mark the modal "Restored", and append a history entry with `path: "reload"`, `outcome: "restored"` and `ms = now - record.startedAt`. If 30 000 ms pass first, the modal shows "Could not confirm restoration" and the entry has `outcome: "unconfirmed"`.
  - **In-place restore** appends `outcome: "restored"`, and shows the restore notification (or advances the modal) per the setting.
  - **`patchStatus()`**: `search(DAVE_FIND)` gives module ids; none → `"module-not-found"`. Any `getFactoryPatchedBy(id)?.has("DaveRecovery")` → `"applied"`, else `"missing"`. Both helpers come from Vencord's webpack modules (`@webpack` and `@webpack/patchWebpack`).
  - **`stop()`**: remove the listeners and clear timers.
- [ ] **Step 3: Implement `StageModal.tsx`.** It uses Vencord's `ModalRoot`, `ModalHeader`, `ModalContent` and `ModalFooter`, plus `openModal`. It shows the three stage labels and highlights the current one, and has a close button. A small module-level store lets `runtime.ts` advance the open modal.
- [ ] **Step 4: Implement `HistoryList.tsx`.** It reads `DaveRecovery_history` and lists `at` (local time), site, path, outcome and ms. It shows "No incidents" when empty.
- [ ] **Step 5: Typecheck and build.**
  - `rsync` the plugin again, then `cd ~/projects/vencord && COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm exec tsc --noEmit 2>&1 | grep -c 'userplugins/daveRecovery'`. Expected: `0`.
  - Then `corepack pnpm build`. Expected: exit 0.
  - Then `grep -c DaveRecovery dist/vencordDesktopRenderer.js`. Expected: ≥ 1.
- [ ] **Step 6: Re-run `npm test` in the plugin repo** (core is untouched). Expected: all pass.
- [ ] **Step 7: Commit:** `feat: DaveRecovery plugin wiring, stage modal, history`.

### Task 5: Rebuild script, its tests, systemd units, README *(delegated)*

**Files:**
- Create: `scripts/rebuild.sh` (executable), `tests/rebuild.test.sh` (executable), `systemd/dave-recovery-rebuild.service`, `systemd/dave-recovery-rebuild.timer`, `README.md`
- Modify: `package.json` (`test` also runs `bash tests/rebuild.test.sh`)

**Interfaces:**
- `scripts/rebuild.sh` reads these env overrides:
  - `VENCORD_SRC` (default `$HOME/projects/vencord`)
  - `PLUGIN_SRC` (default `<repo>/plugin/daveRecovery`)
  - `OUT_ROOT` (default `$HOME/.local/share/vesktop-vencord`)
  - `PNPM` (default `corepack pnpm`)
  - `SKIP_PULL=1`
  - `NOTIFY` (default `notify-send`; empty disables)
- Exit 0 means `current` now points at the new build. Non-zero means `current` is unchanged.

- [ ] **Step 1: Write the failing test `tests/rebuild.test.sh`.** It runs against temp dirs, a `git init`ed fake `VENCORD_SRC` with one commit, and a stub `PNPM` script. The stub's `build` writes the four `dist/vencordDesktop*` files and includes `DaveRecovery` in the renderer, unless `STUB_FAIL=build` or `STUB_NO_PLUGIN=1`. Cases:
  1. **Success:** `current` resolves to `builds/*-<sha>` containing all four files.
  2. **`STUB_FAIL=build`:** exit non-zero, and `current` is unchanged (same target as before).
  3. **`STUB_NO_PLUGIN=1`:** exit non-zero, and `current` is unchanged.
  4. **Five successful runs:** exactly 3 dirs remain in `builds/`, and the current target is among them.
  5. **The plugin is copied in:** `VENCORD_SRC/src/userplugins/daveRecovery/index.tsx` exists after the run, and a file deleted from `PLUGIN_SRC` is deleted there too.
- [ ] **Step 2: Run it to verify it fails.** `bash tests/rebuild.test.sh`. Expected: FAIL, script missing.
- [ ] **Step 3: Implement `scripts/rebuild.sh`.**
  - If `node` isn't on `PATH` and `~/.nvm/nvm.sh` exists, source it and `nvm use --silent default`.
  - Then: pull (`git -C "$VENCORD_SRC" pull --ff-only`, unless `SKIP_PULL`), then `rsync -a --delete` the plugin, then `$PNPM install --frozen-lockfile`, then `$PNPM build`.
  - Verify the four files exist and the renderer contains `DaveRecovery`.
  - Copy into `builds/<stamp>-<sha>`. Swap with `ln -sfn` to `current.tmp`, then `mv -T current.tmp current`. Prune to 3.
  - A failure at any step: `$NOTIFY "Vencord rebuild failed" "<step>"`, then exit 1.
  - Use `export COREPACK_ENABLE_DOWNLOAD_PROMPT=0`.
- [ ] **Step 4: Run the test to verify it passes.** `bash tests/rebuild.test.sh`. Expected: all five cases pass.
- [ ] **Step 5: Write the units.**
  - The service is `Type=oneshot`, with `ExecStart=%h/projects/dave-recovery/scripts/rebuild.sh`.
  - The timer has `OnCalendar=*-*-* 04:30:00`, `RandomizedDelaySec=15m`, `Persistent=true` and `WantedBy=timers.target`.
  - Verify with `systemd-analyze --user verify systemd/*.service systemd/*.timer`. Expected: no output.
- [ ] **Step 6: README.md.** Cover:
  - what it is (link the spec)
  - install: Task 6's steps, condensed
  - `armFault` usage, with the warning that it crashes the live libdave instance
  - the settings
  - the escape hatch (clear Vesktop's Vencord location)
  - where the incident history and the console lines are
- [ ] **Step 7: Run `npm test`.** Expected: all node tests and the rebuild test pass.
- [ ] **Step 8: Commit:** `feat: nightly swap-on-success Vencord rebuild + units + README`.

### Task 6: Deploy onto the operator's Vesktop *(direct ops, main session)*

- [ ] **Step 1:** Run `scripts/rebuild.sh` with `SKIP_PULL=1`. Expected: exit 0, and `~/.local/share/vesktop-vencord/current` has the four files.
- [ ] **Step 2: Heads-up to the operator:** Vesktop will close and restart.
  - Copy `~/.local/state/vesktop-chromium.log` into `~/.local/state/vesktop-freeze/` first.
  - Quit Vesktop and confirm no `vesktop` processes remain.
- [ ] **Step 3: While Vesktop is stopped, edit the config.**
  - `~/.config/vesktop/state.json`: set `"vencordDir": "/home/lothrop/.local/share/vesktop-vencord/current"`.
  - `~/.config/vesktop/settings/settings.json`: set `"autoUpdate": false` and `"autoUpdateNotification": false`, and `plugins.DaveRecovery = {"enabled": true}`.
  - Keep a `.bak` of both files, and validate both with `python3 -m json.tool`.
- [ ] **Step 4:** Start Vesktop with `/usr/bin/vesktop` (detached) so the flags file applies.
  - The log shows Vencord started.
  - `Vencord.Plugins.isPluginEnabled("DaveRecovery")` is true.
  - The renderer is from our dir: in DevTools, `VencordNative` / Settings › Vencord shows a git hash matching `~/projects/vencord`.
  - Once the operator is in a voice channel, `patchStatus()` returns `"applied"`.
- [ ] **Step 5:** Install the units.
  - Link both units into `~/.config/systemd/user/`, then `systemctl --user daemon-reload` and `systemctl --user enable --now dave-recovery-rebuild.timer`.
  - `systemctl --user list-timers dave-recovery-rebuild.timer` shows the next run.
- [ ] **Step 6:** Record the deployment in `~/.claude/projects/-home-lothrop-projects-homelab/memory/discord-vc-freeze-vesktop.md`.

### Task 7: Live recovery tests *(direct ops, main session, operator present)*

Each step crashes the live libdave instance, so announce it before running it. A second participant is needed; the operator's phone works. `grep` on the copied log checks each expectation.

- [ ] **Step 1: In-place commit.**
  - In a voice channel with the phone, run `Vencord.Plugins.plugins.DaveRecovery.armFault("commit")`, then have the phone leave and rejoin.
  - Expect, in order:
    - `[DaveRecovery] detected commit`
    - `Aborted(undefined)`
    - `Failed to process MLS commit for transition ID`
    - `Flagging invalid MLS commit/welcome`
    - `Processing MLS welcome`
    - the restore notification
  - The phone's audio and video play afterwards. The history has `in-place` / `restored`.
- [ ] **Step 2: In-place welcome.** `armFault("welcome")`, then leave and rejoin the channel from Vesktop. Expect the same chain via the welcome path (`_sendMLSKeyPackage`), and audio from the phone afterwards.
- [ ] **Step 3: Forced reload.** `armFault("commit", { path: "reload" })`, then trigger a commit with the phone. Expect:
  - the modal, then a reload
  - after the reload, back in the same channel with exactly one join, and "Restored"
  - history `reload` / `restored`
- [ ] **Step 4: Cooldown.** Within 10 min, repeat Step 3. Expect the cooldown copy and no reload. Then leave and rejoin by hand to recover.
- [ ] **Step 5: Report** the results, with log excerpts, to the operator. Fix anything that failed through a new fix task. Do not patch by hand.
