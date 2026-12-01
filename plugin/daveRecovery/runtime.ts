import * as DataStore from "@api/DataStore";
import { showNotification } from "@api/Notifications";
import { findByPropsLazy } from "@webpack";
import { patches } from "@webpack/patcher";
import { localStorage } from "@utils/localStorage";
import { SelectedChannelStore } from "@webpack/common";

import { isLibdaveAbortEvent } from "./core/classify.ts";
import { FaultInjector } from "./core/fault.ts";
import { createGuard } from "./core/guard.ts";
import { IncidentTracker } from "./core/incidents.ts";
import { DAVE_FIND } from "./core/patches.ts";
import { canAutoReload, decodeReloadRecord, encodeReloadRecord, shouldRejoin } from "./core/reload.ts";
import type { ReloadRecord } from "./core/reload.ts";
import type { Decision, EscalationReason, Incident, Path, Site } from "./core/types.ts";
import { HISTORY_KEY } from "./ui/HistoryList.tsx";
import { closeStage, showStage } from "./ui/StageModal.tsx";

const { selectVoiceChannel } = findByPropsLazy("selectVoiceChannel", "selectChannel");

/** Discord deletes window.sessionStorage once it boots, so take the handle while this module is evaluated (before Discord runs). */
const store: Storage = window.sessionStorage ?? localStorage;

const PENDING_KEY = "DaveRecovery.pendingReload";
const LAST_RELOAD_KEY = "DaveRecovery.lastAutoReloadAt";
const HISTORY_CAP = 50;
const RELOAD_DELAY_MS = 1500;
const REJOIN_DELAY_MS = 5000;
const REJOIN_FALLBACK_MS = 15000;
const CONFIRM_WINDOW_MS = 30000;

const SITES: readonly string[] = ["commit", "welcome", "proposals"];

export interface RuntimeConfig {
    presentation(): "notification" | "modal" | "silent";
    restoreTimeoutSeconds(): number;
    inPlaceLimit(): number;
}

type GuardFn = ReturnType<typeof createGuard>;

let cfg: RuntimeConfig | null = null;
let tracker: IncidentTracker | null = null;
let faults: FaultInjector | null = null;
let realGuard: GuardFn | null = null;
let postReload: ReloadRecord | null = null;
let rejoinRecord: ReloadRecord | null = null;
let rtcChecked = false;
let restoreTimeoutMs = 15000;
let reloadScheduled = false;
/** Set by the patched module's top-level code; survives plugin stop/start since the module is evaluated once. */
let patchMarked = false;
const timers = new Set<ReturnType<typeof setTimeout>>();

function log(msg: string) { console.log(msg); }

/** Presentation must never cancel or skip the recovery step around it. */
function ui(fn: () => void) {
    try { fn(); } catch (e) { console.error("[DaveRecovery] presentation failed", e); }
}

function later(fn: () => void, ms: number) {
    const t = setTimeout(() => {
        timers.delete(t);
        try { fn(); } catch (e) { console.error("[DaveRecovery] timer failed", e); }
    }, ms);
    timers.add(t);
}

/** Never throws: callers sit inside Discord's MLS handlers. */
function safe<A extends unknown[]>(what: string, fn: (...a: A) => void): (...a: A) => void {
    return (...a: A) => {
        try { fn(...a); } catch (e) { console.error(`[DaveRecovery] ${what} failed`, e); }
    };
}

function appendHistory(i: Incident) {
    DataStore.update<Incident[]>(HISTORY_KEY, old => [{ ...i }, ...(old ?? [])].slice(0, HISTORY_CAP))
        .catch(e => console.error("[DaveRecovery] history write failed", e));
}

function readLastReload(): number | null {
    const n = Number(store.getItem(LAST_RELOAD_KEY));
    return Number.isFinite(n) && n > 0 ? n : null;
}

function skipReload(incident: Incident, reason: EscalationReason) {
    log(`[DaveRecovery] reload skipped: not in a voice channel (reason=${reason})`);
    appendHistory({ ...incident, path: "reload", outcome: "unconfirmed", reason });
    ui(closeStage);
}

function startReload(incident: Incident, reason: EscalationReason) {
    log(`[DaveRecovery] escalating: ${reason}`);
    if (reloadScheduled) {
        log(`[DaveRecovery] reload already scheduled (reason=${reason})`);
        return;
    }
    if (SelectedChannelStore.getVoiceChannelId() == null) {
        skipReload(incident, reason);
        return;
    }
    const now = Date.now();
    if (!canAutoReload(readLastReload(), now)) {
        log("[DaveRecovery] reload refused: cooldown");
        appendHistory(incident);
        ui(() => showStage(0, "Repeated DAVE failures — not reloading automatically"));
        return;
    }
    appendHistory(incident);
    const prevLast = store.getItem(LAST_RELOAD_KEY);
    store.setItem(LAST_RELOAD_KEY, String(now));
    reloadScheduled = true;
    log(`[DaveRecovery] reloading (reason=${reason})`);
    later(() => {
        const voiceChannelId = SelectedChannelStore.getVoiceChannelId() ?? null;
        if (voiceChannelId === null) {
            reloadScheduled = false;
            if (prevLast === null) store.removeItem(LAST_RELOAD_KEY);
            else store.setItem(LAST_RELOAD_KEY, prevLast);
            skipReload(incident, reason);
            return;
        }
        const record: ReloadRecord = {
            v: 1, site: incident.site, transitionId: incident.transitionId, reason,
            voiceChannelId, startedAt: Date.now(),
        };
        store.setItem(PENDING_KEY, encodeReloadRecord(record));
        location.reload();
    }, RELOAD_DELAY_MS);
    ui(() => showStage(1));
}

// Notification mode says nothing at detection: an in-place recovery takes about half a
// second, so a "detected" notice would only ever arrive alongside the result. If the
// recovery does not come, the reload path shows its own modal.
function presentDetected() {
    if (cfg!.presentation() === "modal") showStage(1);
}

function presentRestored(i: Incident) {
    const mode = cfg!.presentation();
    if (mode === "notification") {
        showNotification({
            title: "DAVE decryption recovered",
            body: `Detected and recovered in ${((i.ms ?? 0) / 1000).toFixed(2)} s`,
        });
    } else if (mode === "modal") showStage(2);
}

function handleDecision(d: Decision) {
    if (d.path === "reload") {
        startReload(d.incident, d.reason ?? "forced");
        return;
    }
    if (!d.isNew) return;
    log(`[DaveRecovery] remediating via in-place (site=${d.incident.site} transition=${d.incident.transitionId ?? "-"})`);
    later(() => {
        const esc = tracker?.onTimeoutCheck();
        if (!esc) return;
        startReload(esc, "timeout");
    }, restoreTimeoutMs);
    ui(presentDetected);
}

function handleSuccess(site: Site) {
    const rec = postReload;
    if (!rec || (site !== "welcome" && site !== "commit")) return;
    postReload = null;
    const ms = Date.now() - rec.startedAt;
    log(`[DaveRecovery] restored after reload in ${ms}ms`);
    appendHistory({
        id: 0, at: Date.now(), site: rec.site, transitionId: rec.transitionId, path: "reload",
        outcome: "restored", ms, reason: rec.reason, aborts: 1,
    });
    ui(() => showStage(2));
}

function confirmTimedOut() {
    const rec = postReload;
    if (!rec) return;
    postReload = null;
    log(`[DaveRecovery] unconfirmed after reload (${CONFIRM_WINDOW_MS}ms)`);
    appendHistory({
        id: 0, at: Date.now(), site: rec.site, transitionId: rec.transitionId, path: "reload",
        outcome: "unconfirmed", ms: null, reason: rec.reason, aborts: 1,
    });
    ui(() => showStage(1, "Could not confirm restoration"));
}

function onWindowAbort(message: string | undefined, error: unknown) {
    if (!tracker || !isLibdaveAbortEvent(message, error)) return;
    const d = tracker.onAbort("global", null);
    log("[DaveRecovery] detected global abort");
    handleDecision(d);
}

const errorListener = safe("error listener", (e: ErrorEvent) => onWindowAbort(e.message, e.error));
const rejectionListener = safe("rejection listener", (e: PromiseRejectionEvent) => {
    const r = e.reason as { message?: unknown } | null;
    onWindowAbort(typeof r?.message === "string" ? r.message : undefined, e.reason);
});

export function startRuntime(config: RuntimeConfig) {
    cfg = config;
    restoreTimeoutMs = config.restoreTimeoutSeconds() * 1000;
    const inPlaceLimit = config.inPlaceLimit();
    const t = new IncidentTracker({
        restoreTimeoutMs,
        inPlaceLimit,
        now: Date.now,
    });
    tracker = t;
    faults = new FaultInjector(Date.now);
    realGuard = createGuard({
        tracker: t, faults,
        onDecision: safe("onDecision", handleDecision),
        onRestored: safe("onRestored", (i: Incident) => {
            log(`[DaveRecovery] restored in ${i.ms ?? 0}ms (in-place)`);
            appendHistory(i); ui(() => presentRestored(i)); }),
        onSuccess: safe("onSuccess", handleSuccess),
        log: safe("log", log),
    });
    window.addEventListener("error", errorListener);
    window.addEventListener("unhandledrejection", rejectionListener);

    const raw = store.getItem(PENDING_KEY);
    store.removeItem(PENDING_KEY);
    const rec = decodeReloadRecord(raw, Date.now());
    if (rec) {
        postReload = rec;
        rejoinRecord = rec;
        later(confirmTimedOut, CONFIRM_WINDOW_MS);
        later(() => tryRejoin(), REJOIN_FALLBACK_MS);
        ui(() => showStage(1));
    }
}

export function stopRuntime() {
    window.removeEventListener("error", errorListener);
    window.removeEventListener("unhandledrejection", rejectionListener);
    for (const t of timers) clearTimeout(t);
    timers.clear();
    cfg = null; tracker = null; faults = null; realGuard = null;
    postReload = null; rejoinRecord = null; rtcChecked = false; reloadScheduled = false;
}

export function guard<R>(site: Site, transitionId: number | null, input: unknown, call: (input: unknown) => R): R {
    return realGuard ? realGuard(site, transitionId, input, call) : call(input);
}

export function armFault(site: Site, opts?: { path?: Path }) {
    if (!faults || !SITES.includes(site)) {
        console.error(`[DaveRecovery] armFault: cannot arm ${String(site)}`);
        return;
    }
    faults.arm(site, opts);
    log(`[DaveRecovery] fault armed for next ${site} (path=${opts?.path ?? "in-place"})`);
}

/** Called from the patched module's top level, so reaching it proves all three guards were applied. */
export function markPatched(): void {
    if (patchMarked) return;
    patchMarked = true;
    console.log("[DaveRecovery] patches applied (module evaluated)");
}

export function patchStatus(): "applied" | "missing" | "module-not-found" {
    if (patchMarked) return "applied";
    // Vencord drops a patch from the list once its find matched a module.
    if (patches.some(p => p.plugin === "DaveRecovery")) return "module-not-found";
    return "missing";
}

/** Runs at most once: whichever of CONNECTION_OPEN + 5 s or the 15 s fallback comes first. */
function tryRejoin() {
    const rec = rejoinRecord;
    if (!rec) return;
    rejoinRecord = null;
    if (shouldRejoin(rec, SelectedChannelStore.getVoiceChannelId() ?? null)) {
        log("[DaveRecovery] rejoining voice channel");
        selectVoiceChannel(rec.voiceChannelId);
    }
}

export const flux = {
    CONNECTION_OPEN: safe("CONNECTION_OPEN", () => {
        if (rejoinRecord) later(() => tryRejoin(), REJOIN_DELAY_MS);
    }),
    RTC_CONNECTION_STATE: safe("RTC_CONNECTION_STATE", (e: { state: string }) => {
        if (e.state !== "RTC_CONNECTED" || rtcChecked) return;
        rtcChecked = true;
        if (patchStatus() === "applied") return;
        showNotification({
            title: "DaveRecovery: in-place recovery unavailable",
            body: "Discord's code changed; the reload fallback is still active.",
        });
    }),
};
