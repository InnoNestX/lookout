import crypto from "node:crypto";
import type { LookoutConfig } from "../config.ts";
import { signRequest } from "../sign.ts";
import { LEVEL_EMOJI, LEVEL_LABEL, formatDuration, formatWhen, type Alert } from "./alert.ts";

/**
 * A channel is a name, a renderer and an address. Rendering is a pure
 * function of the alert, so every channel can be previewed and unit-tested
 * without sending anything.
 */
export interface Channel {
  name: string;
  render(alert: Alert): { url: string; body: unknown; headers?: Record<string, string> };
}

export interface Delivery {
  channel: string;
  ok: boolean;
  status?: number;
  detail?: string;
}

/** The facts shown by every channel, in one place. */
function facts(alert: Alert): [label: string, value: string][] {
  return [
    ["Target", alert.target],
    ["Run", alert.slug],
    ["Started", formatWhen(alert.startedAt, alert.timezone)],
    ["Duration", formatDuration(alert.durationMs)],
    ["Result", `${alert.passed}/${alert.total} passed (${alert.passRate.toFixed(1)}%)`],
  ];
}

const failureLines = (alert: Alert) => [
  ...alert.failures.map((item) => `${item.group} › ${item.title}: ${item.reason}`),
  ...(alert.moreFailures > 0 ? [`…and ${alert.moreFailures} more`] : []),
];
const findingLine = (alert: Alert) => alert.findings.map((item) => `${item.kind} ×${item.count}`).join(", ");
const html = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function telegram(config: NonNullable<LookoutConfig["notify"]["telegram"]>): Channel {
  return {
    name: "telegram",
    render(alert) {
      const lines = [`<b>${LEVEL_EMOJI[alert.level]} ${html(alert.title)}</b>`, ""];
      for (const [label, value] of facts(alert)) lines.push(`<b>${label}:</b> ${html(value)}`);
      const failed = failureLines(alert);
      if (failed.length) lines.push("", "<b>Failed</b>", ...failed.map((line) => `• ${html(line)}`));
      if (alert.findings.length) lines.push("", `<b>Findings:</b> ${html(findingLine(alert))}`);
      if (alert.reportUrl) lines.push("", `<a href="${html(alert.reportUrl)}">Open the report</a>`);
      if (alert.mentions.length) lines.push("", alert.mentions.map((name) => (name.startsWith("@") ? name : `@${name}`)).join(" "));
      return {
        url: `${config.apiBase}/bot${config.botToken}/sendMessage`,
        // Telegram rejects messages over 4096 characters.
        body: { chat_id: config.chatId, text: lines.join("\n").slice(0, 4000), parse_mode: "HTML", disable_web_page_preview: true },
      };
    },
  };
}

export function slack(config: NonNullable<LookoutConfig["notify"]["slack"]>): Channel {
  return {
    name: "slack",
    render(alert) {
      const blocks: unknown[] = [
        { type: "header", text: { type: "plain_text", text: `${LEVEL_EMOJI[alert.level]} ${alert.title}`.slice(0, 150) } },
        { type: "section", fields: facts(alert).map(([label, value]) => ({ type: "mrkdwn", text: `*${label}*\n${value}` })) },
      ];
      const failed = failureLines(alert);
      if (failed.length) blocks.push({ type: "section", text: { type: "mrkdwn", text: `*Failed*\n${failed.map((line) => `• ${line}`).join("\n")}`.slice(0, 2900) } });
      if (alert.findings.length) blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: `Findings: ${findingLine(alert)}` }] });
      if (alert.reportUrl) {
        blocks.push({ type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: "Open the report" }, url: alert.reportUrl }] });
      }
      const mention = alert.mentions.map((name) => `<@${name.replace(/^@/, "")}>`).join(" ");
      return { url: config.webhookUrl, body: { text: [alert.title, mention].filter(Boolean).join(" "), blocks } };
    },
  };
}

const LARK_COLOR: Record<Alert["level"], string> = { P0: "red", P1: "orange", P2: "yellow", P3: "blue", OK: "green" };

export function lark(config: NonNullable<LookoutConfig["notify"]["lark"]>, now: () => number = Date.now): Channel {
  return {
    name: "lark",
    render(alert) {
      const elements: unknown[] = [
        { tag: "div", fields: facts(alert).map(([label, value]) => ({ is_short: true, text: { tag: "lark_md", content: `**${label}**\n${value}` } })) },
      ];
      const failed = failureLines(alert);
      if (failed.length) elements.push({ tag: "hr" }, { tag: "div", text: { tag: "lark_md", content: `**Failed**\n${failed.map((line) => `- ${line}`).join("\n")}` } });
      if (alert.findings.length) elements.push({ tag: "note", elements: [{ tag: "plain_text", content: `Findings: ${findingLine(alert)}` }] });
      if (alert.reportUrl) {
        elements.push({ tag: "action", actions: [{ tag: "button", type: "primary", text: { tag: "plain_text", content: "Open the report" }, url: alert.reportUrl }] });
      }
      const body: Record<string, unknown> = {
        msg_type: "interactive",
        card: {
          config: { wide_screen_mode: true },
          header: { template: LARK_COLOR[alert.level], title: { tag: "plain_text", content: `${LEVEL_LABEL[alert.level]} · ${alert.title}` } },
          elements,
        },
      };
      // Custom bots with "signature verification" on expect HMAC-SHA256 keyed by "{timestamp}\n{secret}" over an empty message.
      if (config.secret) {
        const timestamp = String(Math.floor(now() / 1000));
        body.timestamp = timestamp;
        body.sign = crypto.createHmac("sha256", `${timestamp}\n${config.secret}`).update("").digest("base64");
      }
      return { url: config.webhookUrl, body };
    },
  };
}

/** The alert as plain JSON, for anything that is not one of the chat tools. Signed when a secret is set. */
export function webhook(config: NonNullable<LookoutConfig["notify"]["webhook"]>): Channel {
  return {
    name: "webhook",
    render(alert) {
      const body = { event: "lookout.alert", alert };
      const headers = config.secret
        ? { ...signRequest({ secret: config.secret, keyId: "lookout", method: "POST", pathname: new URL(config.url).pathname, body: JSON.stringify(body) }) }
        : undefined;
      return { url: config.url, body, headers };
    },
  };
}

export function channelsFrom(config: LookoutConfig["notify"]): Channel[] {
  return [
    config.telegram && telegram(config.telegram),
    config.slack && slack(config.slack),
    config.lark && lark(config.lark),
    config.webhook && webhook(config.webhook),
  ].filter((channel): channel is Channel => Boolean(channel));
}

/** Sends one alert to every channel. One channel failing never blocks the others. */
export async function deliver(alert: Alert, channels: Channel[], options: { dryRun?: boolean; fetch?: typeof fetch } = {}): Promise<Delivery[]> {
  const send = options.fetch ?? fetch;
  return Promise.all(
    channels.map(async (channel): Promise<Delivery> => {
      try {
        const request = channel.render(alert);
        if (options.dryRun) return { channel: channel.name, ok: true, detail: "dry run" };
        const response = await send(request.url, {
          method: "POST",
          headers: { "content-type": "application/json", ...request.headers },
          body: JSON.stringify(request.body),
          signal: AbortSignal.timeout(15_000),
        });
        const detail = response.ok ? undefined : (await response.text()).slice(0, 200);
        return { channel: channel.name, ok: response.ok, status: response.status, detail };
      } catch (error) {
        return { channel: channel.name, ok: false, detail: error instanceof Error ? error.message : String(error) };
      }
    }),
  );
}
