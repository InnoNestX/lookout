import assert from "node:assert/strict";
import test from "node:test";
import { audit, fromData, type AuditContext, type TextNode } from "./detectors.ts";

const en = { code: "en", label: "English", script: "latin", baseline: true } as const;
const zh = { code: "zh", label: "中文", script: "cjk" } as const;
const node = (text: string, extra: Partial<TextNode> = {}): TextNode => ({ text, source: "text", selector: `p[data-t="${text}"]`, truncated: false, clipped: false, ...extra });
const ctx = (extra: Partial<AuditContext> = {}): AuditContext => ({
  locale: zh,
  baseline: en,
  baselineTexts: new Set(),
  baselineCut: new Set(),
  isData: () => false,
  allow: [],
  pageLang: "zh",
  route: "/",
  ...extra,
});
const kinds = (nodes: TextNode[], context: AuditContext) => audit(nodes, context).map((finding) => `${finding.kind}:${finding.severity}`);

test("copy that is the same as the baseline is untranslated; longer copy is worse", () => {
  const baselineTexts = new Set(["Updated with every release", "Run log"]);
  const found = audit([node("Updated with every release"), node("Run log"), node("总览")], ctx({ baselineTexts }));
  assert.deepEqual(found.map((item) => [item.kind, item.severity, item.text]), [
    ["untranslated", "major", "Updated with every release"],
    ["untranslated", "minor", "Run log"],
  ]);
});

test("numbers, ids, versions, addresses and allowed names are never untranslated", () => {
  const same = ["12,345", "v4.26", "2026-11-29 09:30", "LYR-MX1MZM3BX8", "qa@lyra.test", "https://lyra.test/a", "360ms", "Lyra QA"];
  assert.deepEqual(kinds(same.map((text) => node(text)), ctx({ baselineTexts: new Set(same), allow: [/^Lyra QA$/] })), []);
});

test("text the server sent as data is listed for information, not as a defect", () => {
  const data = new Set(["Jakarta", "Nusantara Cellular", "[Checkout] Split payment across wallet and card"]);
  const context = ctx({ baselineTexts: new Set(["Jakarta · Nusantara Cellular", "[Checkout] Split payment across wallet and card"]), isData: (text) => data.has(text) });
  const found = audit([node("Jakarta · Nusantara Cellular"), node("[Checkout] Split payment across wallet and card")], context);
  assert.deepEqual(found.map((item) => [item.kind, item.severity, item.count]), [["content_not_localized", "info", 2]]);
  assert.equal(fromData("2026 · 11 · November", { isData: (text) => text === "November", allow: [] }), true);
  assert.equal(fromData("Redmi Note 13 · budget 2.5s", { isData: (text) => text === "Redmi Note 13", allow: [] }), false);
});

test("a page that reads exactly like the baseline is one critical finding, not hundreds", () => {
  const texts = ["Overview", "Production inspection", "Release notes", "Traffic analytics", "Sign out", "Search"];
  const found = audit(texts.map((text) => node(text)), ctx({ baselineTexts: new Set(texts) }));
  assert.deepEqual(found.map((item) => item.kind), ["switch_failed"]);
  assert.equal(found[0]?.severity, "critical");
});

test("foreign scripts are caught on a page of another script", () => {
  assert.deepEqual(kinds([node("最新在前"), node("Newest first")], ctx({ locale: en, pageLang: "en" })), ["foreign_script:major"]);
});

test("message keys, placeholders and raw values are caught; versions and hosts are not", () => {
  const found = audit([node("home.hero.title"), node("Hello {{name}}"), node("Total: undefined"), node("v4.26"), node("demo.lyra.test"), node("report.html")], ctx());
  assert.deepEqual(found.map((item) => item.text), ["home.hero.title", "Hello {{name}}", "Total: undefined"]);
});

test("overflow is reported only where the baseline fits", () => {
  const cut = node("通过链接分享的临时测试报告", { truncated: true });
  const clipped = node("生产环境各市场站点", { clipped: true, selector: "h2" });
  assert.deepEqual(kinds([cut, clipped], ctx()), ["truncated:minor", "clipped:major"]);
  assert.deepEqual(kinds([cut, clipped], ctx({ baselineCut: new Set([cut.selector, "h2"]) })), []);
});

test("the document language must match the locale", () => {
  assert.deepEqual(kinds([], ctx({ pageLang: "en" })), ["lang_attribute:minor"]);
  assert.deepEqual(kinds([], ctx({ pageLang: "zh-CN" })), []);
});

test("repeats of one text collapse into a single finding with a count", () => {
  const found = audit([node("Run log"), node("Run log"), node("Run log")], ctx({ baselineTexts: new Set(["Run log"]) }));
  assert.equal(found.length, 1);
  assert.equal(found[0]?.count, 3);
});
