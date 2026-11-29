#!/usr/bin/env -S npx tsx
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  RUN_FILES,
  SUITES,
  buildAlert,
  channelsFrom,
  collect,
  defaultStages,
  deliver,
  listRunDirs,
  loadConfig,
  loadDotEnv,
  newContext,
  notify,
  publish,
  readResult,
  report,
  runDir,
  runSlug,
  runStages,
  type LookoutConfig,
  type RunContext,
  type Stage,
  type SuiteId,
} from "@lookout/core";
import { sampleResult } from "./sample.ts";
import { schedule } from "./schedule.ts";
import { startSink } from "./sink.ts";

const HELP = `lookout — scheduled inspection, i18n audit and API checks

  lookout run <suite> [--no-publish] [--no-notify] [--soft]
        Run a suite, then render, publish and alert. Suites: ${SUITES.join(", ")}.
        --soft exits 0 even when cases fail (for schedulers that alert instead).
  lookout report|publish|notify <suite> [slug]
        Redo one stage for a finished run (default: the latest).
  lookout schedule
        Run suites on the intervals in LOOKOUT_SCHEDULE, e.g. "inspection=30m,api=1h,i18n=12h".
  lookout alert-demo [P0|P1|P2|P3|OK]
        Send a sample alert to every configured channel.
  lookout sink [--port 8787] [--dir sink-data]
        Local stand-in for Telegram, Slack, Lark and the publish API, to try alerts with no accounts.
`;

const flag = (args: string[], name: string) => args.includes(`--${name}`);
const option = (args: string[], name: string) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};

function asSuite(value: string | undefined): SuiteId {
  if (!(SUITES as readonly string[]).includes(value ?? "")) {
    console.error(`Unknown suite "${value ?? ""}". Choose one of: ${SUITES.join(", ")}`);
    process.exit(2);
  }
  return value as SuiteId;
}

/** Starts Playwright for one suite and copies everything it prints into the run log. */
function runPlaywright(suite: SuiteId, slug: string, dir: string): Promise<number> {
  fs.mkdirSync(dir, { recursive: true });
  const log = fs.createWriteStream(path.join(dir, RUN_FILES.log));
  const child = spawn("npx", ["playwright", "test", `--project=${suite}`], {
    env: { ...process.env, LOOKOUT_SUITE: suite, LOOKOUT_RUN_SLUG: slug, LOOKOUT_RUN_DIR: dir, FORCE_COLOR: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (chunk: Buffer) => {
      process.stdout.write(chunk);
      log.write(chunk);
    });
  }
  return new Promise((resolve) => child.on("close", (code) => log.end(() => resolve(code ?? 1))));
}

function summary(ctx: RunContext, stages: Awaited<ReturnType<typeof runStages>>): void {
  const result = ctx.result;
  if (result) {
    console.log(`\n[lookout] ${result.suite} ${result.slug}: ${result.status.toUpperCase()} — ${result.totals.passed + result.totals.flaky}/${result.totals.total} passed (${result.passRate}%)`);
  }
  for (const outcome of ctx.outcomes) console.log(`[lookout] published via ${outcome.publisher}: ${outcome.ok ? (outcome.url ?? "ok") : outcome.detail}`);
  for (const delivery of ctx.deliveries) console.log(`[lookout] alert via ${delivery.channel}: ${delivery.ok ? (delivery.detail ?? "sent") : (delivery.detail ?? delivery.status)}`);
  for (const note of ctx.notes) console.log(`[lookout] ${note}`);
  console.log(`[lookout] stages: ${stages.map((stage) => `${stage.stage} ${stage.ok ? "ok" : "FAILED"} (${stage.ms} ms)`).join(" → ")}`);
  console.log(`[lookout] report: ${path.join(ctx.dir, RUN_FILES.report)}`);
}

/** Runs a suite end to end. Returns true when every case passed and every stage worked. */
export async function runSuite(config: LookoutConfig, suite: SuiteId, options: { publish?: boolean; notify?: boolean } = {}): Promise<boolean> {
  const slug = runSlug(new Date(), config.timezone);
  const dir = runDir(config.runsDir, suite, slug);
  const ctx = newContext(config, suite, slug, dir);
  ctx.exitCode = await runPlaywright(suite, slug, dir);
  const stages = await runStages(ctx, defaultStages(options));
  summary(ctx, stages);
  return ctx.result?.status === "passed" && stages.every((stage) => stage.ok);
}

async function redo(config: LookoutConfig, suite: SuiteId, slug: string | undefined, stages: Stage[]): Promise<boolean> {
  const dir = slug ? runDir(config.runsDir, suite, slug) : (await listRunDirs(config.runsDir, suite))[0];
  if (!dir || !(await readResult(dir))) {
    console.error(`No finished ${suite} run found${slug ? ` for ${slug}` : ""} under ${config.runsDir}.`);
    return false;
  }
  const ctx = newContext(config, suite, path.basename(dir), dir);
  const reports = await runStages(ctx, [collect, ...stages]);
  summary(ctx, reports);
  return reports.every((stage) => stage.ok);
}

async function main(): Promise<void> {
  loadDotEnv();
  const [command, ...args] = process.argv.slice(2);
  const config = loadConfig();
  const positional = args.filter((arg, index) => !arg.startsWith("--") && !args[index - 1]?.match(/^--(port|dir)$/));

  switch (command) {
    case "run": {
      const ok = await runSuite(config, asSuite(positional[0]), { publish: !flag(args, "no-publish"), notify: !flag(args, "no-notify") });
      process.exit(ok || flag(args, "soft") ? 0 : 1);
      break;
    }
    case "report":
      process.exit((await redo(config, asSuite(positional[0]), positional[1], [report])) ? 0 : 1);
      break;
    case "publish":
      process.exit((await redo(config, asSuite(positional[0]), positional[1], [report, publish()])) ? 0 : 1);
      break;
    case "notify":
      // Asking for it by hand is the point, so the "already announced" rule does not apply.
      process.exit((await redo(config, asSuite(positional[0]), positional[1], [notify({ force: true })])) ? 0 : 1);
      break;
    case "schedule":
      await schedule((suite) => runSuite(config, suite));
      break;
    case "alert-demo": {
      const level = (positional[0] ?? "P1").toUpperCase();
      const channels = channelsFrom(config.notify);
      if (channels.length === 0) {
        console.error("No alert channel is configured. Set TELEGRAM_*, SLACK_WEBHOOK_URL, LARK_WEBHOOK_URL or ALERT_WEBHOOK_URL, or start `lookout sink`.");
        process.exit(2);
      }
      const alert = buildAlert(sampleResult(level, config.timezone), { reportUrl: config.reportBaseUrl, mentions: config.notify.mentions });
      const deliveries = await deliver(alert, channels, { dryRun: config.notify.dryRun });
      for (const delivery of deliveries) console.log(`${delivery.channel}: ${delivery.ok ? (delivery.detail ?? "sent") : `FAILED ${delivery.detail ?? delivery.status}`}`);
      process.exit(deliveries.every((delivery) => delivery.ok) ? 0 : 1);
      break;
    }
    case "sink":
      await startSink({ port: Number(option(args, "port") ?? process.env.PORT ?? 8787), dir: path.resolve(option(args, "dir") ?? "sink-data"), secret: process.env.LOOKOUT_PORTAL_SECRET });
      break;
    default:
      console.log(HELP);
      process.exit(command && command !== "help" && command !== "--help" ? 2 : 0);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : error);
  process.exit(1);
});
