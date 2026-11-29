import path from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { SUITES, loadConfig, runDir, runSlug, type SuiteId } from "@lookout/core";
import { currentTarget } from "./targets/index.ts";

/**
 * One project per suite. The CLI picks the project and tells this file where
 * the run folder is; run `npx playwright test --project=inspection` directly
 * and it still works, writing to a fresh folder.
 */
const config = loadConfig();
const target = currentTarget(config.target);
const suite = (SUITES as readonly string[]).includes(process.env.LOOKOUT_SUITE ?? "") ? (process.env.LOOKOUT_SUITE as SuiteId) : "inspection";
const slug = process.env.LOOKOUT_RUN_SLUG ?? runSlug(new Date(), config.timezone);
const dir = process.env.LOOKOUT_RUN_DIR ?? runDir(config.runsDir, suite, slug);
process.env.LOOKOUT_RUN_DIR = dir;

export default defineConfig({
  testDir: "suites",
  outputDir: path.join(dir, "playwright"),
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: Number(process.env.LOOKOUT_RETRIES ?? 1),
  workers: Number(process.env.LOOKOUT_WORKERS ?? 4),
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [
    ["list"],
    ["@lookout/pw/reporter", { suite, target: { name: target.name, baseUrl: target.baseUrl }, runDir: dir, slug, timezone: config.timezone }],
  ],
  use: {
    baseURL: target.baseUrl,
    ...devices["Desktop Chrome"],
    viewport: { width: 1366, height: 800 },
    locale: "en-US",
    timezoneId: config.timezone,
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: "retain-on-failure",
  },
  projects: SUITES.map((name) => ({ name, testMatch: `${name}.spec.ts` })),
});
