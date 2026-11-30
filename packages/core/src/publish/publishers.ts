import fs from "node:fs/promises";
import path from "node:path";
import type { LookoutConfig } from "../config.ts";
import type { RunResult } from "../model.ts";
import { RUN_FILES, readResult } from "../run.ts";
import { signRequest } from "../sign.ts";

/**
 * A publisher takes a finished run folder somewhere people can open it.
 * Adding a destination means adding one function here; no suite changes.
 */
export interface Publisher {
  name: string;
  publish(run: { dir: string; result: RunResult }): Promise<PublishOutcome>;
}

export interface PublishOutcome {
  publisher: string;
  ok: boolean;
  url?: string;
  detail?: string;
}

/** What the portal lists for one run. Mirrors the run index the report site reads. */
export interface RunIndexEntry {
  slug: string;
  suite: string;
  target: string;
  status: RunResult["status"];
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  timezone: string;
  totals: RunResult["totals"];
  passRate: number;
  findingsByKind: RunResult["findingsByKind"];
  files: { name: string; bytes: number }[];
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
};
const TEXT = /^(text\/|application\/json)/;

export const contentType = (name: string) => MIME[path.extname(name).toLowerCase()] ?? "application/octet-stream";

/**
 * The files of a run that travel to a destination, each with its path relative
 * to the run folder. Screenshots are embedded in the report, so only the
 * top-level files plus the nested Playwright report go.
 */
async function runFiles(dir: string): Promise<{ name: string; bytes: number }[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = await Promise.all(
    entries.filter((entry) => entry.isFile()).map(async (entry) => ({ name: entry.name, bytes: (await fs.stat(path.join(dir, entry.name))).size })),
  );
  const pw = await fs.stat(path.join(dir, RUN_FILES.playwrightReport)).catch(() => null);
  if (pw) files.push({ name: RUN_FILES.playwrightReport, bytes: pw.size });
  return files.sort((a, b) => a.name.localeCompare(b.name));
}

export async function indexEntry(dir: string, result: RunResult): Promise<RunIndexEntry> {
  return {
    slug: result.slug,
    suite: result.suite,
    target: result.target.name,
    status: result.status,
    startedAt: result.startedAt,
    finishedAt: result.finishedAt,
    durationMs: result.durationMs,
    timezone: result.timezone,
    totals: result.totals,
    passRate: result.passRate,
    findingsByKind: result.findingsByKind,
    files: await runFiles(dir),
  };
}

/**
 * Sends the run to a report portal over the signed publish API
 * (docs/publish-api.md). The portal owns storage, retention and the index.
 */
export function portal(config: NonNullable<LookoutConfig["publish"]["portal"]>, send: typeof fetch = fetch): Publisher {
  return {
    name: "portal",
    async publish({ dir, result }) {
      const entry = await indexEntry(dir, result);
      const files = await Promise.all(
        entry.files.map(async (file) => {
          const type = contentType(file.name);
          const raw = await fs.readFile(path.join(dir, file.name));
          return TEXT.test(type)
            ? { name: file.name, contentType: type, encoding: "utf8", data: raw.toString("utf8") }
            : { name: file.name, contentType: type, encoding: "base64", data: raw.toString("base64") };
        }),
      );
      const endpoint = new URL(`${config.url}/api/runs/publish`);
      const body = JSON.stringify({ run: entry, files });
      const response = await send(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...signRequest({ secret: config.secret, keyId: config.keyId, method: "POST", pathname: endpoint.pathname, body }),
        },
        body,
        signal: AbortSignal.timeout(60_000),
      });
      const text = await response.text();
      let url: string | undefined;
      try {
        url = (JSON.parse(text) as { url?: string }).url;
      } catch {
        /* a non-JSON answer is reported as the detail below */
      }
      return { publisher: "portal", ok: response.ok, url, detail: response.ok ? undefined : `${response.status} ${text.slice(0, 200)}` };
    },
  };
}

/**
 * Copies the run into a plain folder laid out as a static site:
 *   {dir}/{suite}/runs/{slug}/…  and  {dir}/{suite}/runs-index.json
 * Serve it with any web server, or push it to Cloudflare Pages / an object store.
 */
export function staticSite(dir: string, options: { keepRuns: number; baseUrl?: string }): Publisher {
  return {
    name: "static",
    async publish({ dir: source, result }) {
      const suiteRoot = path.join(dir, result.suite);
      const destination = path.join(suiteRoot, "runs", result.slug);
      await fs.rm(destination, { recursive: true, force: true });
      await fs.mkdir(destination, { recursive: true });
      for (const file of await runFiles(source)) {
        const to = path.join(destination, file.name);
        await fs.mkdir(path.dirname(to), { recursive: true });
        await fs.copyFile(path.join(source, file.name), to);
      }

      // The index is rebuilt from what is on disk, so it cannot drift from the folders.
      const slugs = (await fs.readdir(path.join(suiteRoot, "runs"))).sort().reverse();
      for (const stale of slugs.slice(options.keepRuns)) await fs.rm(path.join(suiteRoot, "runs", stale), { recursive: true, force: true });
      const runs: RunIndexEntry[] = [];
      for (const slug of slugs.slice(0, options.keepRuns)) {
        const stored = await readResult(path.join(suiteRoot, "runs", slug));
        if (stored) runs.push(await indexEntry(path.join(suiteRoot, "runs", slug), stored));
      }
      await fs.writeFile(path.join(suiteRoot, "runs-index.json"), JSON.stringify({ updatedAt: new Date().toISOString(), runs }, null, 2));
      const url = options.baseUrl ? `${options.baseUrl}/${result.suite}/runs/${result.slug}/${RUN_FILES.report}` : undefined;
      return { publisher: "static", ok: true, url };
    },
  };
}

export function publishersFrom(config: LookoutConfig): Publisher[] {
  return [
    config.publish.portal && portal(config.publish.portal),
    config.publish.staticDir && staticSite(config.publish.staticDir, { keepRuns: config.keepRuns, baseUrl: config.reportBaseUrl }),
  ].filter((publisher): publisher is Publisher => Boolean(publisher));
}

/** Where a run's report can be opened, preferring what a publisher returned. */
export function reportUrl(config: LookoutConfig, result: RunResult, outcomes: PublishOutcome[]): string | undefined {
  const published = outcomes.find((outcome) => outcome.ok && outcome.url)?.url;
  if (published) return published;
  return config.reportBaseUrl ? `${config.reportBaseUrl}/${result.suite}/runs/${result.slug}/${RUN_FILES.report}` : undefined;
}
