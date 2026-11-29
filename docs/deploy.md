# Running on a schedule

All four ways run the same command, `lookout run <suite> --soft`. `--soft`
makes the process exit 0 when cases fail: the failure is reported through the
alert and the report, not through a red job. Without it the exit code is 1,
which is what you want as a deploy gate.

## Docker

```bash
docker build -f deploy/docker/Dockerfile -t lookout .
docker run --rm --ipc=host --env-file .env -v lookout-data:/data lookout run inspection --soft
```

`--ipc=host` (or a larger `/dev/shm`) keeps Chromium from running out of shared
memory. The image runs two browsers in parallel (`LOOKOUT_WORKERS=2`); each
needs roughly 500 MiB, so raise the two together. Mount `/data` so runs and alert state survive between containers.

`docker compose up -d` starts the built-in scheduler instead:
`LOOKOUT_SCHEDULE=inspection=30m,api=1h,i18n=12h`. Suites never overlap.

## Kubernetes

```
deploy/k8s/
  suite/            the one CronJob template
  suites/<name>/    name, schedule and suite for each of the three
  base/             namespace, storage, config, the three suites
  overlays/demo/    base plus a sink that plays the portal and the chat tools
```

```bash
kubectl apply -k deploy/k8s/overlays/demo      # self-contained
kubectl -n lookout create job --from=cronjob/lookout-api try-1
kubectl -n lookout logs -f job/try-1
kubectl -n lookout port-forward svc/lookout-sink 8787:8787
```

For real use, apply `deploy/k8s/base` and a Secret made from
`base/secret.example.yaml`. The CronJobs forbid overlapping runs, cap a run at
25 minutes, run as a non-root user with all capabilities dropped, and mount a
memory-backed `/dev/shm`. To change a schedule, edit one line in
`suites/<name>/kustomization.yaml`.

## GitHub Actions

`.github/workflows/scheduled.yml` runs the suites on cron inside the Playwright
container. Set the repository variable `LOOKOUT_PORTAL_URL` and the secrets you
use (`LOOKOUT_PORTAL_SECRET`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`,
`SLACK_WEBHOOK_URL`, `LARK_WEBHOOK_URL`). With none set, the run still happens
and the report is kept as a build artifact.

## cron

```cron
*/30 * * * *  cd /opt/lookout && flock -n /tmp/lookout-inspection.lock pnpm lookout run inspection --soft
```

## Publishing to Cloudflare Pages as a static site

```bash
LOOKOUT_STATIC_DIR=site LOOKOUT_REPORT_BASE_URL=https://reports.example.com pnpm lookout run inspection --soft
npx wrangler pages deploy site --project-name my-reports
```
