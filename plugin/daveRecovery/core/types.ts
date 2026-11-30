export type Site = "commit" | "welcome" | "proposals";
export type Path = "in-place" | "reload";
export type EscalationReason = "global" | "limit" | "forced" | "timeout";
export type Outcome = "pending" | "restored" | "escalated" | "unconfirmed";

export interface Incident {
    id: number;
    at: number;
    site: Site | "global";
    transitionId: number | null;
    path: Path;
    outcome: Outcome;
    ms: number | null;
    reason: EscalationReason | null;
    aborts: number;
}

export interface Decision {
    path: Path;
    incident: Incident;
    isNew: boolean;
    reason: EscalationReason | null;
}
