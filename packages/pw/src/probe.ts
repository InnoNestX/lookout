import type { Page } from "@playwright/test";
import type { Finding } from "@lookout/core";
import type { Target } from "./target.ts";

/**
 * Listens to a page while a test drives it and turns what went wrong in the
 * background into findings: failed requests, server errors on the target's
 * own origin, console errors and uncaught exceptions. Used by every UI case.
 */
export class PageProbe {
  private readonly found: Finding[] = [];

  constructor(page: Page, private readonly target: Target) {
    const origin = new URL(target.baseUrl).origin;
    const ignoredRequest = (url: string) => (target.ignore?.requests ?? []).some((rule) => rule.test(url));
    const short = (url: string) => (url.startsWith(origin) ? url.slice(origin.length) : url).slice(0, 160);

    page.on("response", (response) => {
      const url = response.url();
      if (response.status() < 400 || ignoredRequest(url)) return;
      const own = url.startsWith(origin);
      // A 5xx from the target itself is a defect; a broken third-party asset is worth knowing, not failing on.
      const severity = own && response.status() >= 500 ? "critical" : own ? "major" : "minor";
      this.add({ kind: "http_error", severity, message: `${response.request().method()} ${short(url)} answered ${response.status()}` });
    });
    page.on("requestfailed", (request) => {
      const url = request.url();
      const reason = request.failure()?.errorText ?? "failed";
      // Navigating away cancels in-flight requests; that is not a fault.
      if (ignoredRequest(url) || /ERR_ABORTED|NS_BINDING_ABORTED|cancelled/i.test(reason)) return;
      this.add({ kind: "request_failed", severity: url.startsWith(origin) ? "major" : "minor", message: `${request.method()} ${short(url)}: ${reason}` });
    });
    page.on("console", (message) => {
      if (message.type() !== "error") return;
      const text = message.text().slice(0, 240);
      // The browser logs every failed request as a console error too; those are already counted above.
      if (/Failed to load resource/i.test(text) || (target.ignore?.consoleErrors ?? []).some((rule) => rule.test(text))) return;
      this.add({ kind: "console_error", severity: "minor", message: text });
    });
    page.on("pageerror", (error) => {
      this.add({ kind: "page_error", severity: "major", message: error.message.slice(0, 240) });
    });
  }

  private add(finding: Finding): void {
    const same = this.found.find((item) => item.kind === finding.kind && item.message === finding.message);
    if (same) same.count = (same.count ?? 1) + 1;
    else this.found.push(finding);
  }

  /**
   * Findings so far. `route` is stamped on so they can be traced in a combined report;
   * `expected` drops the ones a scenario provokes on purpose (a 401 after a wrong password).
   */
  findings(route?: string, expected: readonly RegExp[] = []): Finding[] {
    return this.found
      .filter((finding) => !expected.some((rule) => rule.test(finding.message)))
      .map((finding) => ({ ...finding, route: finding.route ?? route }));
  }
}

export interface LoadMetrics {
  /** Navigation start to the ready selector being visible, as the test saw it. */
  readyMs: number;
  ttfbMs: number;
  domContentLoadedMs: number;
  requests: number;
  transferKb: number;
}

/** Opens a path, waits for the page's ready selector and returns how long things took. */
export async function open(page: Page, path: string, ready: string, timeout = 30_000): Promise<LoadMetrics> {
  const started = Date.now();
  await page.goto(path, { waitUntil: "domcontentloaded", timeout });
  await page.locator(ready).first().waitFor({ state: "visible", timeout });
  const readyMs = Date.now() - started;
  const timing = await page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    const resources = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
    return {
      ttfb: nav ? nav.responseStart - nav.startTime : 0,
      dcl: nav ? nav.domContentLoadedEventEnd - nav.startTime : 0,
      requests: resources.length + 1,
      bytes: resources.reduce((sum, entry) => sum + (entry.transferSize || 0), nav?.transferSize ?? 0),
    };
  });
  return {
    readyMs,
    ttfbMs: Math.round(timing.ttfb),
    domContentLoadedMs: Math.round(timing.dcl),
    requests: timing.requests,
    transferKb: Math.round(timing.bytes / 1024),
  };
}
