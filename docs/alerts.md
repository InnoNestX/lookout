# Alerts

## Levels

| Level | When |
| --- | --- |
| P0 Critical | A case tagged `critical` failed, or at least half of the run failed |
| P1 High | At least a fifth of the run failed |
| P2 Medium | Anything else failed |
| P3 Low | Nothing failed, but `major` findings were recorded |
| OK | Clean |

## When a message is sent

| Situation | Sent? |
| --- | --- |
| A new failure, or a different set of failing cases | Yes |
| The same failing set again within `LOOKOUT_ALERT_REPEAT_MINUTES` (default 180) | No |
| The first green run after a failed one | Yes, as a recovery |
| A green run | No, unless `LOOKOUT_ALERT_ALWAYS=1` |
| Quieter than `LOOKOUT_ALERT_MIN_LEVEL` | No |

What was last announced is kept in `runs/.state/`, so keep `runs/` on a volume
(Docker, Kubernetes) or in a cache (CI) for this to work across runs.

## Channels

| Channel | Settings | Format |
| --- | --- | --- |
| Telegram | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | HTML message through the Bot API |
| Slack | `SLACK_WEBHOOK_URL` | Block Kit through an incoming webhook |
| Lark / Feishu | `LARK_WEBHOOK_URL`, optional `LARK_WEBHOOK_SECRET` | Interactive card through a custom bot; signed when the bot has signature verification on |
| Webhook | `ALERT_WEBHOOK_URL`, optional `ALERT_WEBHOOK_SECRET` | The alert as JSON, signed like the publish API when a secret is set |

Every channel shows the same facts: level and headline, target, run, start,
duration, result, up to five failed cases with their first error line, the
findings by kind and a link to the report. `LOOKOUT_ALERT_MENTIONS=alice,bob`
adds mentions.

## Trying it

```bash
pnpm lookout sink                       # terminal 1: a local stand-in for all four
TELEGRAM_API_BASE=http://localhost:8787 TELEGRAM_BOT_TOKEN=x TELEGRAM_CHAT_ID=x \
SLACK_WEBHOOK_URL=http://localhost:8787/slack LARK_WEBHOOK_URL=http://localhost:8787/lark \
pnpm lookout alert-demo P1              # terminal 2
```

Open <http://localhost:8787> to see the payload each service would have
received. `LOOKOUT_ALERT_DRY_RUN=1` renders without sending.
