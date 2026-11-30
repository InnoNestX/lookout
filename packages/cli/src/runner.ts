import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  RUN_FILES,
  defaultStages,
  newContext,
  runDir,
  runSlug,
  runStages,
  type LookoutConfig,
  type RunContext,
  type StageReport,
  type SuiteId,
} from "@lookout/core";

/** Starts Playwright for one suite and copies everything it prints into the run log. */
export function runPlaywright(suite: SuiteId, slug: string, dir: string): Promise<number> {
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

export function summary(ctx: RunContext, stages: StageReport[]): void {
  const result = ctx.result;
  if (result) {
    console.log(`\n[lookout] ${result.suite} ${result.slug}: ${result.status.toUpperCase()} — ${result.totals.passed + result.totals.flaky}/${result.totals.total} passed (${result.passRate}%)`);
  }
  for (const outcome of ctx.outcomes) console.log(`[lookout] published via ${outcome.publisher}: ${outcome.ok ? (outcome.url ?? "ok") : outcome.detail}`);
  for (const delivery of ctx.deliveries) console.log(`[lookout] alert via ${delivery.channel}: ${delivery.ok ? (delivery.detail ?? "sent") : (delivery.detail ?? delivery.status)}`);
  for (const note of ctx.notes) console.log(`[lookout] ${note}`);
  console.log(`[lookout] stages: ${stages.map((stage) => `${stage.stage} ${stage.ok ? "ok" : "FAILED"} (${stage.ms} ms)`).join(" → ")}`);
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
