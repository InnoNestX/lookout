import fs from "node:fs/promises";
import path from "node:path";
import { test as base, type Page, type TestInfo } from "@playwright/test";
import type { CaseResult, Comparison, Finding, Severity, Step } from "@lookout/core";
import { PageProbe } from "./probe.ts";
import type { StepFn, Target } from "./target.ts";

/** Attachment the reporter reads to build a case; see reporter.ts. */
export const CASE_ATTACHMENT = "lookout-case";
export type CaseRecord = Pick<CaseResult, "id" | "group" | "steps" | "findings" | "metrics" | "screenshots" | "comparisons" | "tags">;

const SCREENSHOT_DIR = path.join(process.env.LOOKOUT_RUN_DIR ?? "runs/adhoc", "screenshots");
const FAILING: readonly Severity[] = ["critical", "major"];

/**
 * What a test writes down while it runs. The same recorder serves page
 * checks, i18n audits and API flows, which is why the report, the publish
 * step and the alerts never need to know which suite produced a case.
 */
export class Recorder {
  readonly steps: Step[] = [];
  readonly findings: Finding[] = [];
  readonly metrics: Record<string, number> = {};
  readonly screenshots: string[] = [];
  readonly comparisons: Comparison[] = [];

  constructor(private readonly info: TestInfo, private readonly meta: { id: string; group: string; tags: string[] }) {}

  /** A named step: timed, shown in the report, and a Playwright step in the trace. */
  step: StepFn = async (name, body) => {
    const started = Date.now();
    try {
      const value = await base.step(name, body);
      this.steps.push({ name, status: "passed", durationMs: Date.now() - started });
      return value;
    } catch (error) {
      const detail = (error instanceof Error ? error.message : String(error)).split("\n")[0]?.slice(0, 300);
      this.steps.push({ name, status: "failed", durationMs: Date.now() - started, detail });
      throw error;
    }
  };

  finding(...items: Finding[]): void {
    for (const item of items) {
      const same = this.findings.find((known) => known.kind === item.kind && known.message === item.message && known.text === item.text);
      if (same) same.count = (same.count ?? 1) + (item.count ?? 1);
      else this.findings.push({ ...item });
    }
  }

  metric(name: string, value: number): void {
    this.metrics[name] = Math.round(value * 10) / 10;
  }

  /** Saves a compact JPEG of the viewport into the run folder and returns its file name. */
  async screenshot(page: Page, label: string, options: { fullPage?: boolean } = {}): Promise<string | undefined> {
    const name = `${this.meta.id}-${label}`.replace(/[^a-z0-9._-]+/gi, "-").toLowerCase() + ".jpg";
    try {
      await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, name), type: "jpeg", quality: 55, scale: "css", animations: "disabled", fullPage: options.fullPage ?? false });
      this.screenshots.push(name);
      return name;
    } catch {
      return undefined; // a page that has crashed cannot be photographed; the failure itself is already recorded
    }
  }

  /** Records a side-by-side screenshot pair for the report (before/after, locale A/B, prod/test). */
  compare(cmp: Comparison): void {
    this.comparisons.push(cmp);
  }

  /** Fails the test when anything serious was recorded. Minor findings stay in the report without failing it. */
  assertClean(): void {
    const serious = this.findings.filter((item) => FAILING.includes(item.severity));
    if (serious.length === 0) return;
    const lines = serious.slice(0, 5).map((item) => `- [${item.kind}] ${item.message}${item.text ? `: ${item.text}` : ""}`);
    throw new Error(`${serious.length} blocking finding${serious.length === 1 ? "" : "s"}\n${lines.join("\n")}`);
  }

  async flush(): Promise<void> {
    const body: CaseRecord = { ...this.meta, steps: this.steps, findings: this.findings, metrics: this.metrics, screenshots: this.screenshots, comparisons: this.comparisons };
    await this.info.attach(CASE_ATTACHMENT, { body: JSON.stringify(body), contentType: "application/json" });
  }
}

export interface CaseMeta {
  id: string;
  group: string;
  tags?: string[];
}

const CASE_ANNOTATION = "lookout";

/** Test details that carry a case's id, group and tags to the recorder and into Playwright's own tag filter. */
export function details(meta: CaseMeta) {
  return {
    tag: (meta.tags ?? []).map((tag) => `@${tag}`),
    annotation: { type: CASE_ANNOTATION, description: JSON.stringify(meta) },
  };
}

interface Fixtures {
  record: Recorder;
  probe: PageProbe;
}

interface WorkerFixtures {
  target: Target;
  /** Path to the saved sign-in, created once per worker. */
  signedIn: string | undefined;
}

/**
 * The test object every suite uses. It adds three things to Playwright's own:
 * a signed-in browser state shared by pages and API calls, a recorder, and a
 * probe that watches the page in the background.
 */
export function createTest(target: Target) {
  return base.extend<Fixtures, WorkerFixtures>({
    target: [async ({}, use) => use(target), { scope: "worker" }],

    signedIn: [
      async ({ playwright }, use, workerInfo) => {
        if (!target.signIn) return use(undefined);
        const file = path.join(workerInfo.project.outputDir, ".auth", `${target.name}-${workerInfo.workerIndex}.json`);
        const context = await playwright.request.newContext({ baseURL: target.baseUrl });
        try {
          await target.signIn(context);
          await fs.mkdir(path.dirname(file), { recursive: true });
          await context.storageState({ path: file });
        } finally {
          await context.dispose();
        }
        await use(file);
      },
      { scope: "worker" },
    ],

    storageState: async ({ signedIn }, use) => use(signedIn),

    record: async ({}, use, testInfo) => {
      const declared = testInfo.annotations.find((item) => item.type === CASE_ANNOTATION)?.description;
      const meta: Partial<CaseMeta> = declared ? (JSON.parse(declared) as CaseMeta) : {};
      const recorder = new Recorder(testInfo, {
        id: meta.id || testInfo.titlePath.slice(1).join(" ").replace(/\W+/g, "-").toLowerCase(),
        group: meta.group || testInfo.titlePath[1] || "General",
        tags: meta.tags ?? [],
      });
      await use(recorder);
      await recorder.flush();
    },

    probe: async ({ page }, use) => use(new PageProbe(page, target)),
  });
}

export type LookoutTest = ReturnType<typeof createTest>;
