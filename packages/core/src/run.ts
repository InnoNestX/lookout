import fs from "node:fs/promises";
import path from "node:path";
import type { RunResult, SuiteId } from "./model.ts";

/** File names inside a run folder. Publishers and the portal rely on them. */
export const RUN_FILES = {
  result: "result.json",
  report: "report.html",
  log: "run.log",
  /** Playwright-style report, nested so the portal can serve it as its own tab. */
  playwrightReport: "playwright-report/index.html",
  screenshots: "screenshots",
} as const;

/** `YYYY-MM-DD_HH-mm-ss` in the given timezone: sortable, readable, safe in URLs. */
export function runSlug(at: Date, timezone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(at)
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}_${parts.hour}-${parts.minute}-${parts.second}`;
}

export function suiteDir(runsDir: string, suite: SuiteId): string {
  return path.join(runsDir, suite);
}

export function runDir(runsDir: string, suite: SuiteId, slug: string): string {
  return path.join(suiteDir(runsDir, suite), slug);
}

export async function readResult(dir: string): Promise<RunResult | null> {
  try {
    return JSON.parse(await fs.readFile(path.join(dir, RUN_FILES.result), "utf8")) as RunResult;
  } catch {
    return null;
  }
}

/** Run folders of a suite, newest first. */
export async function listRunDirs(runsDir: string, suite: SuiteId): Promise<string[]> {
  try {
    const entries = await fs.readdir(suiteDir(runsDir, suite), { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/.test(entry.name))
      .map((entry) => entry.name)
      .sort()
      .reverse()
      .map((slug) => runDir(runsDir, suite, slug));
  } catch {
    return [];
  }
}

/** The finished run before `slug`, used to tell a new failure from a repeat and a recovery. */
export async function previousResult(runsDir: string, suite: SuiteId, slug: string): Promise<RunResult | null> {
  for (const dir of await listRunDirs(runsDir, suite)) {
    if (path.basename(dir) >= slug) continue;
    const result = await readResult(dir);
    if (result) return result;
  }
  return null;
}

/** Deletes everything but the newest `keep` runs and reports what went. */
export async function pruneRuns(runsDir: string, suite: SuiteId, keep: number): Promise<string[]> {
  const stale = (await listRunDirs(runsDir, suite)).slice(Math.max(1, keep));
  await Promise.all(stale.map((dir) => fs.rm(dir, { recursive: true, force: true })));
  return stale.map((dir) => path.basename(dir));
}

/** Small JSON state kept next to the runs, e.g. what the last alert was about. */
export async function readState<T>(runsDir: string, name: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(path.join(runsDir, ".state", `${name}.json`), "utf8")) as T;
  } catch {
    return fallback;
  }
}

export async function writeState(runsDir: string, name: string, value: unknown): Promise<void> {
  const dir = path.join(runsDir, ".state");
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, `${name}.json`), JSON.stringify(value, null, 2));
}
