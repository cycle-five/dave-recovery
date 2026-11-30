import { test } from "node:test";
import assert from "node:assert/strict";
import {
  encodeReloadRecord, decodeReloadRecord, canAutoReload, shouldRejoin,
} from "../../plugin/daveRecovery/core/reload.ts";
import type { ReloadRecord } from "../../plugin/daveRecovery/core/reload.ts";

const rec: ReloadRecord = { v: 1, site: "commit", transitionId: 5, reason: "timeout", voiceChannelId: "1", startedAt: 100000 };

test("record round-trips", () => {
  assert.deepEqual(decodeReloadRecord(encodeReloadRecord(rec), rec.startedAt + 1000), rec);
});
test("record rejects junk", () => {
  const bad = (o: object) => JSON.stringify(o);
  const { reason: _r, ...noReason } = rec;
  for (const raw of [null, "", "{", "null", "[]", "5", bad({ ...rec, v: 2 }), bad(noReason),
    bad({ ...rec, voiceChannelId: 5 }), bad({ ...rec, site: "x" }), bad({ ...rec, transitionId: "5" }),
    bad({ ...rec, reason: "nope" }), bad({ ...rec, startedAt: "1" })]) {
    assert.equal(decodeReloadRecord(raw, rec.startedAt + 1000), null, String(raw));
  }
});
test("record accepts null ids and global site", () => {
  const r: ReloadRecord = { ...rec, site: "global", transitionId: null, voiceChannelId: null };
  assert.deepEqual(decodeReloadRecord(encodeReloadRecord(r), r.startedAt), r);
});
test("record expires after 120 s", () => {
  const raw = encodeReloadRecord(rec);
  assert.equal(decodeReloadRecord(raw, rec.startedAt + 120001), null);
  assert.deepEqual(decodeReloadRecord(raw, rec.startedAt + 120000), rec);
});
test("record from the future is rejected", () => {
  assert.equal(decodeReloadRecord(encodeReloadRecord(rec), rec.startedAt - 1), null);
});
test("canAutoReload cooldown", () => {
  const t = 5000;
  assert.equal(canAutoReload(null, t), true);
  assert.equal(canAutoReload(t, t + 599999), false);
  assert.equal(canAutoReload(t, t + 600000), true);
});
test("shouldRejoin only into a channel when in none", () => {
  assert.equal(shouldRejoin(rec, null), true);
  assert.equal(shouldRejoin(rec, "1"), false);
  assert.equal(shouldRejoin(rec, "2"), false);
  assert.equal(shouldRejoin({ ...rec, voiceChannelId: null }, null), false);
});
