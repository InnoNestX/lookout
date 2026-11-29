import path from "node:path";
import type { AlertLevel } from "./notify/alert.ts";

/**
 * Everything is configured through environment variables so the same image
 * runs unchanged on a laptop, in Docker, in a Kubernetes CronJob and in CI.
 * See .env.example for the full list.
 */
export interface LookoutConfig {
  /** Which target definition under targets/ to load. */
  target: string;
  runsDir: string;
  /** Runs kept on disk per suite. */
  keepRuns: number;
  timezone: string;
  /** Where published reports can be opened; used for links in alerts. */
  reportBaseUrl?: string;
  publish: {
    portal?: { url: string; secret: string; keyId: string };
    staticDir?: string;
  };
  notify: {
    telegram?: { botToken: string; chatId: string; apiBase: string };
    slack?: { webhookUrl: string };
    lark?: { webhookUrl: string; secret?: string };
    webhook?: { url: string; secret?: string };
    mentions: string[];
    /** Alerts quieter than this level are not sent. */
    minLevel: AlertLevel;
    /** Send a message for green runs too. */
    always: boolean;
    /** Minutes before the same failure may be announced again. */
    repeatAfterMinutes: number;
    dryRun: boolean;
  };
}

type Env = Record<string, string | undefined>;

const text = (env: Env, name: string): string | undefined => {
  const value = env[name]?.trim();
  return value ? value : undefined;
};
const flag = (env: Env, name: string): boolean => /^(1|true|yes|on)$/i.test(env[name] ?? "");
const int = (env: Env, name: string, fallback: number): number => {
  const value = Number(env[name]);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
};

const LEVELS: readonly AlertLevel[] = ["P0", "P1", "P2", "P3", "OK"];

export function loadConfig(env: Env = process.env): LookoutConfig {
  const portalUrl = text(env, "LOOKOUT_PORTAL_URL");
  const portalSecret = text(env, "LOOKOUT_PORTAL_SECRET");
  const botToken = text(env, "TELEGRAM_BOT_TOKEN");
  const chatId = text(env, "TELEGRAM_CHAT_ID");
  const slack = text(env, "SLACK_WEBHOOK_URL");
  const lark = text(env, "LARK_WEBHOOK_URL");
  const webhook = text(env, "ALERT_WEBHOOK_URL");
  const minLevel = (text(env, "LOOKOUT_ALERT_MIN_LEVEL") ?? "P3").toUpperCase() as AlertLevel;

  return {
    target: text(env, "LOOKOUT_TARGET") ?? "lyra",
    runsDir: path.resolve(text(env, "LOOKOUT_RUNS_DIR") ?? "runs"),
    keepRuns: int(env, "LOOKOUT_KEEP_RUNS", 10),
    timezone: text(env, "LOOKOUT_TIMEZONE") ?? "UTC",
    reportBaseUrl: text(env, "LOOKOUT_REPORT_BASE_URL")?.replace(/\/$/, ""),
    publish: {
      portal:
        portalUrl && portalSecret
          ? { url: portalUrl.replace(/\/$/, ""), secret: portalSecret, keyId: text(env, "LOOKOUT_PORTAL_KEY_ID") ?? "lookout" }
          : undefined,
      staticDir: text(env, "LOOKOUT_STATIC_DIR") ? path.resolve(text(env, "LOOKOUT_STATIC_DIR") as string) : undefined,
    },
    notify: {
      telegram:
        botToken && chatId
          ? { botToken, chatId, apiBase: (text(env, "TELEGRAM_API_BASE") ?? "https://api.telegram.org").replace(/\/$/, "") }
          : undefined,
      slack: slack ? { webhookUrl: slack } : undefined,
      lark: lark ? { webhookUrl: lark, secret: text(env, "LARK_WEBHOOK_SECRET") } : undefined,
      webhook: webhook ? { url: webhook, secret: text(env, "ALERT_WEBHOOK_SECRET") } : undefined,
      mentions: (text(env, "LOOKOUT_ALERT_MENTIONS") ?? "").split(",").map((item) => item.trim()).filter(Boolean),
      minLevel: LEVELS.includes(minLevel) ? minLevel : "P3",
      always: flag(env, "LOOKOUT_ALERT_ALWAYS"),
      repeatAfterMinutes: int(env, "LOOKOUT_ALERT_REPEAT_MINUTES", 180),
      dryRun: flag(env, "LOOKOUT_ALERT_DRY_RUN"),
    },
  };
}

/** Loads a .env file when one is present; real environment variables win. */
export function loadDotEnv(file = ".env"): void {
  try {
    process.loadEnvFile(file);
  } catch {
    /* no .env file: the environment is already complete */
  }
}
