import assert from "node:assert/strict";
import test from "node:test";
import { due, parseSchedule } from "./schedule.ts";

test("a schedule is suite=interval pairs", () => {
  assert.deepEqual([...parseSchedule("inspection=30m, api=1h,i18n=12h")], [["inspection", 1_800_000], ["api", 3_600_000], ["i18n", 43_200_000]]);
});

test("a malformed or unknown entry is an error", () => {
  assert.throws(() => parseSchedule("inspection=soon"), /Bad schedule entry/);
  assert.throws(() => parseSchedule("load=5m"), /Bad schedule entry/);
  assert.throws(() => parseSchedule(""), /empty/);
});

test("everything is due at first, then each suite on its own interval", () => {
  const plan = parseSchedule("inspection=30m,api=1h");
  assert.deepEqual(due(plan, new Map(), 1_000_000_000), ["inspection", "api"]);
  const last = new Map([["inspection", 1_000_000_000], ["api", 1_000_000_000]] as const);
  assert.deepEqual(due(plan, last, 1_000_000_000 + 31 * 60_000), ["inspection"]);
  assert.deepEqual(due(plan, last, 1_000_000_000 + 10 * 60_000), []);
});
