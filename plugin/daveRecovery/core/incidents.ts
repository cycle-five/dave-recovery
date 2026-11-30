import type { Decision, EscalationReason, Incident, Path, Site } from "./types.ts";

interface Options {
    restoreTimeoutMs: number;
    inPlaceLimit: number;
    now: () => number;
}

export class IncidentTracker {
    private opts: Options;
    private nextId = 1;
    private _pending: Incident | null = null;
    private _inPlaceCount = 0;

    constructor(opts: Options) {
        this.opts = opts;
    }

    get pending(): Incident | null { return this._pending; }
    get inPlaceCount(): number { return this._inPlaceCount; }

    onAbort(site: Site | "global", transitionId: number | null, force?: Path): Decision {
        if (force === "reload" || site === "global") {
            const incident = this._pending ?? this.open(site, transitionId);
            const isNew = incident !== this._pending;
            if (!isNew) incident.aborts++;
            return this.escalate(incident, site === "global" ? "global" : "forced", isNew);
        }

        if (this._pending) {
            const incident = this._pending;
            incident.aborts++;
            this._inPlaceCount++;
            if (this._inPlaceCount > this.opts.inPlaceLimit) return this.escalate(incident, "limit", false);
            return { path: "in-place", incident, isNew: false, reason: null };
        }

        const incident = this.open(site, transitionId);
        if (this._inPlaceCount >= this.opts.inPlaceLimit) return this.escalate(incident, "limit", true);
        this._inPlaceCount++;
        this._pending = incident;
        return { path: "in-place", incident, isNew: true, reason: null };
    }

    onMlsSuccess(): Incident | null {
        const incident = this._pending;
        if (!incident) return null;
        incident.outcome = "restored";
        incident.ms = this.opts.now() - incident.at;
        this._pending = null;
        return incident;
    }

    onTimeoutCheck(): Incident | null {
        const incident = this._pending;
        if (!incident || this.opts.now() - incident.at < this.opts.restoreTimeoutMs) return null;
        incident.path = "reload";
        incident.outcome = "escalated";
        incident.reason = "timeout";
        this._pending = null;
        return incident;
    }

    private open(site: Site | "global", transitionId: number | null): Incident {
        return {
            id: this.nextId++, at: this.opts.now(), site, transitionId,
            path: "in-place", outcome: "pending", ms: null, reason: null, aborts: 1,
        };
    }

    private escalate(incident: Incident, reason: EscalationReason, isNew: boolean): Decision {
        incident.path = "reload";
        incident.outcome = "escalated";
        incident.reason = reason;
        if (this._pending === incident) this._pending = null;
        return { path: "reload", incident, isNew, reason };
    }
}
