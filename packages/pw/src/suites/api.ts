import type { APIRequestContext } from "@playwright/test";
import { details, type LookoutTest, type Recorder } from "../fixtures.ts";
import { fill, mismatches, pick } from "../shape.ts";
import type { ApiCheck, Target } from "../target.ts";

/**
 * Sends one declared request and holds the response against its expectation.
 * Shared by the API suite (as a flow step) and the inspection suite (as a
 * health check), so an endpoint is described once and checked the same way
 * everywhere.
 */
export async function runCheck(request: APIRequestContext, check: ApiCheck, bag: Record<string, unknown>, record: Recorder): Promise<void> {
  const spec = fill(check.request, bag);
  const started = Date.now();
  const response = await request.fetch(spec.path, {
    method: spec.method,
    params: spec.query,
    data: spec.json,
    headers: spec.headers,
    failOnStatusCode: false,
    timeout: 20_000,
  });
  const elapsed = Date.now() - started;
  record.metric(`${check.id} ms`, elapsed);

  const problems: string[] = [];
  if (check.expect.status !== undefined && response.status() !== check.expect.status) {
    problems.push(`status: expected ${check.expect.status}, got ${response.status()}`);
  }
  let body: unknown;
  if (check.expect.json !== undefined || check.capture) {
    try {
      body = await response.json();
    } catch {
      problems.push("body: expected JSON");
    }
  }
  if (check.expect.json !== undefined && body !== undefined) problems.push(...mismatches(body, fill(check.expect.json, bag)));
  for (const [name, path] of Object.entries(check.capture ?? {})) {
    const value = pick(body, path);
    if (value === undefined) problems.push(`capture ${name}: ${path} is missing`);
    else bag[name] = value;
  }
  if (check.expect.maxMs !== undefined && elapsed > check.expect.maxMs) {
    record.finding({ kind: "slow_response", severity: "minor", message: `${check.title} took ${elapsed} ms (budget ${check.expect.maxMs} ms)`, route: spec.path });
  }
  if (problems.length) throw new Error(`${spec.method} ${spec.path}\n${problems.join("\n")}`);
}

/** One test per flow; its steps run in order and share captured values. */
export function apiSuite(test: LookoutTest, target: Target): void {
  const groups = [...new Set(target.flows.map((flow) => flow.group))];
  for (const group of groups) {
    test.describe(group, () => {
      for (const flow of target.flows.filter((item) => item.group === group)) {
        test(flow.title, details({ id: flow.id, group, tags: flow.tags }), async ({ request, record }) => {
          const bag: Record<string, unknown> = {};
          for (const step of flow.steps) await record.step(step.title, () => runCheck(request, step, bag, record));
          record.assertClean();
        });
      }
    });
  }
}
