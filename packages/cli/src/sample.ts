import { runSlug, summarize, type CaseResult, type RunResult } from "@lookout/core";

const blank = (id: string, title: string, group: string): CaseResult => ({
  id,
  title,
  group,
  status: "passed",
  durationMs: 1_800,
  retries: 0,
  steps: [],
  findings: [],
  metrics: {},
  screenshots: [],
  tags: [],
});

/** A made-up run for `lookout alert-demo`, shaped to land on the requested alert level. */
export function sampleResult(level: string, timezone: string): RunResult {
  const cases = Array.from({ length: 20 }, (_, index) => blank(`sample-${index + 1}`, `Sample page ${index + 1}`, index < 12 ? "Pages" : "API health"));
  const fail = (index: number, error: string, tags: string[] = []) => {
    const item = cases[index] as CaseResult;
    item.status = "failed";
    item.error = error;
    item.tags = tags;
  };
  if (level === "P0") {
    fail(0, "Sign-in page did not load: net::ERR_CONNECTION_REFUSED", ["critical"]);
    fail(12, "GET /api/me answered 503");
  } else if (level === "P1") {
    for (const index of [1, 2, 3, 13]) fail(index, "GET /api/orders answered 500");
  } else if (level === "P2") {
    fail(4, 'Expected content is shown: "Release notes" was not visible');
  } else if (level === "P3") {
    (cases[5] as CaseResult).findings.push({ kind: "untranslated", severity: "major", message: "Still in English", text: "Updated with every release", locale: "zh" });
  }
  const now = new Date();
  return {
    schemaVersion: 1,
    suite: "inspection",
    target: { name: "sample", baseUrl: "https://example.test" },
    slug: runSlug(now, timezone),
    timezone,
    startedAt: new Date(now.getTime() - 96_000).toISOString(),
    finishedAt: now.toISOString(),
    durationMs: 96_000,
    ...summarize(cases),
    cases,
    environment: { node: process.version, playwright: "sample", os: process.platform, ci: false },
  };
}
