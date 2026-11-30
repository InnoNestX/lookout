/**
 * The one result model every suite writes and every later stage reads.
 * Inspection, i18n and API runs differ in what a case checks, not in how a
 * run is stored, rendered, published or alerted on.
 */

export const SUITES = ["inspection", "i18n", "api"] as const;
export type SuiteId = (typeof SUITES)[number];
/** How a suite is called in reports and alerts. */
export const SUITE_LABEL: Record<SuiteId, string> = { inspection: "Inspection", i18n: "i18n audit", api: "API checks" };

export type CaseStatus = "passed" | "failed" | "skipped" | "flaky";
export type Severity = "critical" | "major" | "minor" | "info";

/** Something a check noticed. A case can pass and still carry minor findings. */
export interface Finding {
  kind: string;
  severity: Severity;
  message: string;
  locale?: string;
  route?: string;
  /** The offending text or value, trimmed. */
  text?: string;
  expected?: string;
  selector?: string;
  /** File name inside the run folder. */
  screenshot?: string;
  count?: number;
}

export interface Step {
  name: string;
  status: "passed" | "failed" | "skipped";
  durationMs: number;
  detail?: string;
}

/** One screenshot: a label and the file name it is stored under in the run folder. */
export interface Shot {
  label: string;
  screenshot: string;
}

/**
 * Two screenshots shown side by side: the same page in two states (on load vs
 * after interaction), two locales, or two environments. `note` says what to
 * look for, e.g. "2 untranslated strings highlighted" or "LCP +0.4s".
 */
export interface Comparison {
  title: string;
  before: Shot;
  after: Shot;
  note?: string;
}

export interface CaseResult {
  id: string;
  title: string;
  /** Section the case is listed under: a page area, a locale, an API flow. */
  group: string;
  status: CaseStatus;
  durationMs: number;
  retries: number;
  error?: string;
  steps: Step[];
  findings: Finding[];
  /** Numbers worth trending: load time, response time, node count. */
  metrics: Record<string, number>;
  screenshots: string[];
  /** Side-by-side screenshot pairs: before/after, locale A/B, prod/test. */
  comparisons?: Comparison[];
  tags: string[];
}

export interface Totals {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  flaky: number;
}

export interface RunResult {
  schemaVersion: 1;
  suite: SuiteId;
  target: { name: string; baseUrl: string };
  /** Folder name and public id of the run: YYYY-MM-DD_HH-mm-ss in the configured timezone. */
  slug: string;
  timezone: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  status: "passed" | "failed";
  totals: Totals;
  /** 0–100, one decimal. Skipped cases are left out of the denominator. */
  passRate: number;
  groups: { name: string; totals: Totals }[];
  findingsByKind: Record<string, number>;
  cases: CaseResult[];
  environment: { node: string; playwright: string; os: string; ci: boolean; commit?: string };
}

export const SEVERITY_ORDER: Record<Severity, number> = { critical: 0, major: 1, minor: 2, info: 3 };

export function emptyTotals(): Totals {
  return { total: 0, passed: 0, failed: 0, skipped: 0, flaky: 0 };
}

export function tally(cases: readonly Pick<CaseResult, "status">[]): Totals {
  const totals = emptyTotals();
  for (const item of cases) {
    totals.total += 1;
    totals[item.status] += 1;
  }
  return totals;
}

export function passRate(totals: Totals): number {
  const counted = totals.total - totals.skipped;
  if (counted <= 0) return 100;
  return Math.round(((totals.passed + totals.flaky) / counted) * 1000) / 10;
}

/** Derives every aggregate from the case list, so the two can never disagree. */
export function summarize(cases: CaseResult[]): Pick<RunResult, "status" | "totals" | "passRate" | "groups" | "findingsByKind"> {
  const totals = tally(cases);
  const byGroup = new Map<string, CaseResult[]>();
  const findingsByKind: Record<string, number> = {};
  for (const item of cases) {
    byGroup.set(item.group, [...(byGroup.get(item.group) ?? []), item]);
    for (const finding of item.findings) {
      findingsByKind[finding.kind] = (findingsByKind[finding.kind] ?? 0) + (finding.count ?? 1);
    }
  }
  return {
    status: totals.failed > 0 ? "failed" : "passed",
    totals,
    passRate: passRate(totals),
    groups: [...byGroup].map(([name, items]) => ({ name, totals: tally(items) })),
    findingsByKind,
  };
}

/** The worst findings first; ties keep their original order. */
export function sortFindings(findings: readonly Finding[]): Finding[] {
  return findings
    .map((finding, index) => ({ finding, index }))
    .sort((a, b) => SEVERITY_ORDER[a.finding.severity] - SEVERITY_ORDER[b.finding.severity] || a.index - b.index)
    .map((entry) => entry.finding);
}
