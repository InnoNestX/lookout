import type { Page } from "@playwright/test";
import { details, type LookoutTest } from "../fixtures.ts";
import { collectText, mark, watchData } from "../i18n/collect.ts";
import { audit, type TextNode } from "../i18n/detectors.ts";
import { open } from "../probe.ts";
import { baselineOf, type LocaleSpec, type PageSpec, type Target } from "../target.ts";

/** Opens a page in one locale and returns the text it shows. */
async function read(page: Page, target: Target, locale: LocaleSpec, spec: PageSpec): Promise<{ lang: string; nodes: TextNode[] }> {
  await target.applyLocale?.(page, locale);
  await open(page, spec.path, spec.ready);
  await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => undefined);
  return collectText(page);
}

/**
 * i18n audit: every page in every locale, compared with the same page in the
 * baseline locale. One case per locale and page, so a report reads as a
 * locale × page grid and a failure names exactly where the copy is wrong.
 */
export function i18nSuite(test: LookoutTest, target: Target): void {
  const baseline = baselineOf(target);
  const pages = target.pages.filter((spec) => spec.i18n !== false);

  for (const locale of target.locales) {
    test.describe(locale.label, () => {
      for (const spec of pages) {
        test(spec.title, details({ id: `${locale.code}-${spec.id}`, group: locale.label, tags: [locale.code, ...(spec.tags ?? [])] }), async ({ page, record }) => {
          const data = watchData(page);
          let baseShot: string | undefined;
          const reference = locale.baseline
            ? { nodes: [] as TextNode[] }
            : await record.step(`Read the ${baseline.label} copy`, async () => {
                const r = await read(page, target, baseline, spec);
                baseShot = await record.screenshot(page, "baseline");
                return r;
              });
          const seen = await record.step(`Read the ${locale.label} copy`, () => read(page, target, locale, spec));

          const findings = await record.step("Check the copy", async () =>
            audit(seen.nodes, {
              locale,
              baseline,
              baselineTexts: new Set(reference.nodes.map((node) => node.text)),
              baselineCut: new Set(reference.nodes.filter((node) => node.clipped || node.truncated).map((node) => node.selector)),
              isData: data.isData,
              allow: target.ignore?.text ?? [],
              pageLang: seen.lang,
              route: spec.path,
            }),
          );
          record.metric("texts", seen.nodes.length);

          if (findings.length) {
            await mark(page, findings.flatMap((finding) => (finding.selector ? [finding.selector] : [])));
          }
          // Always keep a shot of the page as seen in this locale; mark it when there are findings.
          const localeShot = await record.screenshot(page, findings.length ? "findings" : "page");
          for (const finding of findings) finding.screenshot = localeShot;
          if (!locale.baseline && baseShot && localeShot) {
            const defects = findings.filter((f) => f.severity !== "info").length;
            record.compare({
              title: `${spec.title} — ${baseline.label} vs ${locale.label}`,
              before: { label: baseline.label, screenshot: baseShot },
              after: { label: locale.label, screenshot: localeShot },
              note: defects ? `${defects} issue${defects === 1 ? "" : "s"} highlighted on the ${locale.label} page` : `No translation issues on this page`,
            });
          }
          record.finding(...findings);
          record.assertClean();
        });
      }
    });
  }
}
