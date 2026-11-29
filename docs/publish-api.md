# Publish API

How a finished run travels from Lookout to a report portal. The rule is public
on purpose: a receiver in any language can implement it, and knowing it gives
an attacker nothing without the shared secret.

## Request

```
POST {LOOKOUT_PORTAL_URL}/api/runs/publish
Content-Type: application/json
X-Lookout-Key: <key id>
X-Lookout-Time: <unix milliseconds>
X-Lookout-Nonce: <random, single use>
X-Lookout-Signature: v1=<hex>
```

Body:

```json
{
  "run": {
    "slug": "2026-11-29_09-33-17",
    "suite": "inspection",
    "target": "lyra",
    "status": "failed",
    "startedAt": "2026-11-29T09:33:18.201Z",
    "finishedAt": "2026-11-29T09:33:27.630Z",
    "durationMs": 9429,
    "timezone": "UTC",
    "totals": { "total": 24, "passed": 23, "failed": 1, "skipped": 0, "flaky": 0 },
    "passRate": 95.8,
    "findingsByKind": {},
    "files": [{ "name": "report.html", "bytes": 1275009 }]
  },
  "files": [
    { "name": "report.html", "contentType": "text/html; charset=utf-8", "encoding": "utf8", "data": "<!doctype html>…" },
    { "name": "result.json", "contentType": "application/json; charset=utf-8", "encoding": "utf8", "data": "{…}" },
    { "name": "run.log", "contentType": "text/plain; charset=utf-8", "encoding": "utf8", "data": "…" }
  ]
}
```

`report.html` is self-contained (screenshots are embedded), so three files are
the whole run.

## Signature

```
signed string = v1:{time}:{nonce}:{METHOD}:{path}:{sha256 hex of the raw body}
signature     = hex( HMAC-SHA256( secret, signed string ) )
```

- `METHOD` is upper case; `path` is the URL path without the query string.
- The body is hashed exactly as sent, byte for byte.

A receiver must:

1. reject a request whose `X-Lookout-Time` is more than 5 minutes from its own clock;
2. recompute the signature and compare it in constant time;
3. either remember nonces for those 5 minutes, or make storing a run idempotent
   (same slug, same bytes), so a replay changes nothing.

`packages/core/src/sign.ts` is the reference implementation (`signRequest`,
`verifyRequest`); `packages/cli/src/sink.ts` is a small receiver that uses it.

## Response

`200 {"ok": true, "url": "<where the report can be opened>"}`. The URL is used
as the report link in alerts. Anything else is logged as a failed publish; the
run stays on disk and can be sent again with `lookout publish <suite> [slug]`.

| Status | Meaning |
| --- | --- |
| 400 | The body is not a valid run |
| 401 | Signature missing, expired or wrong |
| 413 | The run is too large |
| 503 | The receiver has no secret or no storage configured |

## Rotating the secret

`X-Lookout-Key` names the key that signed the request. To rotate, teach the
receiver the new secret under a new key id, switch `LOOKOUT_PORTAL_KEY_ID` and
`LOOKOUT_PORTAL_SECRET` on the sender, then remove the old one.
