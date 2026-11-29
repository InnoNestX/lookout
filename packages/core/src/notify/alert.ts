import crypto from "node:crypto";
import { SUITE_LABEL, type CaseResult, type RunResult } from "../model.ts";

/**
 * One alert model for every channel. A channel only decides how to draw it;
 * what is said, how urgent it is and whether it is sent at all is decided here.
 */
export type AlertLevel = "P0" | "P1" | "P2" | "P3" | "OK";
export type AlertKind = "failure" | "warning" | "recovery" | "passed";

export interface Alert {
  kind: AlertKind;
  level: AlertLevel;
  title: string;
  suite: string;
  target: string;
  slug: string;
  startedAt: string;
  timezone: string;
  durationMs: number;
  passed: number;
  failed: number;
  total: number;
  passRate: number;
  /** The first few failed cases, one line each. */
  failures: { title: string; group: string; reason: string }[];
  /** Failed cases beyond the ones listed. */
  moreFailures: number;
  findings: { kind: string; count: number }[];
  reportUrl?: string;
  mentions: string[];
  /** Same failing set, same key: lets the sender stay quiet on repeats. */
  dedupeKey: string;
}

export const LEVEL_RANK: Record<AlertLevel, number> = { P0: 0, P1: 1, P2: 2, P3: 3, OK: 4 };
export const LEVEL_LABEL: Record<AlertLevel, string> = {
  P0: "Critical",
  P1: "High",
  P2: "Medium",
  P3: "Low",
  OK: "Passed",
};
export const LEVEL_EMOJI: Record<AlertLevel, string> = { P0: "🔴", P1: "🟠", P2: "🟡", P3: "🔵", OK: "🟢" };
const MAX_FAILURES = 5;

const firstLine = (value: string | undefined) => (value ?? "").split("\n")[0]?.replace(/\s+/g, " ").trim().slice(0, 160) ?? "";

function reasonOf(item: CaseResult): string {
  const failedStep = item.steps.find((step) => step.status === "failed");
  return firstLine(item.error) || firstLine(failedStep?.detail) || item.findings[0]?.message || "failed";
}

/**
 * P0: a case tagged `critical` failed, or at least half the run failed.
 * P1: at least a fifth failed.  P2: anything else failed.
 * P3: nothing failed but major findings were recorded.  OK: clean.
 */
export function levelOf(result: RunResult): AlertLevel {
  const failed = result.cases.filter((item) => item.status === "failed");
  if (failed.length === 0) {
    const major = result.cases.some((item) => item.findings.some((finding) => finding.severity === "critical" || finding.severity === "major"));
    return major ? "P3" : "OK";
  }
  const counted = Math.max(1, result.totals.total - result.totals.skipped);
  const share = failed.length / counted;
  if (share >= 0.5 || failed.some((item) => item.tags.includes("critical"))) return "P0";
  return share >= 0.2 ? "P1" : "P2";
}

export function buildAlert(result: RunResult, options: { previous?: RunResult | null; reportUrl?: string; mentions?: string[] } = {}): Alert {
  const failed = result.cases.filter((item) => item.status === "failed");
  const level = levelOf(result);
  const recovered = level === "OK" && options.previous?.status === "failed";
  const kind: AlertKind = failed.length > 0 ? "failure" : level === "P3" ? "warning" : recovered ? "recovery" : "passed";
  const suite = SUITE_LABEL[result.suite];
  const headline =
    kind === "failure"
      ? `${suite} failed: ${failed.length} of ${result.totals.total}`
      : kind === "warning"
        ? `${suite} passed with findings`
        : kind === "recovery"
          ? `${suite} recovered`
          : `${suite} passed`;
  const failingIds = failed.map((item) => item.id).sort().join("|");
  return {
    kind,
    level,
    title: `[${level}] ${headline}`,
    suite: result.suite,
    target: result.target.name,
    slug: result.slug,
    startedAt: result.startedAt,
    timezone: result.timezone,
    durationMs: result.durationMs,
    passed: result.totals.passed + result.totals.flaky,
    failed: failed.length,
    total: result.totals.total,
    passRate: result.passRate,
    failures: failed.slice(0, MAX_FAILURES).map((item) => ({ title: item.title, group: item.group, reason: reasonOf(item) })),
    moreFailures: Math.max(0, failed.length - MAX_FAILURES),
    findings: Object.entries(result.findingsByKind)
      .map(([name, count]) => ({ kind: name, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 6),
    reportUrl: options.reportUrl,
    mentions: options.mentions ?? [],
    dedupeKey: `${result.suite}:${result.target.name}:${kind}:${crypto.createHash("sha1").update(failingIds).digest("hex").slice(0, 12)}`,
  };
}

export interface NotifyState {
  lastKey?: string;
  lastSentAt?: number;
}

export interface NotifyPolicy {
  minLevel: AlertLevel;
  always: boolean;
  repeatAfterMinutes: number;
}

/**
 * Whether this alert is worth a message. Recoveries are always announced;
 * a green run is silent unless asked for; the same failing set is not
 * repeated until `repeatAfterMinutes` has passed.
 */
export function decide(alert: Alert, state: NotifyState, policy: NotifyPolicy, now = Date.now()): { send: boolean; reason: string } {
  if (alert.kind === "recovery") return { send: true, reason: "recovered" };
  if (alert.kind === "passed") return policy.always ? { send: true, reason: "always" } : { send: false, reason: "passed, nothing to report" };
  if (LEVEL_RANK[alert.level] > LEVEL_RANK[policy.minLevel]) return { send: false, reason: `below ${policy.minLevel}` };
  const repeat = state.lastKey === alert.dedupeKey && now - (state.lastSentAt ?? 0) < policy.repeatAfterMinutes * 60_000;
  return repeat ? { send: false, reason: "same failure already announced" } : { send: true, reason: alert.kind };
}

export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

export function formatWhen(iso: string, timezone: string): string {
  return `${new Intl.DateTimeFormat("en-CA", { timeZone: timezone, dateStyle: "short", timeStyle: "short", hourCycle: "h23" }).format(new Date(iso))} ${timezone}`;
}
