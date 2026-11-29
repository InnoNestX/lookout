# Architecture

Lookout is small on purpose. The rule it is built around: **each thing exists
once, and suites differ only in what a case checks.**

## The path of a run

```
targets/<name>.ts            what the system is: pages, journeys, endpoints, flows, locales
        │
suites/<suite>.spec.ts       two lines: load the target, call the suite generator
        │
packages/pw/src/suites/*     turn the target into Playwright tests
        │   every test uses the same fixtures:
        │     record   steps, findings, metrics, screenshots  (fixtures.ts)
        │     probe    background errors of the page          (probe.ts)
        │     signed-in state shared by pages and API calls
        │
packages/pw/src/reporter.ts  Playwright results → result.json   (the only thing it writes)
        │
packages/core/src/pipeline.ts
        collect → report → publish → notify → retain
```

Rendering, publishing and alerting never look at which suite a run came from.
They read `RunResult` (`packages/core/src/model.ts`) and nothing else. That is
why `lookout report|publish|notify <suite> [slug]` can redo one stage of an old
run, and why a new suite needs no changes downstream.

A stage that throws is recorded and the next one still runs: a publish outage
does not swallow an alert, and a chat outage does not lose a report. If the
runner dies before writing a result, `collect` writes a failed one, so a crash
is published and alerted on like any other failure.

## Where to add things

| To add | Touch | Nothing else changes because |
| --- | --- | --- |
| A system under test | `targets/<name>.ts`, one line in `targets/index.ts` | Suites are generated from the target |
| A page, endpoint or flow | The target file | Same |
| An i18n rule | One function in `packages/pw/src/i18n/detectors.ts`, added to `DETECTORS` | Rules are pure functions of collected text |
| An API matcher | `is.*` in `packages/pw/src/shape.ts` | Expectations are data |
| An alert channel | One function in `packages/core/src/notify/channels.ts`, one line in `channelsFrom` | A channel only renders an `Alert` |
| A publish destination | One function in `packages/core/src/publish/publishers.ts`, one line in `publishersFrom` | A publisher only receives a run folder |
| A pipeline stage | A `Stage` in `packages/core/src/pipeline.ts` | Stages share one context |
| A suite | A generator in `packages/pw/src/suites/`, a spec file, a name in `SUITES` | The reporter and pipeline are suite-agnostic |

## Findings and failures

A case fails on an error or on a finding of severity `critical` or `major`.
`minor` and `info` findings are kept in the report without failing the case.
This is what lets a run stay green while still saying "this page was slow" or
"this content is not localized".

## Why the i18n audit separates data from copy

On most real pages, much of the visible text is data: names, titles, log lines.
Flagging all of it as "untranslated" makes a report nobody reads. The audit
records every string the page receives as JSON while it loads; text that is on
screen and also in a response is content (`content_not_localized`, `info`),
the rest is interface copy (`untranslated`, `major` or `minor` by length).
Lines the interface builds from several data fields ("Jakarta · Nusantara
Cellular") are recognised part by part.

## Files of a run

```
runs/<suite>/<YYYY-MM-DD_HH-mm-ss>/
  result.json     the RunResult
  report.html     self-contained; screenshots embedded
  run.log         everything the runner printed
  screenshots/    the JPEGs the report embeds
  playwright/     traces of failed cases
runs/.state/      what the last alert was about, per suite
```
