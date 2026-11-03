import { test } from "node:test";
import assert from "node:assert/strict";
import { failureValueFor, isSuccessResult } from "../../plugin/daveRecovery/core/failureValues.ts";

test("commit failure shape", () => {
  assert.deepEqual(failureValueFor("commit"), { failed: true, ignored: false, rosterUpdate: null });
  assert.notEqual(failureValueFor("commit"), failureValueFor("commit"));
});
test("welcome and proposals fail as null", () => { assert.equal(failureValueFor("welcome"), null); assert.equal(failureValueFor("proposals"), null); });
test("success detection", () => {
  assert.equal(isSuccessResult("commit", { failed: false, ignored: false, rosterUpdate: {} }), true);
  assert.equal(isSuccessResult("commit", { failed: true, ignored: false, rosterUpdate: null }), false);
  assert.equal(isSuccessResult("welcome", {}), true); assert.equal(isSuccessResult("welcome", null), false);
  assert.equal(isSuccessResult("proposals", {}), false);
});
