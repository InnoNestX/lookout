# Lookout

[中文](README.zh-CN.md)

Scheduled production inspection, i18n audit and API checks on Playwright, with
one pipeline for reports, publishing and alerts.

Describe a system once, in one file. Lookout turns that description into three
suites, runs them on a schedule, writes a self-contained report for each run,
publishes it, and tells Telegram, Slack or Lark when something breaks and when
it recovers.

```
describe ──▶ run ──▶ collect ──▶ report ──▶ publish ──▶ notify ──▶ retain
 target      Playwright  result.json  report.html  portal / site  TG · Slack · Lark
```

## What it checks

| Suite | What a case is | Fails when |
| --- | --- | --- |
| `inspection` | A page, a scripted journey, or an endpoint | The page does not load or lacks its content, a request to the system's own origin errors, an endpoint answers wrong |
| `i18n` | One page in one language | Copy is left untranslated, the wrong script appears, a message key or placeholder leaks, the switch does nothing, text is clipped |
| `api` | A multi-step flow with values carried between steps | A status or a field differs from the expectation |

The i18n audit compares every page with the same page in the baseline
language. It also listens to the JSON the page receives, so it can tell
interface copy (a defect when untranslated) from content the server sent
(reported for information). Product names do not drown the real findings.

## What a run produces

Every run writes four self-contained files (no external assets), so they open
from disk, a static host, or a portal iframe:

- **`report.html`** — the run, case by case, with **screenshot comparisons**
  (inspection: each page at desktop and phone width; i18n: the page in the
  baseline language beside the translated one, with issues outlined), findings,
  steps and metrics.
- **`playwright-report/index.html`** — a Playwright-style report: counts,
  status filters, and expandable tests with their steps and errors.
- **`run.log`** — a detailed, timestamped log, a line per case and step.
- **`result.json`** — the machine-readable run, the source the others render from.

## Try it

Node 22+ and pnpm.

```bash
pnpm install
npx playwright install chromium
pnpm inspection        # or: pnpm api, pnpm i18n
open runs/inspection/*/report.html
```

The default target is the public [Lyra QA demo](https://demo-website-1ku.pages.dev);
its sign-in page lets anyone in with one click, so this works with no setup and no password.

### The whole loop, no accounts

```bash
docker compose up --build
```

`lookout` runs the three suites on a schedule, publishes each run and sends
alerts. `sink` stands in for the report portal, Telegram, Slack and Lark. Open
<http://localhost:8787> to see every message and report as it arrives.

Send a sample alert of any level to whatever is configured:

```bash
pnpm lookout alert-demo P0     # P0 | P1 | P2 | P3 | OK
```

### Populate a portal with demo data

`simulate` runs a suite once for real, then derives a short history of earlier
runs from it (same screenshots, varied timings, the odd failure) so a fresh
portal shows a populated run list and trend from the first visit:

```bash
pnpm lookout simulate inspection --runs 7 --days 6 --publish
```

## Point it at your own system

Add a file under `targets/` and register it in `targets/index.ts`:

```ts
import { defineTarget, is } from "@lookout/pw";

export default defineTarget({
  name: "shop",
  baseUrl: "https://shop.example.com",
  locales: [
    { code: "en", label: "English", script: "latin", baseline: true },
    { code: "de", label: "Deutsch", script: "latin" },
  ],
  pages: [{ id: "home", title: "Home", path: "/", group: "Storefront", ready: "main", expectText: ["New arrivals"], budgetMs: 3000 }],
  health: [{ id: "ping", title: "API is up", request: { method: "GET", path: "/api/health" }, expect: { status: 200, json: { ok: true } } }],
  flows: [
    {
      id: "checkout",
      title: "Cart to order",
      group: "Orders",
      steps: [
        { id: "add", title: "Add to cart", request: { method: "POST", path: "/api/cart", json: { sku: "TEE-1" } }, expect: { status: 201, json: { cartId: is.nonEmptyString } }, capture: { cart: "cartId" } },
        { id: "order", title: "Place the order", request: { method: "POST", path: "/api/orders", json: { cartId: "{{cart}}" } }, expect: { status: 201, json: { status: "created" } } },
      ],
    },
  ],
});
```

```bash
LOOKOUT_TARGET=shop pnpm inspection
```

No test code is written for a new system. See [docs/targets.md](docs/targets.md)
for sign-in, language switching, scripted journeys and ignore rules.

## Publishing and alerts

Everything is configured through environment variables ([.env.example](.env.example)).

- **Portal**: `LOOKOUT_PORTAL_URL` + `LOOKOUT_PORTAL_SECRET` sends each run over
  the signed [publish API](docs/publish-api.md).
- **Static site**: `LOOKOUT_STATIC_DIR` lays runs out as a plain folder with an
  index; serve it anywhere or push it to Cloudflare Pages.
- **Alerts**: set any of `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`,
  `SLACK_WEBHOOK_URL`, `LARK_WEBHOOK_URL`, `ALERT_WEBHOOK_URL`.

Alert levels and when a message is sent are described in [docs/alerts.md](docs/alerts.md).
In short: a new failure is announced once, the same failure is not repeated for
three hours, a recovery is always announced, and a green run is silent.

## Run it on a schedule

| Where | How |
| --- | --- |
| Docker | `docker compose up -d` (built-in scheduler: `LOOKOUT_SCHEDULE=inspection=30m,api=1h,i18n=12h`) |
| Kubernetes | `kubectl apply -k deploy/k8s/base` (three CronJobs from one template) |
| GitHub Actions | [.github/workflows/scheduled.yml](.github/workflows/scheduled.yml) |
| cron | `lookout run inspection --soft` |

Details in [docs/deploy.md](docs/deploy.md).

## Layout

```
packages/core   result model, pipeline stages, report, publishers, alert channels, request signing
packages/pw     target definition, fixtures, page probe, i18n detectors, the three suite generators, reporter
packages/cli    lookout run | report | publish | notify | schedule | alert-demo | sink
targets/        one file per system under test
suites/         three two-line spec files
deploy/         Dockerfile, Kubernetes manifests
```

Each thing exists once: one result model, one pipeline, one report renderer,
one recorder used by every kind of case. [docs/architecture.md](docs/architecture.md)
explains where to add a check, a channel or a destination.

## Development

```bash
pnpm check    # type-check and unit tests
```

## License

[MIT](LICENSE)
