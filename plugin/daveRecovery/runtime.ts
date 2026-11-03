import * as DataStore from "@api/DataStore";
import { showNotification } from "@api/Notifications";
import { findByPropsLazy, search } from "@webpack";
import { getFactoryPatchedBy } from "@webpack/patcher";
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
import { showStage } from "./ui/StageModal.tsx";

const { selectVoiceChannel } = findByPropsLazy("selectVoiceChannel", "selectChannel");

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
    const n = Number(sessionStorage.getItem(LAST_RELOAD_KEY));
    return Number.isFinite(n) && n > 0 ? n : null;
}

function startReload(incident: Incident, reason: EscalationReason) {
    const now = Date.now();
    if (!canAutoReload(readLastReload(), now)) {
        log("[DaveRecovery] reload refused by cooldown");
        ui(() => showStage(0, "Repeated DAVE failures — not reloading automatically"));
        return;
    }
    const record: ReloadRecord = {
        v: 1, site: incident.site, transitionId: incident.transitionId, reason,
        voiceChannelId: SelectedChannelStore.getVoiceChannelId() ?? null, startedAt: now,
    };
    sessionStorage.setItem(PENDING_KEY, encodeReloadRecord(record));
    sessionStorage.setItem(LAST_RELOAD_KEY, String(now));
    log(`[DaveRecovery] reloading (reason=${reason})`);
    later(() => location.reload(), RELOAD_DELAY_MS);
    ui(() => showStage(1));
}

function presentDetected() {
    const mode = cfg!.presentation();
    if (mode === "notification") showNotification({ title: "DAVE Decryption Discrepancy Detected", body: "Remediating…" });
    else if (mode === "modal") showStage(1);
}

function presentRestored(i: Incident) {
    const mode = cfg!.presentation();
    if (mode === "notification") {
        showNotification({ title: "DAVE Decryption Restored", body: `Restored in ${((i.ms ?? 0) / 1000).toFixed(1)} s` });
    } else if (mode === "modal") showStage(2);
}

function handleDecision(d: Decision) {
    if (d.path === "reload") {
        appendHistory(d.incident);
        startReload(d.incident, d.reason ?? "forced");
        return;
    }
    if (!d.isNew) return;
    later(() => {
        const esc = tracker?.onTimeoutCheck();
        if (!esc) return;
        appendHistory(esc);
        startReload(esc, "timeout");
    }, cfg!.restoreTimeoutSeconds() * 1000);
    ui(presentDetected);
}

function handleSuccess(site: Site) {
    const rec = postReload;
    if (!rec || (site !== "welcome" && site !== "commit")) return;
    postReload = null;
    const ms = Date.now() - rec.startedAt;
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
    const t = new IncidentTracker({
        restoreTimeoutMs: config.restoreTimeoutSeconds() * 1000,
        inPlaceLimit: config.inPlaceLimit(),
        now: Date.now,
    });
    tracker = t;
    faults = new FaultInjector(Date.now);
    realGuard = createGuard({
        tracker: t, faults,
        onDecision: safe("onDecision", handleDecision),
        onRestored: safe("onRestored", (i: Incident) => { appendHistory(i); ui(() => presentRestored(i)); }),
        onSuccess: safe("onSuccess", handleSuccess),
        log: safe("log", log),
    });
    window.addEventListener("error", errorListener);
    window.addEventListener("unhandledrejection", rejectionListener);

    const raw = sessionStorage.getItem(PENDING_KEY);
    sessionStorage.removeItem(PENDING_KEY);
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
    postReload = null; rejoinRecord = null; rtcChecked = false;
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

export function patchStatus(): "applied" | "missing" | "module-not-found" {
    const ids = Object.keys(search(DAVE_FIND));
    if (ids.length === 0) return "module-not-found";
    return ids.some(id => getFactoryPatchedBy(id)?.has("DaveRecovery")) ? "applied" : "missing";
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
