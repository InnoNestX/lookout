#!/usr/bin/env -S npx tsx
import path from "node:path";
import {
  SUITES,
  buildAlert,
  channelsFrom,
  collect,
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
  runStages,
  type LookoutConfig,
  type Stage,
  type SuiteId,
} from "@lookout/core";
import { runSuite, summary } from "./runner.ts";
import { sampleResult } from "./sample.ts";
import { schedule } from "./schedule.ts";
import { simulate } from "./simulate.ts";
import { startSink } from "./sink.ts";

const HELP = `lookout — scheduled inspection, i18n audit and API checks

  lookout run <suite> [--no-publish] [--no-notify] [--soft]
        Run a suite, then render, publish and alert. Suites: ${SUITES.join(", ")}.
        --soft exits 0 even when cases fail (for schedulers that alert instead).
  lookout simulate <suite> [--runs N] [--days D] [--publish]
        Run once for real, then derive a history of earlier runs to populate a
        portal. --publish sends them all; otherwise they stay under ./runs.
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
const intOption = (args: string[], name: string, fallback: number) => {
  const value = Number(option(args, name));
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
};

function asSuite(value: string | undefined): SuiteId {
  if (!(SUITES as readonly string[]).includes(value ?? "")) {
    console.error(`Unknown suite "${value ?? ""}". Choose one of: ${SUITES.join(", ")}`);
    process.exit(2);
  }
  return value as SuiteId;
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
    case "simulate": {
      const ok = await simulate(config, asSuite(positional[0]), {
        runs: intOption(args, "runs", 7),
        days: intOption(args, "days", 6),
        publish: flag(args, "publish"),
      });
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
