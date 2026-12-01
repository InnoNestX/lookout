# Writing a target

A target is one TypeScript file that describes a system. `defineTarget` checks
it (ids are unique, exactly one baseline locale) and gives editor completion.
`targets/lyra.ts` is a complete, working example.

## Sign-in

```ts
async signIn(request) {
  const response = await request.post("/api/login", { data: { username, password } });
  expect(response.status()).toBe(200);
}
```

Runs once per worker. The cookies it leaves are reused by every page and every
API call. Read credentials from environment variables and keep them out of the
file. A public demo needs none: `targets/lyra.ts` asks the portal for its
one-click demo session (`{ demo: true }`) and only sends a password when
`LYRA_PASSWORD` is set for a private deployment.

## Pages

```ts
{ id: "orders", title: "Orders", path: "/orders", group: "Back office",
  ready: "table tbody tr",          // must be visible before the page counts as loaded
  expectText: ["Orders", /\d+ results/],
  budgetMs: 3000,                   // going over is a minor finding, not a failure
  i18n: false,                      // leave out of the i18n audit
  tags: ["critical"] }              // a failure here makes the alert P0
```

For each page the inspection suite opens it, waits for `ready`, checks
`expectText`, waits for the network to settle and records what went wrong in
the background: failed requests, 4xx/5xx from the target's own origin, console
errors, uncaught exceptions.

## Journeys

For what data cannot describe:

```ts
{ id: "sign-in-form", title: "Sign in through the form", group: "Sign-in",
  anonymous: true,                                  // start signed out
  expected: [/\/api\/me answered 401/],             // background errors this journey causes on purpose
  async run(page, step) {
    await step("Open the sign-in page", async () => { await page.goto("/login"); });
    await step("Submit", async () => { /* … */ });
  } }
```

`step` gives each part a name, a duration and a row in the report.

## Endpoints and flows

`health` entries are single requests checked with every inspection. `flows`
are ordered steps that share captured values:

```ts
{ id: "create", title: "Create an order",
  request: { method: "POST", path: "/api/orders", json: { sku: "{{sku}}" } },
  expect: { status: 201, json: { orderId: /^ORD-/, lines: is.array(1) }, maxMs: 2000 },
  capture: { orderId: "orderId" } }       // name → dot path into the JSON body
```

`expect.json` is a partial match: literals must be equal, objects are matched
key by key, extra keys are fine. Matchers: `is.string`, `is.nonEmptyString`,
`is.number`, `is.numeric`, `is.boolean`, `is.isoDate`, `is.gte(n)`, `is.lte(n)`,
`is.oneOf(...)`, `is.array(min, itemShape)`, or a `RegExp`.

When many endpoints share an envelope, write a small helper in the target file,
as `targets/lyra.ts` does with `call()`.

## Locales

```ts
locales: [
  { code: "en", label: "English", script: "latin", baseline: true },
  { code: "zh", label: "中文", script: "cjk" },
],
async applyLocale(page, locale) {
  await page.addInitScript((code) => localStorage.setItem("locale", code), locale.code);
}
```

`applyLocale` runs before each navigation; set a cookie, a storage key or a
header, whatever the system reads. `script` is one of `latin`, `cjk`,
`devanagari`, `arabic`, `cyrillic`, `thai`.

## Ignore rules

```ts
ignore: {
  requests: [/\/analytics\//],          // failed requests that are expected
  consoleErrors: [/ResizeObserver/],
  text: [/^Acme$/, /^SKU-\d+$/],        // identical in every language on purpose
}
```

Add `data-lookout-ignore` to an element to keep its subtree out of the i18n
audit.
