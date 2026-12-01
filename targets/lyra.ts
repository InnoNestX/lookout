import { expect } from "@playwright/test";
import { defineTarget, is, type ApiCheck, type JourneySpec, type PageSpec, type Shape } from "@lookout/pw";

/**
 * Lyra QA portal: the public demo of a QA report portal for a cross-border
 * shop and wallet. It is a good default target because anyone can reach it:
 * it has a sign-in, a dozen real pages, two languages and two JSON APIs with
 * documented error cases. Its sign-in page lets a visitor in with one click
 * ("Use demo account") and the server hands out a read-only session, so no
 * password is kept in this file.
 */
const baseUrl = process.env.LYRA_BASE_URL ?? "https://demo-website-1ku.pages.dev";
const username = process.env.LYRA_USERNAME ?? "lyra";
/** Only a private deployment has a password to type; the public demo signs in without one. */
const password = process.env.LYRA_PASSWORD || undefined;

const APP = "#root header, #root nav";
const USERNAME_FIELD = 'input[autocomplete="username"], input[name="username"]';
const page = (id: string, title: string, path: string, group: string, extra: Partial<PageSpec> = {}): PageSpec => ({
  id,
  title,
  path,
  group,
  ready: APP,
  budgetMs: 4_000,
  ...extra,
});

/** Both APIs take the same envelope: POST {op, env, params} and answer {ok, status, response}. */
const call = (api: "lyraapi" | "lyrapayapi") =>
  (id: string, title: string, op: string, params: Record<string, string>, status: number, response?: Shape, capture?: ApiCheck["capture"]): ApiCheck => ({
    id,
    title,
    request: { method: "POST", path: `/api/${api}/call`, json: { op, env: "test", params } },
    expect: { status: 200, json: { ok: status < 400, status, requestId: /^req_/, ...(response === undefined ? {} : { response }) }, maxMs: 3_000 },
    capture,
  });
const shop = call("lyraapi");
/** An order placed weeks ago: long since delivered, so it exercises the "too late to cancel" rule. */
const DELIVERED_ORDER = "LYR-MW5HA39CA1";
const pay = call("lyrapayapi");

/** Typing real credentials is only possible where a password was supplied, i.e. against a private deployment. */
const signInThroughForm = (secret: string): JourneySpec => ({
  id: "sign-in-form",
  title: "Sign in through the form",
  group: "Sign-in",
  anonymous: true,
  tags: ["critical"],
  // Before signing in, the app asks who you are and is told nobody.
  expected: [/\/api\/me answered 401/],
  async run(browserPage, step) {
    await step("Signed-out visitors land on the sign-in page", async () => {
      await browserPage.goto("/");
      await expect(browserPage).toHaveURL(/\/login/);
    });
    await step("Submit the account", async () => {
      await browserPage.locator(USERNAME_FIELD).first().fill(username);
      await browserPage.locator('input[type="password"]').first().fill(secret);
      await browserPage.locator('button[type="submit"]').first().click();
    });
    await step("The overview opens", async () => {
      await expect(browserPage).not.toHaveURL(/\/login/, { timeout: 15_000 });
      await expect(browserPage.locator(APP).first()).toBeVisible();
    });
  },
});

export default defineTarget({
  name: "lyra",
  baseUrl,

  async signIn(request) {
    // The public demo hands out its read-only session without credentials.
    const response = await request.post("/api/login", { data: password ? { username, password } : { demo: true } });
    expect(response.status(), "sign-in").toBe(200);
  },

  locales: [
    { code: "en", label: "English", script: "latin", baseline: true },
    { code: "zh", label: "中文", script: "cjk" },
  ],
  async applyLocale(browserPage, locale) {
    await browserPage.addInitScript((code) => window.localStorage.setItem("lyra-locale", code), locale.code);
  },

  journeys: [
    {
      id: "sign-in-demo",
      title: "Sign in with the demo account",
      group: "Sign-in",
      anonymous: true,
      tags: ["critical"],
      // Before signing in, the app asks who you are and is told nobody.
      expected: [/\/api\/me answered 401/],
      async run(browserPage, step) {
        await step("Signed-out visitors land on the sign-in page", async () => {
          await browserPage.goto("/");
          await expect(browserPage).toHaveURL(/\/login/);
        });
        await step("Use the demo account", async () => {
          await browserPage.getByRole("button", { name: "Use demo account" }).click();
        });
        await step("The overview opens", async () => {
          await expect(browserPage).not.toHaveURL(/\/login/, { timeout: 15_000 });
          await expect(browserPage.locator(APP).first()).toBeVisible();
        });
      },
    },
    ...(password ? [signInThroughForm(password)] : []),
    {
      id: "sign-in-rejects-wrong-password",
      title: "A wrong password is rejected",
      group: "Sign-in",
      anonymous: true,
      expected: [/\/api\/me answered 401/, /\/api\/login answered 401/],
      async run(browserPage, step) {
        await step("Submit a wrong password", async () => {
          await browserPage.goto("/login");
          await browserPage.locator(USERNAME_FIELD).first().fill(username);
          await browserPage.locator('input[type="password"]').first().fill("not-the-password");
          await browserPage.locator('button[type="submit"]').first().click();
        });
        await step("Still on the sign-in page", async () => {
          await browserPage.waitForTimeout(1_500);
          await expect(browserPage).toHaveURL(/\/login/);
        });
      },
    },
  ],

  pages: [
    page("overview", "Overview", "/", "Portal", { tags: ["critical"] }),
    page("inspection", "Production inspection", "/inspection", "Reports"),
    page("i18n", "i18n audit", "/e2e/i18n", "Reports"),
    page("perf", "Frontend performance", "/perf", "Reports"),
    page("api-regression", "API regression", "/api/regression", "Reports"),
    page("wallet", "Wallet & payments", "/wallet", "Reports"),
    page("docs", "Quality dashboard", "/docs", "Dashboards"),
    page("releases", "Release notes", "/docs/releases", "Dashboards"),
    page("traffic", "Traffic analytics", "/traffic", "Dashboards"),
    page("h5-autologin", "H5 auto-login monitor", "/h5-autologin", "Dashboards"),
    page("mqtt-log", "Realtime run logs", "/mqttlog", "Tools"),
    page("lyraapi", "LYRAAPI console", "/lyraapi/", "Tools", { ready: "h1", i18n: false }),
    page("lyrapayapi", "LYRAPAYAPI console", "/lyrapayapi/", "Tools", { ready: "h1", i18n: false }),
    page("tmp-reports", "Temp reports", "/tmp-reports/", "Tools", { ready: "#rows tr td a, #rows tr td[colspan]", i18n: false }),
  ],

  health: [
    {
      id: "session",
      title: "Session is valid",
      request: { method: "GET", path: "/api/me" },
      expect: { status: 200, json: { username }, maxMs: 2_000 },
      tags: ["critical"],
    },
    {
      id: "usage-stats",
      title: "Usage counters are populated",
      request: { method: "GET", path: "/api/usage-stats" },
      expect: { status: 200, json: { ok: true, suites: { inspection: { total: is.gte(1) }, lyraapi: { total: is.gte(1) } } }, maxMs: 2_000 },
    },
    {
      id: "traffic-summary",
      title: "Traffic summary is complete",
      request: { method: "GET", path: "/api/traffic/summary" },
      expect: { status: 200, json: { configured: true, complete: true, totalPageViews: is.gte(1) }, maxMs: 2_000 },
    },
    {
      id: "release-tree",
      title: "Release history is listed",
      request: { method: "GET", path: "/api/docs/tree", query: { kind: "releases" } },
      expect: { status: 200, maxMs: 2_000 },
    },
    {
      id: "portal-index",
      title: "Portal index lists the suites",
      request: { method: "GET", path: "/portal-index.json" },
      expect: { status: 200, json: { categories: is.array(3) }, maxMs: 2_000 },
    },
    shop("catalog-up", "Catalog search answers", "catalog.search", { q: "", market: "SG", limit: "3" }, 200, { items: is.array(3) }),
    pay("balances-up", "Merchant balances answer", "balance.query", {}, 200, { balances: is.array(1) }),
    {
      id: "unsigned-publish-refused",
      title: "Unsigned publish is refused",
      request: { method: "POST", path: "/api/runs/publish", json: { run: {}, files: [] } },
      expect: { status: 401 },
    },
  ],

  flows: [
    {
      id: "order-lifecycle",
      title: "Order: search, create, read, cancel",
      group: "Shop API",
      tags: ["critical"],
      steps: [
        shop("order.search", "Search the catalog", "catalog.search", { q: "", market: "SG", limit: "5" }, 200, { items: is.array(1, { sku: is.nonEmptyString }) }, { sku: "response.items[0].sku" }),
        shop("order.product", "Read the first product", "catalog.get", { sku: "{{sku}}" }, 200, { sku: "{{sku}}", name: is.nonEmptyString }),
        shop("order.create", "Create an order", "orders.create", { memberId: "U480012", sku: "{{sku}}", qty: "2", market: "SG" }, 201, { orderId: /^LYR-/, status: "created", lines: is.array(1), currency: "SGD" }, { orderId: "response.orderId" }),
        shop("order.read", "Read it back", "orders.get", { orderId: "{{orderId}}" }, 200, { orderId: "{{orderId}}", status: is.oneOf("created", "paid") }),
        shop("order.cancel", "Cancel it", "orders.cancel", { orderId: "{{orderId}}", reason: "inspection" }, 200),
        shop("order.delivered", "An old order reads as delivered", "orders.get", { orderId: DELIVERED_ORDER }, 200, { status: "delivered" }),
        shop("order.cancel-delivered", "A delivered order cannot be cancelled", "orders.cancel", { orderId: DELIVERED_ORDER, reason: "inspection" }, 409, { code: "ORDER_NOT_CANCELLABLE" }),
      ],
    },
    {
      id: "order-errors",
      title: "Order: bad input is refused",
      group: "Shop API",
      steps: [
        shop("order.unknown-sku", "Unknown SKU is not found", "catalog.get", { sku: "NO-SUCH-SKU" }, 404),
        shop("order.unknown-order", "Unknown order is not found", "orders.get", { orderId: "LYR-0" }, 404, { code: "ORDER_NOT_FOUND" }),
        shop("order.bad-quantity", "Zero quantity is invalid", "orders.create", { memberId: "U480012", sku: "LY-TEE-001", qty: "0", market: "SG" }, 422),
      ],
    },
    {
      id: "wallet-rules",
      title: "Wallet: balance, top-up and limits",
      group: "Shop API",
      steps: [
        shop("wallet.balance", "Read the balance", "wallet.balance", { memberId: "U480012" }, 200, { available: is.numeric }),
        shop("wallet.topup", "Top up", "wallet.topup", { memberId: "U480012", amount: "50.00" }, 200, { txnId: /^TOP-/, type: "topup", amount: 50, status: "success", balanceAfter: is.gte(50) }),
        shop("wallet.topup-limit", "Top-up over the limit is forbidden", "wallet.topup", { memberId: "U480012", amount: "5000.01" }, 403),
        shop("wallet.overdraw", "Withdrawing more than the balance is refused", "wallet.withdraw", { memberId: "U480012", amount: "99999999.00" }, 402),
        shop("wallet.settlement", "Settlement breakdown adds up", "settlement.simulate", { amount: "158.00", market: "SG" }, 200, { gross: 158, currency: "SGD", netPayout: is.lte(158), breakdown: { platformFee: is.gte(0), paymentFee: is.gte(0) }, settleAt: is.isoDate }),
      ],
    },
    {
      id: "collection-lifecycle",
      title: "Collection: create, query, callback",
      group: "Payment API",
      tags: ["critical"],
      steps: [
        pay("collect.create", "Open a collection", "collect.create", { merchantOrderNo: "SO-LOOKOUT-0001", amount: "158.00", currency: "SGD", channel: "card" }, 201, { payId: /^PAYIN-/, status: "pending", amount: 158, cashierUrl: /^https:\/\// }, { payId: "response.payId" }),
        pay("collect.query", "Query it", "collect.query", { payId: "{{payId}}" }, 200, { payId: "{{payId}}", status: is.oneOf("pending", "processing", "success", "failed") }),
        pay("collect.callback", "Replay the signed callback", "callback.simulate", { payId: "{{payId}}", status: "success", notifyUrl: "https://merchant.lyra.test/pay/notify" }, 200),
        pay("collect.unknown", "Unknown collection is not found", "collect.query", { payId: "PAYIN-0" }, 404, { code: is.nonEmptyString }),
      ],
    },
    {
      id: "payout-rules",
      title: "Payout: create, query and limits",
      group: "Payment API",
      steps: [
        pay("payout.create", "Send a payout", "payout.create", { merchantOrderNo: "PO-LOOKOUT-0001", amount: "320.00", currency: "SGD", accountName: "Test Beneficiary", accountMasked: "****4821", bankCode: "DEMOSGSG" }, 201, { payoutId: /^PAYOUT-/ }, { payoutId: "response.payoutId" }),
        pay("payout.query", "Query it", "payout.query", { payoutId: "{{payoutId}}" }, 200, { payoutId: "{{payoutId}}" }),
        pay("payout.limit", "Payout over the limit is forbidden", "payout.create", { merchantOrderNo: "PO-LOOKOUT-0002", amount: "20000.01", currency: "SGD", accountName: "Test Beneficiary", accountMasked: "****4821", bankCode: "DEMOSGSG" }, 403),
        pay("payout.balances", "Merchant balances are listed", "balance.query", {}, 200, { merchantId: is.nonEmptyString, balances: is.array(1, { currency: /^[A-Z]{3}$/, available: is.number }) }),
      ],
    },
  ],

  ignore: {
    // Brand and product names, API names and ids read the same in every language.
    text: [/^Lyra( QA)?$/i, /^LYRA(PAY)?API$/, /^(H5|API|MQTT|i18n|SSR|UTC|EN|中文)$/i, /^[A-Z]{2,5}-[\w-]+$/, /^lyra$/, /^IPv[46]\b/, /^ID \S+$/, /(Ctrl|⌘)\s?\+?\s?\w/],
  },
});
