import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "./config.ts";
import { summarize, type CaseResult, type RunResult } from "./model.ts";
import { collect, newContext, notify, publish, report, retain, runStages } from "./pipeline.ts";
import { staticSite, type Publisher } from "./publish/publishers.ts";
import type { Channel } from "./notify/channels.ts";
import { RUN_FILES, runDir } from "./run.ts";

const one = (status: CaseResult["status"]): CaseResult => ({ id: "home", title: "Home", group: "Pages", status, durationMs: 900, retries: 0, error: status === "failed" ? "boom" : undefined, steps: [], findings: [], metrics: {}, screenshots: [], tags: [] });
const result = (slug: string, status: CaseResult["status"]): RunResult => {
  const cases = [one(status)];
  return { schemaVersion: 1, suite: "inspection", target: { name: "lyra", baseUrl: "https://lyra.test" }, slug, timezone: "UTC", startedAt: "2026-11-29T09:00:00.000Z", finishedAt: "2026-11-29T09:00:09.000Z", durationMs: 9000, ...summarize(cases), cases, environment: { node: "v22", playwright: "1.65", os: "linux", ci: true } };
};

async function workspace(slugs: [string, CaseResult["status"]][]) {
  const runsDir = await fs.mkdtemp(path.join(os.tmpdir(), "lookout-"));
  for (const [slug, status] of slugs) {
    const dir = runDir(runsDir, "inspection", slug);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, RUN_FILES.result), JSON.stringify(result(slug, status)));
  }
  return { runsDir, config: loadConfig({ LOOKOUT_RUNS_DIR: runsDir, LOOKOUT_KEEP_RUNS: "2" }) };
}
const sent: string[] = [];
const channel: Channel = { name: "memory", render: (alert) => ({ url: "memory://alerts", body: alert.title }) };
const quiet = () => undefined;

test("a broken publisher is recorded and the alert still goes out", async () => {
  const { runsDir, config } = await workspace([["2026-11-29_09-00-00", "failed"]]);
  const ctx = newContext(config, "inspection", "2026-11-29_09-00-00", runDir(runsDir, "inspection", "2026-11-29_09-00-00"));
  const down: Publisher = { name: "portal", publish: async () => { throw new Error("connect ECONNREFUSED"); } };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => { sent.push(String(init?.body)); return new Response("ok"); }) as typeof fetch;
  try {
    const stages = await runStages(ctx, [collect, report, publish([down]), notify({ channels: [channel] }), retain], quiet);
    assert.deepEqual(stages.map((stage) => [stage.stage, stage.ok]), [["collect", true], ["report", true], ["publish", false], ["notify", true], ["retain", true]]);
    assert.match(sent.at(-1) ?? "", /\[P0\] Inspection failed: 1 of 1/);
    assert.ok((await fs.readFile(path.join(ctx.dir, RUN_FILES.report), "utf8")).includes("Inspection report"));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a runner that died before writing a result still produces a failed run", async () => {
  const { runsDir, config } = await workspace([]);
  const ctx = newContext(config, "api", "2026-11-29_10-00-00", runDir(runsDir, "api", "2026-11-29_10-00-00"));
  ctx.exitCode = 137;
  await runStages(ctx, [collect, report], quiet);
  assert.equal(ctx.result?.status, "failed");
  assert.match(ctx.result?.cases[0]?.error ?? "", /exited with code 137/);
  assert.deepEqual(ctx.result?.cases[0]?.tags, ["critical"]);
});

test("the static site keeps the newest runs and its index matches the folders", async () => {
  const { runsDir, config } = await workspace([["2026-11-29_07-00-00", "passed"], ["2026-11-29_08-00-00", "failed"], ["2026-11-29_09-00-00", "passed"]]);
  const site = path.join(runsDir, "site");
  const publisher = staticSite(site, { keepRuns: 2, baseUrl: "https://reports.test" });
  let last;
  for (const slug of ["2026-11-29_07-00-00", "2026-11-29_08-00-00", "2026-11-29_09-00-00"]) {
    const ctx = newContext(config, "inspection", slug, runDir(runsDir, "inspection", slug));
    await runStages(ctx, [collect, report, publish([publisher])], quiet);
    last = ctx.outcomes[0];
  }
  assert.equal(last?.url, "https://reports.test/inspection/runs/2026-11-29_09-00-00/report.html");
  assert.deepEqual((await fs.readdir(path.join(site, "inspection", "runs"))).sort(), ["2026-11-29_08-00-00", "2026-11-29_09-00-00"]);
  const index = JSON.parse(await fs.readFile(path.join(site, "inspection", "runs-index.json"), "utf8")) as { runs: { slug: string; status: string; files: { name: string }[] }[] };
  assert.deepEqual(index.runs.map((run) => [run.slug, run.status]), [["2026-11-29_09-00-00", "passed"], ["2026-11-29_08-00-00", "failed"]]);
  assert.deepEqual(index.runs[0]?.files.map((file) => file.name), ["playwright-report/index.html", "report.html", "result.json", "run.log"]);
});

test("old runs are pruned, and a recovery after a failure is announced", async () => {
  const { runsDir, config } = await workspace([["2026-11-29_07-00-00", "passed"], ["2026-11-29_08-00-00", "failed"], ["2026-11-29_09-00-00", "passed"]]);
  const ctx = newContext(config, "inspection", "2026-11-29_09-00-00", runDir(runsDir, "inspection", "2026-11-29_09-00-00"));
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => { sent.push(String(init?.body)); return new Response("ok"); }) as typeof fetch;
  try {
    await runStages(ctx, [collect, notify({ channels: [channel] }), retain], quiet);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(ctx.alert?.kind, "recovery");
  assert.match(sent.at(-1) ?? "", /Inspection recovered/);
  assert.deepEqual((await fs.readdir(path.join(runsDir, "inspection"))).sort(), ["2026-11-29_08-00-00", "2026-11-29_09-00-00"]);
});
