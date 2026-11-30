import { runSlug } from "./run.ts";
import { summarize, type CaseResult, type Finding, type RunResult } from "./model.ts";

/**
 * Demo-data helpers. Lookout runs a suite for real once (real pages, real
 * screenshots), then derives a short history of earlier runs from that one so
 * a fresh portal shows a populated run list and a believable trend instead of
 * a single run. Everything here is a pure function of the base run, so it is
 * unit-tested and never touches the network.
 */

/** Small deterministic PRNG (mulberry32) so a given slug always perturbs the same way. */
export function seededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const hashSlug = (slug: string) => [...slug].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7);

/** Slugs and start times for `count` earlier runs, spread back over `days` from `now` (newest first). */
export function historicalRuns(now: number, count: number, days: number, timezone: string): { slug: string; startedAt: number }[] {
  if (count <= 0) return [];
  const span = days * 86_400_000;
  const step = span / count;
  return Array.from({ length: count }, (_, i) => {
    // Space them out with a little jitter so timestamps are not suspiciously regular.
    const jitter = (hashSlug(String(i)) % 1800) * 1000;
    const startedAt = Math.round(now - step * (i + 1) + jitter);
    return { slug: runSlug(new Date(startedAt), timezone), startedAt };
  });
}

const FAIL_WEIGHTS = [0, 0, 0, 1, 1, 2]; // most runs are green; some have a failure or two

const SYNTHETIC_ERRORS: Record<string, { error: string; finding: Finding }> = {
  default: {
    error: "Timed out 20000ms waiting for the expected response",
    finding: { kind: "timeout", severity: "major", message: "The step exceeded its time budget" },
  },
  api: {
    error: "Expected status 200, received 502 Bad Gateway",
    finding: { kind: "http_error", severity: "major", message: "Upstream answered 502" },
  },
};

/**
 * Derives one earlier run from the base: same cases and screenshots, but with
 * its own slug and time, varied durations, and occasionally a case or two
 * flipped to failed (preferring cases with no screenshot, so evidence never
 * contradicts the status). Totals are recomputed so they always agree.
 */
export function perturbResult(base: RunResult, opts: { slug: string; startedAt: number }): RunResult {
  const rng = seededRng(hashSlug(opts.slug));
  const cases: CaseResult[] = base.cases.map((item) => ({
    ...item,
    status: "passed",
    error: undefined,
    durationMs: Math.max(200, Math.round(item.durationMs * (0.8 + rng() * 0.5))),
    retries: 0,
    steps: item.steps.map((step) => ({ ...step, status: "passed" })),
    findings: item.findings.filter((f) => f.severity === "info"),
  }));

  const flippable = cases.filter((item) => item.screenshots.length === 0 && !(item.comparisons && item.comparisons.length));
  const wantFail = FAIL_WEIGHTS[Math.floor(rng() * FAIL_WEIGHTS.length)] ?? 0;
  for (let i = 0; i < wantFail && flippable.length > 0; i += 1) {
    const victim = flippable.splice(Math.floor(rng() * flippable.length), 1)[0] as CaseResult;
    const kind = victim.tags.includes("api") || /api/i.test(victim.group) ? "api" : "default";
    const canned = SYNTHETIC_ERRORS[kind] ?? (SYNTHETIC_ERRORS.default as { error: string; finding: Finding });
    // A quarter of failures are flaky (passed on retry) rather than hard failures.
    const flaky = rng() < 0.25;
    victim.status = flaky ? "flaky" : "failed";
    victim.retries = flaky ? 1 : 0;
    victim.error = canned.error;
    victim.findings = [...victim.findings, { ...canned.finding, route: victim.id }];
    const lastStep = victim.steps[victim.steps.length - 1];
    if (lastStep && !flaky) lastStep.status = "failed";
  }

  const startedAt = new Date(opts.startedAt).toISOString();
  const durationMs = cases.reduce((sum, item) => sum + item.durationMs, 0);
  return {
    ...base,
    slug: opts.slug,
    startedAt,
    finishedAt: new Date(opts.startedAt + durationMs).toISOString(),
    durationMs,
    ...summarize(cases),
    cases,
  };
}
