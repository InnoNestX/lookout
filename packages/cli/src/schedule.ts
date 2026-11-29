import { SUITES, type SuiteId } from "@lookout/core";

const UNIT_MS: Record<string, number> = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 };
const DEFAULT = "inspection=30m,api=1h,i18n=12h";

/** Parses "inspection=30m,api=1h" into intervals. Unknown suites and malformed entries are errors, not silently dropped. */
export function parseSchedule(spec: string): Map<SuiteId, number> {
  const plan = new Map<SuiteId, number>();
  for (const entry of spec.split(",").map((item) => item.trim()).filter(Boolean)) {
    const match = /^(\w+)=(\d+)([smhd])$/.exec(entry);
    if (!match || !(SUITES as readonly string[]).includes(match[1] as string)) {
      throw new Error(`Bad schedule entry "${entry}". Expected <suite>=<number><s|m|h|d>, e.g. inspection=30m`);
    }
    plan.set(match[1] as SuiteId, Number(match[2]) * (UNIT_MS[match[3] as string] as number));
  }
  if (plan.size === 0) throw new Error("The schedule is empty.");
  return plan;
}

/** Which suites are due at `now`, given when each last started. */
export function due(plan: ReadonlyMap<SuiteId, number>, lastStart: ReadonlyMap<SuiteId, number>, now: number): SuiteId[] {
  return [...plan].filter(([suite, every]) => now - (lastStart.get(suite) ?? 0) >= every).map(([suite]) => suite);
}

/**
 * A small in-process scheduler for places without cron (docker compose, a
 * laptop). Suites never overlap: a due suite waits for the running one.
 * On Kubernetes use the CronJobs in deploy/k8s instead.
 */
export async function schedule(run: (suite: SuiteId) => Promise<boolean>): Promise<never> {
  const plan = parseSchedule(process.env.LOOKOUT_SCHEDULE ?? DEFAULT);
  const lastStart = new Map<SuiteId, number>();
  console.log(`[lookout] schedule: ${[...plan].map(([suite, every]) => `${suite} every ${every / 60_000} min`).join(", ")}`);
  for (;;) {
    for (const suite of due(plan, lastStart, Date.now())) {
      lastStart.set(suite, Date.now());
      await run(suite).catch((error) => console.error(`[lookout] ${suite} crashed:`, error));
    }
    await new Promise((resolve) => setTimeout(resolve, 15_000));
  }
}
