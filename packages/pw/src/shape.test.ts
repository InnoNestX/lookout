import assert from "node:assert/strict";
import test from "node:test";
import { fill, is, mismatches, pick } from "./shape.ts";

test("a shape is a partial match: extra keys are fine, wrong values are named", () => {
  const body = { ok: true, status: 201, response: { orderId: "LYR-AB12", lines: [{ sku: "LY-TEE-001", qty: 2 }], total: "39.80" } };
  assert.deepEqual(mismatches(body, { ok: true, response: { orderId: /^LYR-/, lines: is.array(1, { sku: is.nonEmptyString }), total: is.numeric } }), []);
  assert.deepEqual(mismatches(body, { status: 200, response: { orderId: /^PAY-/ } }), [
    "$.status: expected 200, got 201",
    '$.response.orderId: expected to match /^PAY-/, got "LYR-AB12"',
  ]);
});

test("matchers describe what they wanted", () => {
  assert.deepEqual(mismatches({ n: "x" }, { n: is.gte(1) }), ['$.n: expected >= 1, got "x"']);
  assert.deepEqual(mismatches({ s: "paid" }, { s: is.oneOf("created", "paid") }), []);
  assert.deepEqual(mismatches({ list: [1] }, { list: is.array(2) }), ["$.list: expected an array of at least 2, got [1]"]);
  assert.deepEqual(mismatches(null, { a: 1 }), ["$: expected an object, got null"]);
});

test("pick reads dotted and indexed paths", () => {
  const body = { response: { items: [{ sku: "A" }, { sku: "B" }] } };
  assert.equal(pick(body, "response.items[1].sku"), "B");
  assert.equal(pick(body, "response.missing.deep"), undefined);
});

test("fill replaces captured values everywhere and leaves unknown names visible", () => {
  const filled = fill({ path: "/orders/{{id}}", json: { ids: ["{{id}}", "{{other}}"] }, keep: /{{id}}/, m: is.string }, { id: "LYR-1" });
  assert.equal(filled.path, "/orders/LYR-1");
  assert.deepEqual(filled.json, { ids: ["LYR-1", "{{other}}"] });
  assert.ok(filled.keep instanceof RegExp);
  assert.equal(filled.m, is.string);
});
