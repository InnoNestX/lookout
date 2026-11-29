import assert from "node:assert/strict";
import test from "node:test";
import { summarize, type CaseResult } from "./model.ts";
import { buildAlert, decide, levelOf } from "./notify/alert.ts";
import { lark, slack, telegram } from "./notify/channels.ts";
import { runSlug } from "./run.ts";
import { signRequest, verifyRequest } from "./sign.ts";
import { renderReport } from "./report/html.ts";

const item = (id: string, status: CaseResult["status"] = "passed", extra: Partial<CaseResult> = {}): CaseResult => ({
  id, title: `Case ${id}`, group: "Pages", status, durationMs: 1200, retries: 0, steps: [], findings: [], metrics: {}, screenshots: [], tags: [], ...extra,
});
const run = (cases: CaseResult[]) => ({
  schemaVersion: 1 as const, suite: "inspection" as const, target: { name: "lyra", baseUrl: "https://lyra.test" }, slug: "2026-11-29_09-30-00", timezone: "UTC",
  startedAt: "2026-11-29T09:30:00.000Z", finishedAt: "2026-11-29T09:31:36.000Z", durationMs: 96_000, ...summarize(cases), cases,
  environment: { node: "v22", playwright: "1.65", os: "linux x64", ci: true },
});
const many = (failed: number, total = 10, tags: string[] = []) => Array.from({ length: total }, (_, i) => item(String(i), i < failed ? "failed" : "passed", i < failed ? { error: "GET /api/me answered 503\nstack", tags } : {}));

test("aggregates come from the case list", () => {
  const result = run([item("a"), item("b", "failed"), item("c", "skipped"), item("d", "flaky", { findings: [{ kind: "slow_page", severity: "minor", message: "slow", count: 2 }] })]);
  assert.deepEqual(result.totals, { total: 4, passed: 1, failed: 1, skipped: 1, flaky: 1 });
  assert.equal(result.passRate, 66.7);
  assert.equal(result.status, "failed");
  assert.deepEqual(result.findingsByKind, { slow_page: 2 });
});

test("alert level follows how much failed and what it was", () => {
  assert.equal(levelOf(run(many(0))), "OK");
  assert.equal(levelOf(run(many(1))), "P2");
  assert.equal(levelOf(run(many(2))), "P1");
  assert.equal(levelOf(run(many(5))), "P0");
  assert.equal(levelOf(run(many(1, 10, ["critical"]))), "P0");
  assert.equal(levelOf(run([item("a", "passed", { findings: [{ kind: "untranslated", severity: "major", message: "x" }] })])), "P3");
});

test("the same failure is announced once, a recovery always, a green run only on request", () => {
  const policy = { minLevel: "P3" as const, always: false, repeatAfterMinutes: 180 };
  const failing = buildAlert(run(many(2)));
  assert.equal(decide(failing, {}, policy).send, true);
  assert.equal(decide(failing, { lastKey: failing.dedupeKey, lastSentAt: Date.now() - 60_000 }, policy).send, false);
  assert.equal(decide(failing, { lastKey: failing.dedupeKey, lastSentAt: Date.now() - 4 * 3_600_000 }, policy).send, true);
  assert.equal(decide(buildAlert(run(many(3))), { lastKey: failing.dedupeKey, lastSentAt: Date.now() }, policy).send, true);
  assert.equal(decide(buildAlert(run(many(0)), { previous: run(many(2)) }), {}, policy).reason, "recovered");
  assert.equal(decide(buildAlert(run(many(0))), {}, policy).send, false);
  assert.equal(decide(buildAlert(run(many(0))), {}, { ...policy, always: true }).send, true);
  assert.equal(decide(buildAlert(run(many(1))), {}, { ...policy, minLevel: "P1" }).send, false);
});

test("every channel draws the same facts in its own format", () => {
  const alert = buildAlert(run(many(7)), { reportUrl: "https://lyra.test/r", mentions: ["oncall"] });
  assert.equal(alert.failures.length, 5);
  assert.equal(alert.moreFailures, 2);

  const tg = telegram({ botToken: "T", chatId: "42", apiBase: "https://api.telegram.org" }).render(alert);
  assert.equal(tg.url, "https://api.telegram.org/botT/sendMessage");
  const text = (tg.body as { text: string; parse_mode: string }).text;
  assert.match(text, /\[P0\] Inspection failed: 7 of 10/);
  assert.match(text, /…and 2 more/);
  assert.match(text, /@oncall/);
  assert.ok(text.length <= 4096);

  const sl = slack({ webhookUrl: "https://hooks.slack.test/x" }).render(alert).body as { blocks: { type: string }[] };
  assert.deepEqual(sl.blocks.map((block) => block.type), ["header", "section", "section", "actions"]);

  const lk = lark({ webhookUrl: "https://open.lark.test/x", secret: "s" }, () => 1_700_000_000_000).render(alert).body as { msg_type: string; timestamp: string; sign: string; card: { header: { template: string } } };
  assert.equal(lk.msg_type, "interactive");
  assert.equal(lk.card.header.template, "red");
  assert.equal(lk.timestamp, "1700000000");
  assert.equal(lk.sign.length, 44);
});

test("signed requests verify, and tampering, staleness and missing headers do not", () => {
  const body = JSON.stringify({ run: { slug: "x" } });
  const headers = signRequest({ secret: "k", keyId: "ci", method: "POST", pathname: "/api/runs/publish", body });
  const base = { secret: "k", method: "POST", pathname: "/api/runs/publish", body, headers: { ...headers } };
  assert.equal(verifyRequest(base).ok, true);
  assert.deepEqual(verifyRequest({ ...base, body: body.replace("x", "y") }), { ok: false, reason: "mismatch" });
  assert.deepEqual(verifyRequest({ ...base, pathname: "/api/other" }), { ok: false, reason: "mismatch" });
  assert.deepEqual(verifyRequest({ ...base, secret: "other" }), { ok: false, reason: "mismatch" });
  assert.deepEqual(verifyRequest({ ...base, now: Date.now() + 6 * 60_000 }), { ok: false, reason: "expired" });
  assert.deepEqual(verifyRequest({ ...base, headers: {} }), { ok: false, reason: "missing" });
});

test("run folders are named in the configured timezone", () => {
  const at = new Date("2026-11-29T23:30:05Z");
  assert.equal(runSlug(at, "UTC"), "2026-11-29_23-30-05");
  assert.equal(runSlug(at, "Asia/Singapore"), "2026-11-30_07-30-05");
});

test("the report is one self-contained page that escapes what it shows", () => {
  const html = renderReport(run([item("a", "failed", { title: "<script>alert(1)</script>", error: "boom <b>", findings: [{ kind: "http_error", severity: "major", message: "GET /x answered 500" }] })]));
  assert.ok(html.startsWith("<!doctype html>"));
  assert.ok(!html.includes("<script>alert(1)</script>"));
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.ok(!/(src|href)="https?:/.test(html));
});
