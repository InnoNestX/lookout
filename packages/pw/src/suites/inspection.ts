import { expect, type Page } from "@playwright/test";
import { details, type LookoutTest, type Recorder } from "../fixtures.ts";
import { open } from "../probe.ts";
import type { Target } from "../target.ts";
import { runCheck } from "./api.ts";

const SIGNED_OUT = { cookies: [], origins: [] };

/** Runs a UI case and always leaves a screenshot behind, pass or fail. */
async function withEvidence(page: Page, record: Recorder, body: () => Promise<void>): Promise<void> {
  try {
    await body();
  } finally {
    await record.screenshot(page, "page");
  }
  record.assertClean();
}

/**
 * Production inspection: every declared page opens, shows what it should and
 * stays quiet in the background; every declared endpoint answers as expected;
 * scripted journeys cover what data cannot describe.
 */
export function inspectionSuite(test: LookoutTest, target: Target): void {
  for (const journey of target.journeys ?? []) {
    test.describe(journey.group, () => {
      if (journey.anonymous) test.use({ storageState: SIGNED_OUT });
      test(journey.title, details({ id: journey.id, group: journey.group, tags: journey.tags }), async ({ page, record, probe }) => {
        await withEvidence(page, record, async () => {
          await journey.run(page, record.step);
          record.finding(...probe.findings(undefined, journey.expected));
        });
      });
    });
  }

  for (const group of [...new Set(target.pages.map((spec) => spec.group))]) {
    test.describe(group, () => {
      for (const spec of target.pages.filter((item) => item.group === group)) {
        test(spec.title, details({ id: spec.id, group, tags: spec.tags }), async ({ page, record, probe }) => {
          await withEvidence(page, record, async () => {
            const load = await record.step("Open the page", () => open(page, spec.path, spec.ready));
            for (const [name, value] of Object.entries(load)) record.metric(name, value);
            if (spec.budgetMs !== undefined && load.readyMs > spec.budgetMs) {
              record.finding({ kind: "slow_page", severity: "minor", message: `Ready after ${load.readyMs} ms (budget ${spec.budgetMs} ms)`, route: spec.path });
            }
            if (spec.expectText?.length) {
              await record.step("Expected content is shown", async () => {
                for (const text of spec.expectText ?? []) await expect(page.getByText(text).first()).toBeVisible();
              });
            }
            await record.step("Background requests settle cleanly", async () => {
              await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => undefined);
              record.finding(...probe.findings(spec.path));
            });
          });
        });
      }
    });
  }

  if (target.health.length) {
    for (const group of [...new Set(target.health.map((check) => check.group ?? "API health"))]) {
      test.describe(group, () => {
        for (const check of target.health.filter((item) => (item.group ?? "API health") === group)) {
          test(check.title, details({ id: check.id, group, tags: check.tags }), async ({ request, record }) => {
            await record.step(`${check.request.method} ${check.request.path}`, () => runCheck(request, check, {}, record));
            record.assertClean();
          });
        }
      });
    }
  }
}
