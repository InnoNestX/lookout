import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FullConfig, Reporter, TestCase, TestResult } from "@playwright/test/reporter";
import { RUN_FILES, summarize, type CaseResult, type RunResult, type SuiteId } from "@lookout/core";
import { CASE_ATTACHMENT, type CaseRecord } from "./fixtures.ts";

export interface ReporterOptions {
  suite: SuiteId;
  target: { name: string; baseUrl: string };
  runDir: string;
  slug: string;
  timezone: string;
}

const STATUS: Record<ReturnType<TestCase["outcome"]>, CaseResult["status"]> = {
  expected: "passed",
  unexpected: "failed",
  flaky: "flaky",
  skipped: "skipped",
};
const plain = (value: string) => value.replace(/\u001b\[[0-9;]*m/g, "");

/**
 * Turns Playwright's results into the run result every later stage reads.
 * It writes result.json and nothing else: rendering, publishing and alerting
 * belong to the pipeline, so they behave the same when a run is replayed.
 */
export default class LookoutReporter implements Reporter {
  private readonly finished = new Map<string, { test: TestCase; result: TestResult }>();
  private startedAt = new Date();
  private playwrightVersion = "unknown";

  constructor(private readonly options: ReporterOptions) {}

  onBegin(config: FullConfig): void {
    this.startedAt = new Date();
    this.playwrightVersion = config.version;
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    // Retries end several times; the last attempt is the one that counts.
    this.finished.set(test.id, { test, result });
  }

  onEnd(): void {
    const cases = [...this.finished.values()].map(({ test, result }) => this.toCase(test, result));
    const finishedAt = new Date();
    const run: RunResult = {
      schemaVersion: 1,
      suite: this.options.suite,
      target: this.options.target,
      slug: this.options.slug,
      timezone: this.options.timezone,
      startedAt: this.startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs: finishedAt.getTime() - this.startedAt.getTime(),
      ...summarize(cases),
      cases,
      environment: {
        node: process.version,
        playwright: this.playwrightVersion,
        os: `${os.platform()} ${os.arch()}`,
        ci: Boolean(process.env.CI),
        commit: process.env.GITHUB_SHA ?? process.env.CI_COMMIT_SHA,
      },
    };
    fs.mkdirSync(this.options.runDir, { recursive: true });
    fs.writeFileSync(path.join(this.options.runDir, RUN_FILES.result), JSON.stringify(run, null, 2));
  }

  printsToStdio(): boolean {
    return false;
  }

  private toCase(test: TestCase, result: TestResult): CaseResult {
    const attached = result.attachments.find((item) => item.name === CASE_ATTACHMENT)?.body;
    let record: Partial<CaseRecord> = {};
    try {
      if (attached) record = JSON.parse(attached.toString("utf8")) as CaseRecord;
    } catch {
      /* a test that crashed before flushing still gets a case from Playwright's own data */
    }
    const status = STATUS[test.outcome()];
    const error = status === "failed" ? plain(result.errors.map((item) => item.message ?? item.value ?? "").join("\n")).trim().slice(0, 1200) : undefined;
    return {
      id: record.id ?? test.id,
      title: test.title,
      group: record.group ?? test.parent.title ?? "General",
      status,
      durationMs: result.duration,
      retries: result.retry,
      error: error || undefined,
      steps: record.steps ?? [],
      findings: record.findings ?? [],
      metrics: record.metrics ?? {},
      screenshots: record.screenshots ?? [],
      comparisons: record.comparisons ?? [],
      tags: record.tags ?? [],
    };
  }
}
