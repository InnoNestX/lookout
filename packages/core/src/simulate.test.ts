import assert from "node:assert/strict";
import test from "node:test";
import { summarize, type CaseResult, type RunResult } from "./model.ts";
import { historicalRuns, perturbResult, seededRng } from "./simulate.ts";

const item = (id: string, extra: Partial<CaseResult> = {}): CaseResult => ({
  id, title: `Case ${id}`, group: extra.group ?? "Pages", status: "passed", durationMs: 2000, retries: 0, steps: [{ name: "open", status: "passed", durationMs: 500 }], findings: [], metrics: {}, screenshots: [], tags: [], ...extra,
});
const base = (cases: CaseResult[]): RunResult => ({
  schemaVersion: 1, suite: "inspection", target: { name: "lyra", baseUrl: "https://lyra.test" }, slug: "2026-11-30_09-00-00", timezone: "UTC",
  startedAt: "2026-11-30T09:00:00.000Z", finishedAt: "2026-11-30T09:01:00.000Z", durationMs: 60000, ...summarize(cases), cases,
  environment: { node: "v22", playwright: "1.65", os: "linux", ci: true },
});

test("the PRNG is deterministic for a seed", () => {
  const a = seededRng(42), b = seededRng(42);
  assert.equal(a(), b());
  assert.notEqual(seededRng(1)(), seededRng(2)());
});

test("historical runs go backwards from now, newest first, each with a valid slug", () => {
  const now = Date.parse("2026-11-30T12:00:00Z");
  const runs = historicalRuns(now, 6, 6, "UTC");
  assert.equal(runs.length, 6);
  assert.ok(runs.every((r) => /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/.test(r.slug)));
  assert.ok(runs[0]!.startedAt < now && runs[0]!.startedAt > runs[1]!.startedAt);
  assert.ok(now - runs[5]!.startedAt <= 6 * 86400000 + 2000);
  assert.equal(historicalRuns(now, 0, 6, "UTC").length, 0);
});

test("a perturbed run keeps the cases but takes its own slug, time and totals", () => {
  const src = base([item("a"), item("b"), item("c", { group: "API health", tags: ["api"] }), item("d", { screenshots: ["d.jpg"] })]);
  const out = perturbResult(src, { slug: "2026-11-28_03-00-00", startedAt: Date.parse("2026-11-28T03:00:00Z") });
  assert.equal(out.slug, "2026-11-28_03-00-00");
  assert.equal(out.startedAt, "2026-11-28T03:00:00.000Z");
  assert.equal(out.cases.length, 4);
  assert.equal(out.totals.total, 4);
  // Totals are derived, so they always agree with the cases.
  assert.equal(out.totals.passed + out.totals.failed + out.totals.flaky + out.totals.skipped, 4);
  assert.equal(out.durationMs, out.cases.reduce((s, c) => s + c.durationMs, 0));
  // A case carrying a screenshot is never flipped to failed (evidence must not contradict status).
  assert.equal(out.cases.find((c) => c.id === "d")!.status, "passed");
});

test("perturbation is reproducible for a given slug", () => {
  const src = base([item("a"), item("b", { group: "API", tags: ["api"] }), item("c", { group: "API", tags: ["api"] })]);
  const one = perturbResult(src, { slug: "2026-11-27_01-00-00", startedAt: 1 });
  const two = perturbResult(src, { slug: "2026-11-27_01-00-00", startedAt: 1 });
  assert.deepEqual(one.cases.map((c) => c.status), two.cases.map((c) => c.status));
});

test("over many slugs most runs pass and failures do happen", () => {
  const src = base([item("a", { group: "API", tags: ["api"] }), item("b", { group: "API", tags: ["api"] }), item("c", { group: "API", tags: ["api"] }), item("d")]);
  const rates = historicalRuns(Date.parse("2026-11-30T12:00:00Z"), 40, 20, "UTC").map((r) => perturbResult(src, r).passRate);
  assert.ok(rates.some((r) => r === 100), "some runs are fully green");
  assert.ok(rates.some((r) => r < 100), "some runs have a failure");
  assert.ok(rates.every((r) => r >= 50), "no run collapses entirely");
});
