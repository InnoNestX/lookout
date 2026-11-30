import { SUITE_LABEL, type CaseResult, type RunResult } from "../model.ts";

/**
 * A detailed, human-readable run log rendered from the result model: a line
 * per case and per step, with a running clock, findings and errors. It reads
 * like a test runner's console output and is the same for a real run and a
 * simulated one, so the portal's "Run log" tab is always populated.
 */
const pad = (n: number) => String(n).padStart(2, "0");

function clock(base: number, offset: number, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date(base + offset));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return `${get("hour")}:${get("minute")}:${get("second")}`;
}

const dur = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`);
const MARK: Record<CaseResult["status"], string> = { passed: "✓", failed: "✕", flaky: "⚠", skipped: "∅" };

export function renderRunLog(result: RunResult): string {
  const base = Date.parse(result.startedAt) || Date.now();
  const lines: string[] = [];
  lines.push(`Lookout ${SUITE_LABEL[result.suite]} — ${result.target.name}`);
  lines.push(`run      ${result.slug}`);
  lines.push(`target   ${result.target.baseUrl}`);
  lines.push(`started  ${result.startedAt}`);
  lines.push(`env      Playwright ${result.environment.playwright} · Node ${result.environment.node} · ${result.environment.os}${result.environment.ci ? " · CI" : ""}`);
  lines.push(`running  ${result.totals.total} tests`);
  lines.push("");

  let cursor = 0;
  let lastGroup = "";
  for (const item of result.cases) {
    if (item.group !== lastGroup) {
      lines.push(`──────── ${item.group} ────────`);
      lastGroup = item.group;
    }
    const at = (extra = 0) => clock(base, cursor + extra, result.timezone);
    lines.push(`[${at()}] ▶ ${item.title}${item.tags.length ? `  (${item.tags.join(", ")})` : ""}`);
    let stepAt = 0;
    for (const step of item.steps) {
      const flag = step.status === "failed" ? "✕" : step.status === "skipped" ? "∅" : "·";
      lines.push(`[${at(stepAt)}]    ${flag} ${step.name} — ${dur(step.durationMs)}${step.detail ? ` — ${step.detail}` : ""}`);
      stepAt += step.durationMs;
    }
    for (const [name, value] of Object.entries(item.metrics)) lines.push(`[${at(item.durationMs)}]      metric ${name}=${value}`);
    for (const finding of item.findings) {
      lines.push(`[${at(item.durationMs)}]      ${finding.severity.toUpperCase()} ${finding.kind}: ${finding.message}${finding.text ? ` — "${finding.text}"` : ""}${finding.count && finding.count > 1 ? ` (×${finding.count})` : ""}`);
    }
    if (item.error) for (const line of item.error.split("\n")) lines.push(`[${at(item.durationMs)}]      ! ${line}`);
    lines.push(`[${at(item.durationMs)}] ${MARK[item.status]} ${item.title} — ${item.status} — ${dur(item.durationMs)}${item.retries ? ` (after ${item.retries} ${item.retries === 1 ? "retry" : "retries"})` : ""}`);
    cursor += item.durationMs;
  }

  lines.push("");
  const t = result.totals;
  lines.push(`finished ${result.finishedAt}`);
  lines.push(`summary  ${t.passed} passed · ${t.failed} failed · ${t.flaky} flaky · ${t.skipped} skipped — ${result.passRate.toFixed(1)}% over ${dur(result.durationMs)}`);
  return lines.join("\n") + "\n";
}
