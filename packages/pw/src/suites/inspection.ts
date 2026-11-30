import { expect, type Page } from "@playwright/test";
import { details, type LookoutTest, type Recorder } from "../fixtures.ts";
import { open } from "../probe.ts";
import type { Target } from "../target.ts";
import { runCheck } from "./api.ts";

const SIGNED_OUT = { cookies: [], origins: [] };
const DESKTOP = { width: 1366, height: 800 };
const MOBILE = { width: 390, height: 844 };

/**
 * Runs a UI case, then asserts it is clean. A screenshot is always kept when
 * the body throws; on success the caller decides what to capture (`always`
 * keeps one anyway, for journeys that take no comparison of their own).
 */
async function withEvidence(page: Page, record: Recorder, body: () => Promise<void>, always = true): Promise<void> {
  try {
    await body();
    if (always) await record.screenshot(page, "page");
  } catch (error) {
    await record.screenshot(page, "failure");
    throw error;
  }
  record.assertClean();
}

/** Captures the page at desktop and phone widths and records them as a side-by-side pair. */
async function responsivePair(page: Page, record: Recorder, title: string): Promise<void> {
  const desktop = await record.screenshot(page, "desktop");
  await page.setViewportSize(MOBILE);
  await page.waitForTimeout(500);
  const mobile = await record.screenshot(page, "mobile");
  await page.setViewportSize(DESKTOP);
  if (desktop && mobile) {
    record.compare({ title: `${title} — responsive`, before: { label: "Desktop · 1366", screenshot: desktop }, after: { label: "Mobile · 390", screenshot: mobile } });
  }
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
          await withEvidence(
            page,
            record,
            async () => {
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
              await record.step("Capture desktop and mobile", () => responsivePair(page, record, spec.title));
            },
            false,
          );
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
