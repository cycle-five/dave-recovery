import { test } from "node:test";
import assert from "node:assert/strict";
import { createGuard } from "../../plugin/daveRecovery/core/guard.ts";
import { IncidentTracker } from "../../plugin/daveRecovery/core/incidents.ts";
import { FaultInjector, FAULT_INPUT } from "../../plugin/daveRecovery/core/fault.ts";
import type { Decision, Incident, Site } from "../../plugin/daveRecovery/core/types.ts";

let t = 1000;
const now = () => t;
const abort = (): never => { throw new WebAssembly.RuntimeError("Aborted(undefined). Build with -sASSERTIONS for more info."); };

function make() {
    t = 1000;
    const tracker = new IncidentTracker({ restoreTimeoutMs: 15000, inPlaceLimit: 3, now });
    const faults = new FaultInjector(now);
    const decisions: Decision[] = [];
    const restored: Incident[] = [];
    const successes: Site[] = [];
    const logs: string[] = [];
    const guard = createGuard({
        tracker, faults,
        onDecision: d => decisions.push(d),
        onRestored: i => restored.push(i),
        onSuccess: s => successes.push(s),
        log: m => logs.push(m),
    });
    return { guard, tracker, faults, decisions, restored, successes, logs };
}

test("guard passes results through", () => {
    const g = make();
    assert.deepEqual(g.guard("commit", 1, "x", i => ({ got: i })), { got: "x" });
    assert.equal(g.decisions.length, 0);
});
test("guard turns abort into failure value", () => {
    const g = make();
    assert.deepEqual(g.guard("commit", 1, "x", abort), { failed: true, ignored: false, rosterUpdate: null });
    assert.equal(g.decisions.length, 1);
    assert.equal(g.decisions[0].path, "in-place");
    assert.deepEqual(g.logs, ["[DaveRecovery] detected commit transition=1 path=in-place"]);
});
test("guard logs - for a null transition id", () => {
    const g = make();
    assert.equal(g.guard("proposals", null, "x", abort), null);
    assert.deepEqual(g.logs, ["[DaveRecovery] detected proposals transition=- path=in-place"]);
});
test("guard rethrows non-abort errors", () => {
    const g = make();
    const te = new TypeError("boom");
    const re = new WebAssembly.RuntimeError("unreachable");
    assert.throws(() => g.guard("commit", 1, "x", () => { throw te; }), e => e === te);
    assert.throws(() => g.guard("commit", 1, "x", () => { throw re; }), e => e === re);
    assert.equal(g.decisions.length, 0);
    assert.equal(g.logs.length, 0);
});
test("guard reports restore on next success", () => {
    const g = make();
    g.guard("commit", 1, "x", abort);
    t += 500;
    g.guard("welcome", 2, "w", () => ({}));
    assert.equal(g.restored.length, 1);
    assert.equal(g.restored[0].outcome, "restored");
});
test("guard reports every success via onSuccess", () => {
    const g = make();
    g.guard("welcome", 3, "w", () => ({}));
    assert.deepEqual(g.successes, ["welcome"]);
    assert.equal(g.restored.length, 0);
    g.guard("commit", 4, "c", () => ({ failed: true, ignored: false, rosterUpdate: null }));
    assert.deepEqual(g.successes, ["welcome"]);
});
test("armed fault feeds FAULT_INPUT", () => {
    const g = make();
    g.faults.arm("commit");
    let seen: unknown;
    g.guard("commit", 1, "real", i => { seen = i; return {}; });
    assert.equal(seen, FAULT_INPUT);
});
test("armed reload fault forces reload", () => {
    const g = make();
    g.faults.arm("commit", { path: "reload" });
    g.guard("commit", 1, "real", abort);
    assert.equal(g.decisions[0].path, "reload");
    assert.equal(g.decisions[0].reason, "forced");
});
test("detected line is logged before onDecision runs", () => {
    t = 1000;
    const order: string[] = [];
    const guard = createGuard({
        tracker: new IncidentTracker({ restoreTimeoutMs: 15000, inPlaceLimit: 3, now }),
        faults: new FaultInjector(now),
        onDecision: d => order.push(`decision:${d.path}`),
        onRestored: () => {},
        onSuccess: () => {},
        log: m => order.push(m),
    });
    guard("commit", 1, "x", abort);
    assert.deepEqual(order, ["[DaveRecovery] detected commit transition=1 path=in-place", "decision:in-place"]);
});
