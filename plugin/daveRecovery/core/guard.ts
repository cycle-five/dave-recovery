import { isLibdaveAbort } from "./classify.ts";
import type { FaultInjector } from "./fault.ts";
import { FAULT_INPUT } from "./fault.ts";
import { failureValueFor, isSuccessResult } from "./failureValues.ts";
import type { IncidentTracker } from "./incidents.ts";
import type { Decision, Incident, Site } from "./types.ts";

export interface GuardDeps {
    tracker: IncidentTracker;
    faults: FaultInjector;
    onDecision(d: Decision): void;
    onRestored(i: Incident): void;
    onSuccess(site: Site): void;
    log(msg: string): void;
}

export function createGuard(deps: GuardDeps) {
    return function guard<R>(site: Site, transitionId: number | null, input: unknown, call: (input: unknown) => R): R {
        const arm = deps.faults.take(site);
        let result: R;
        try {
            result = call(arm !== null ? FAULT_INPUT : input);
        } catch (err) {
            if (!isLibdaveAbort(err)) throw err;
            const d = deps.tracker.onAbort(site, transitionId, arm?.path === "reload" ? "reload" : undefined);
            deps.log(`[DaveRecovery] detected ${site} transition=${transitionId ?? "-"} path=${d.path}`);
            deps.onDecision(d);
            return failureValueFor(site) as R;
        }
        if (isSuccessResult(site, result)) {
            if (deps.tracker.pending !== null) deps.onRestored(deps.tracker.onMlsSuccess()!);
            deps.onSuccess(site);
        }
        return result;
    };
}
