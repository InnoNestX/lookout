import fs from "node:fs/promises";
import path from "node:path";
import {
  RUN_FILES,
  collect,
  historicalRuns,
  listRunDirs,
  newContext,
  perturbResult,
  publish,
  readResult,
  report,
  runDir,
  runStages,
  type LookoutConfig,
  type SuiteId,
} from "@lookout/core";
import { runSuite, summary } from "./runner.ts";

/**
 * Populates a portal with demo data. The suite runs for real once — real pages,
 * real screenshots, the honest current state — and that run seeds a short
 * history of earlier runs (same screenshots, varied timings, the odd failure)
 * so the run list and trend look lived-in from the first visit. Later real runs
 * from the scheduler keep it fresh.
 */
export async function simulate(config: LookoutConfig, suite: SuiteId, options: { runs: number; days: number; publish: boolean }): Promise<boolean> {
  console.log(`[lookout] simulate ${suite}: one real run + ${options.runs} historical over ${options.days} days${options.publish ? ", publishing each" : ""}`);

  // 1) The real run (newest). Publish it directly if asked.
  const ok = await runSuite(config, suite, { publish: options.publish, notify: false });
  const baseDir = (await listRunDirs(config.runsDir, suite))[0] ?? "";
  const base = await readResult(baseDir);
  if (!base) {
    console.error(`[lookout] simulate: the base ${suite} run produced no result; nothing to derive from.`);
    return false;
  }

  // 2) Earlier runs derived from it.
  const screenshots = path.join(baseDir, RUN_FILES.screenshots);
  const hasShots = await fs.stat(screenshots).then(() => true).catch(() => false);
  let allOk = ok;
  for (const { slug, startedAt } of historicalRuns(Date.now(), options.runs, options.days, config.timezone)) {
    const dir = runDir(config.runsDir, suite, slug);
    await fs.mkdir(dir, { recursive: true });
    if (hasShots) await fs.cp(screenshots, path.join(dir, RUN_FILES.screenshots), { recursive: true });
    await fs.writeFile(path.join(dir, RUN_FILES.result), JSON.stringify(perturbResult(base, { slug, startedAt }), null, 2));
    const ctx = newContext(config, suite, slug, dir);
    const stages = await runStages(ctx, options.publish ? [collect, report, publish()] : [collect, report]);
    summary(ctx, stages);
    allOk = allOk && stages.every((stage) => stage.ok);
  }
  return allOk;
}
