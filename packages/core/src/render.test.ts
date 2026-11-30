import assert from "node:assert/strict";
import test from "node:test";
import { summarize, type CaseResult, type RunResult } from "./model.ts";
import { renderReport } from "./report/html.ts";
import { renderRunLog } from "./report/log.ts";
import { renderPlaywrightReport } from "./report/playwright.ts";

const base = (cases: CaseResult[]): RunResult => ({
  schemaVersion: 1, suite: "i18n", target: { name: "lyra", baseUrl: "https://lyra.test" }, slug: "2026-11-30_09-00-00", timezone: "UTC",
  startedAt: "2026-11-30T09:00:00.000Z", finishedAt: "2026-11-30T09:02:00.000Z", durationMs: 120000, ...summarize(cases), cases,
  environment: { node: "v22", playwright: "1.65.1", os: "linux x64", ci: true },
});
const withCmp: CaseResult = {
  id: "overview", title: "Overview", group: "中文", status: "passed", durationMs: 4000, retries: 0, steps: [{ name: "Read the English copy", status: "passed", durationMs: 1900 }],
  findings: [{ kind: "untranslated", severity: "major", message: "Still in English", text: "Release notes", locale: "zh" }], metrics: { texts: 186 }, screenshots: ["overview-baseline.jpg", "overview-findings.jpg"],
  comparisons: [{ title: "Overview — English vs 中文", before: { label: "English", screenshot: "overview-baseline.jpg" }, after: { label: "中文", screenshot: "overview-findings.jpg" }, note: "1 issue highlighted" }], tags: ["zh"],
};
const shots = new Map([["overview-baseline.jpg", "data:image/jpeg;base64,AAA"], ["overview-findings.jpg", "data:image/jpeg;base64,BBB"]]);

test("the report shows a comparison pair with both labels and images", () => {
  const html = renderReport(base([withCmp]), shots);
  assert.match(html, /Overview — English vs 中文/);
  assert.match(html, /<figcaption>English<\/figcaption>/);
  assert.match(html, /<figcaption>中文<\/figcaption>/);
  assert.equal((html.match(/data:image\/jpeg;base64,(AAA|BBB)/g) ?? []).length, 2);
  // A screenshot shown in a pair is not also shown as a loose thumbnail.
  assert.ok(!html.includes('class="shots"'));
});

test("the report is self-contained and escapes case titles", () => {
  const html = renderReport(base([{ ...withCmp, title: "<x>", comparisons: [], screenshots: [] }]), new Map());
  assert.ok(html.startsWith("<!doctype html>"));
  assert.ok(!/(src|href)="https?:/.test(html));
  assert.match(html, /&lt;x&gt;/);
});

test("the Playwright-style report counts and lists the cases in Playwright's shape", () => {
  const cases: CaseResult[] = [
    { ...withCmp, id: "a", status: "passed" },
    { ...withCmp, id: "b", title: "Wallet", status: "failed", error: "boom", group: "English" },
    { ...withCmp, id: "c", title: "Flaky one", status: "flaky", group: "English" },
  ];
  const html = renderPlaywrightReport(base(cases));
  assert.match(html, /Playwright report/);
  assert.match(html, /1<small>passed<\/small>/);
  assert.match(html, /1<small>failed<\/small>/);
  assert.match(html, /1<small>flaky<\/small>/);
  assert.match(html, /i18n\.spec\.ts › 中文/);
  assert.match(html, /i18n\.spec\.ts › English/);
  assert.match(html, /<div class="err">boom<\/div>/);
  assert.ok(!/(src|href)="https?:/.test(html));
});

test("the run log lists every case and step with a running clock and a summary", () => {
  const log = renderRunLog(base([{ ...withCmp, id: "a" }, { ...withCmp, id: "b", title: "Wallet", status: "failed", error: "Expected 200, got 502" }]));
  assert.match(log, /Lookout i18n audit — lyra/);
  assert.match(log, /\[09:00:00\] ▶ Overview/);
  assert.match(log, /· Read the English copy — 1.9s/);
  assert.match(log, /MAJOR untranslated: Still in English — "Release notes"/);
  assert.match(log, /! Expected 200, got 502/);
  assert.match(log, /summary {2}1 passed · 1 failed/);
});
