import { test } from "node:test";
import assert from "node:assert/strict";
import { isLibdaveAbort, isLibdaveAbortEvent } from "../../plugin/daveRecovery/core/classify.ts";

test("libdave abort is recognised", () => assert.equal(isLibdaveAbort(new WebAssembly.RuntimeError("Aborted(undefined). Build with -sASSERTIONS for more info.")), true));
test("other wasm traps are not", () => assert.equal(isLibdaveAbort(new WebAssembly.RuntimeError("unreachable")), false));
test("plain Error with Aborted( is not", () => assert.equal(isLibdaveAbort(new Error("Aborted(x)")), false));
test("name-typed RuntimeError counts", () => assert.equal(isLibdaveAbort({ name: "RuntimeError", message: "Aborted(undefined)" }), true));
test("non-objects are not", () => { for (const v of [null, undefined, "Aborted(", 7]) assert.equal(isLibdaveAbort(v), false); });
test("event message fallback", () => {
  assert.equal(isLibdaveAbortEvent("Uncaught RuntimeError: Aborted(undefined). Build with -sASSERTIONS for more info.", undefined), true);
  assert.equal(isLibdaveAbortEvent("Uncaught TypeError: x is undefined", undefined), false);
});
test("event form accepts a qualifying error object", () => {
  assert.equal(isLibdaveAbortEvent(undefined, new WebAssembly.RuntimeError("Aborted(undefined)")), true);
  assert.equal(isLibdaveAbortEvent(undefined, undefined), false);
});
