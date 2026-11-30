import fs from "node:fs/promises";
import path from "node:path";
import type { LookoutConfig } from "./config.ts";
import { summarize, type RunResult, type SuiteId } from "./model.ts";
import { buildAlert, decide, type Alert, type NotifyState } from "./notify/alert.ts";
import { channelsFrom, deliver, type Channel, type Delivery } from "./notify/channels.ts";
import { contentType, publishersFrom, reportUrl, type PublishOutcome, type Publisher } from "./publish/publishers.ts";
import { renderReport } from "./report/html.ts";
import { renderRunLog } from "./report/log.ts";
import { renderPlaywrightReport } from "./report/playwright.ts";
import { RUN_FILES, previousResult, pruneRuns, readResult, readState, writeState } from "./run.ts";

/**
 * Everything that happens to a run after the tests finish, written once:
 *   collect → report → publish → notify → retain
 * Each stage reads and extends the same context. A stage that throws is
 * recorded and the next one still runs, so a publish outage cannot swallow
 * an alert and a chat outage cannot lose a report.
 */
export interface RunContext {
  config: LookoutConfig;
  suite: SuiteId;
  slug: string;
  dir: string;
  /** Exit code of the test runner, when this process started it. */
  exitCode?: number;
  result?: RunResult;
  outcomes: PublishOutcome[];
  alert?: Alert;
  deliveries: Delivery[];
  notes: string[];
}

export interface Stage {
  name: string;
  run(ctx: RunContext): Promise<void>;
}

export interface StageReport {
  stage: string;
  ok: boolean;
  ms: number;
  error?: string;
}

export function newContext(config: LookoutConfig, suite: SuiteId, slug: string, dir: string): RunContext {
  return { config, suite, slug, dir, outcomes: [], deliveries: [], notes: [] };
}

export async function runStages(ctx: RunContext, stages: Stage[], log: (line: string) => void = console.log): Promise<StageReport[]> {
  const reports: StageReport[] = [];
  for (const stage of stages) {
    const started = Date.now();
    try {
      await stage.run(ctx);
      reports.push({ stage: stage.name, ok: true, ms: Date.now() - started });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      reports.push({ stage: stage.name, ok: false, ms: Date.now() - started, error: message });
      log(`[lookout] ${stage.name} failed: ${message}`);
    }
  }
  return reports;
}

/** A run whose reporter never wrote a result still becomes a (failed) result, so it is published and alerted on. */
function crashedResult(ctx: RunContext): RunResult {
  const now = new Date().toISOString();
  const cases = [
    {
      id: "runner",
      title: "Test runner finished",
      group: "Runner",
      status: "failed" as const,
      durationMs: 0,
      retries: 0,
      error: `The runner exited with code ${ctx.exitCode ?? "unknown"} before writing ${RUN_FILES.result}. See ${RUN_FILES.log}.`,
      steps: [],
      findings: [],
      metrics: {},
      screenshots: [],
      tags: ["critical"],
    },
  ];
  return {
    schemaVersion: 1,
    suite: ctx.suite,
    target: { name: ctx.config.target, baseUrl: "" },
    slug: ctx.slug,
    timezone: ctx.config.timezone,
    startedAt: now,
    finishedAt: now,
    durationMs: 0,
    ...summarize(cases),
    cases,
    environment: { node: process.version, playwright: "unknown", os: process.platform, ci: Boolean(process.env.CI) },
  };
}

export const collect: Stage = {
  name: "collect",
  async run(ctx) {
    ctx.result = (await readResult(ctx.dir)) ?? crashedResult(ctx);
    await fs.mkdir(ctx.dir, { recursive: true });
    await fs.writeFile(path.join(ctx.dir, RUN_FILES.result), JSON.stringify(ctx.result, null, 2));
  },
};

export const report: Stage = {
  name: "report",
  async run(ctx) {
    if (!ctx.result) throw new Error("no result to render");
    const shots = new Map<string, string>();
    const shotDir = path.join(ctx.dir, RUN_FILES.screenshots);
    for (const name of await fs.readdir(shotDir).catch(() => [] as string[])) {
      const type = contentType(name);
      if (type.startsWith("image/")) shots.set(name, `data:${type};base64,${(await fs.readFile(path.join(shotDir, name))).toString("base64")}`);
    }
    await fs.writeFile(path.join(ctx.dir, RUN_FILES.report), renderReport(ctx.result, shots));
    const pwDir = path.join(ctx.dir, path.dirname(RUN_FILES.playwrightReport));
    await fs.mkdir(pwDir, { recursive: true });
    await fs.writeFile(path.join(ctx.dir, RUN_FILES.playwrightReport), renderPlaywrightReport(ctx.result));
    // A detailed, readable log from the result; the raw runner output (if any) is kept below it.
    const raw = await fs.readFile(path.join(ctx.dir, RUN_FILES.log), "utf8").catch(() => "");
    const detailed = renderRunLog(ctx.result);
    await fs.writeFile(path.join(ctx.dir, RUN_FILES.log), raw.trim() ? `${detailed}\n──────── runner output ────────\n${raw}` : detailed);
  },
};

export function publish(publishers?: Publisher[]): Stage {
  return {
    name: "publish",
    async run(ctx) {
      if (!ctx.result) throw new Error("no result to publish");
      const targets = publishers ?? publishersFrom(ctx.config);
      if (targets.length === 0) {
        ctx.notes.push("publish: no destination configured");
        return;
      }
      for (const publisher of targets) {
        try {
          ctx.outcomes.push(await publisher.publish({ dir: ctx.dir, result: ctx.result }));
        } catch (error) {
          ctx.outcomes.push({ publisher: publisher.name, ok: false, detail: error instanceof Error ? error.message : String(error) });
        }
      }
      const failed = ctx.outcomes.filter((outcome) => !outcome.ok);
      if (failed.length) throw new Error(failed.map((outcome) => `${outcome.publisher}: ${outcome.detail}`).join("; "));
    },
  };
}

/** `force` sends regardless of what was announced before: for an operator re-sending a run on purpose. */
export function notify(options: { channels?: Channel[]; force?: boolean } = {}): Stage {
  return {
    name: "notify",
    async run(ctx) {
      if (!ctx.result) throw new Error("no result to announce");
      const settings = ctx.config.notify;
      const previous = await previousResult(ctx.config.runsDir, ctx.suite, ctx.slug);
      ctx.alert = buildAlert(ctx.result, { previous, reportUrl: reportUrl(ctx.config, ctx.result, ctx.outcomes), mentions: settings.mentions });
      const stateName = `notify-${ctx.suite}`;
      const state = await readState<NotifyState>(ctx.config.runsDir, stateName, {});
      const decision = options.force ? { send: true, reason: "forced" } : decide(ctx.alert, state, settings);
      if (!decision.send) {
        ctx.notes.push(`notify: skipped (${decision.reason})`);
        return;
      }
      const targets = options.channels ?? channelsFrom(settings);
      if (targets.length === 0) {
        ctx.notes.push("notify: no channel configured");
        return;
      }
      ctx.deliveries = await deliver(ctx.alert, targets, { dryRun: settings.dryRun });
      if (ctx.deliveries.some((delivery) => delivery.ok) && !settings.dryRun) {
        await writeState(ctx.config.runsDir, stateName, { lastKey: ctx.alert.dedupeKey, lastSentAt: Date.now() } satisfies NotifyState);
      }
      const failed = ctx.deliveries.filter((delivery) => !delivery.ok);
      if (failed.length) throw new Error(failed.map((delivery) => `${delivery.channel}: ${delivery.detail ?? delivery.status}`).join("; "));
    },
  };
}

export const retain: Stage = {
  name: "retain",
  async run(ctx) {
    const removed = await pruneRuns(ctx.config.runsDir, ctx.suite, ctx.config.keepRuns);
    if (removed.length) ctx.notes.push(`retain: removed ${removed.length} old run(s)`);
  },
};

/** The stages a normal run goes through after the tests exit. */
export function defaultStages(options: { publish?: boolean; notify?: boolean } = {}): Stage[] {
  return [collect, report, ...(options.publish === false ? [] : [publish()]), ...(options.notify === false ? [] : [notify()]), retain];
}
