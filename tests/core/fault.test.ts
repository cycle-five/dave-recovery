import { test } from "node:test";
import assert from "node:assert/strict";
import { FaultInjector, FAULT_INPUT } from "../../plugin/daveRecovery/core/fault.ts";

let t = 1000;
const now = () => t;
function make() { t = 1000; return new FaultInjector(now); }

test("fault take is single-shot and per-site", () => {
  const f = make(); f.arm("commit");
  assert.equal(f.take("welcome"), null);
  assert.deepEqual(f.take("commit"), { site: "commit", path: "in-place" });
  assert.equal(f.take("commit"), null);
});
test("fault path option", () => {
  const f = make(); f.arm("commit", { path: "reload" });
  assert.deepEqual(f.take("commit"), { site: "commit", path: "reload" });
});
test("re-arm replaces", () => {
  const f = make(); f.arm("commit"); f.arm("welcome");
  assert.equal(f.take("commit"), null);
  assert.deepEqual(f.take("welcome"), { site: "welcome", path: "in-place" });
});
test("fault arm expires", () => {
  const f = make(); f.arm("commit"); t += 600001;
  assert.equal(f.take("commit"), null);
});
test("fault arm lives through exactly ttl", () => {
  const f = make(); f.arm("commit"); t += 600000;
  assert.notEqual(f.take("commit"), null);
});
test("expired arm is cleared", () => {
  const f = make(); f.arm("commit"); t += 600001;
  f.take("welcome");
  t = 1000;
  assert.equal(f.take("commit"), null);
});
test("fault input is one 0xff byte", () => {
  assert.deepEqual([...FAULT_INPUT], [0xff]);
});
