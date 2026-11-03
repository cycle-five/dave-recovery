import { test } from "node:test";
import assert from "node:assert/strict";
import { IncidentTracker } from "../../plugin/daveRecovery/core/incidents.ts";

let t = 1000;
const now = () => t;
function make() { t = 1000; return new IncidentTracker({ restoreTimeoutMs: 15000, inPlaceLimit: 3, now }); }

test("first abort goes in-place", () => {
  const k = make();
  const d = k.onAbort("commit", 5);
  assert.equal(d.path, "in-place"); assert.equal(d.isNew, true); assert.equal(d.reason, null);
  assert.equal(k.inPlaceCount, 1); assert.equal(k.pending?.outcome, "pending");
  assert.equal(d.incident.id, 1); assert.equal(d.incident.transitionId, 5); assert.equal(d.incident.aborts, 1);
});
test("restore records elapsed ms", () => {
  const k = make(); k.onAbort("commit", 1);
  t += 1200;
  const r = k.onMlsSuccess();
  assert.equal(r?.outcome, "restored"); assert.equal(r?.ms, 1200); assert.equal(k.pending, null);
});
test("success with nothing pending is null", () => { assert.equal(make().onMlsSuccess(), null); });
test("timeout escalates at exactly 15000 ms", () => {
  const k = make(); k.onAbort("commit", 1);
  t += 14999; assert.equal(k.onTimeoutCheck(), null);
  t += 1;
  const e = k.onTimeoutCheck();
  assert.equal(e?.outcome, "escalated"); assert.equal(e?.reason, "timeout"); assert.equal(e?.path, "reload");
  assert.equal(k.pending, null);
  assert.equal(k.onTimeoutCheck(), null);
});
test("4th in-place abort escalates for limit", () => {
  const k = make();
  for (let i = 0; i < 3; i++) { k.onAbort("commit", i); k.onMlsSuccess(); }
  const d = k.onAbort("commit", 9);
  assert.equal(d.path, "reload"); assert.equal(d.reason, "limit");
  assert.equal(d.incident.outcome, "escalated"); assert.equal(k.pending, null);
});
test("fold reaching the limit escalates the pending incident", () => {
  const k = make();
  k.onAbort("proposals", 1); k.onMlsSuccess();
  k.onAbort("proposals", 2); k.onMlsSuccess();
  const first = k.onAbort("proposals", 3);
  const d = k.onAbort("commit", 3);
  assert.equal(d.incident.id, first.incident.id); assert.equal(d.isNew, false);
  assert.equal(d.path, "reload"); assert.equal(d.reason, "limit");
  assert.equal(d.incident.outcome, "escalated"); assert.equal(k.pending, null);
});
test("global abort reloads without counting", () => {
  const k = make();
  const d = k.onAbort("global", null);
  assert.equal(d.path, "reload"); assert.equal(d.reason, "global"); assert.equal(k.inPlaceCount, 0);
  assert.equal(d.incident.outcome, "escalated"); assert.equal(k.pending, null);
});
test("forced reload", () => {
  const k = make();
  const d = k.onAbort("commit", 7, "reload");
  assert.equal(d.path, "reload"); assert.equal(d.reason, "forced"); assert.equal(d.incident.transitionId, 7);
  assert.equal(d.incident.outcome, "escalated"); assert.equal(k.pending, null);
});
test("second abort folds into pending incident", () => {
  const k = make();
  const a = k.onAbort("proposals", 3);
  const b = k.onAbort("commit", 3);
  assert.equal(b.incident.id, a.incident.id); assert.equal(b.isNew, false);
  assert.equal(b.incident.aborts, 2); assert.equal(k.inPlaceCount, 2); assert.equal(b.path, "in-place");
});
