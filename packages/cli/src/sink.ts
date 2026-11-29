import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { contentType, verifyRequest } from "@lookout/core";

/**
 * A local stand-in for everything Lookout talks to, so the whole loop
 * (run → publish → alert) can be tried without a single account:
 *
 *   POST /bot<token>/sendMessage   Telegram Bot API
 *   POST /slack                    Slack incoming webhook
 *   POST /lark                     Lark / Feishu custom bot
 *   POST /webhook                  generic JSON webhook
 *   POST /api/runs/publish         the signed publish API (docs/publish-api.md)
 *   GET  /                         what arrived, newest first
 *   GET  /reports/…                the published reports
 */
interface Received {
  at: string;
  channel: string;
  title: string;
  body: unknown;
}

const esc = (value: unknown) => String(value ?? "").replace(/[&<>]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char] as string);

/** A one-line title out of whatever shape each service uses. */
function titleOf(channel: string, body: any): string {
  if (channel === "telegram") return String(body?.text ?? "").replace(/<[^>]+>/g, "").split("\n")[0] ?? "";
  if (channel === "slack") return String(body?.text ?? body?.blocks?.[0]?.text?.text ?? "");
  if (channel === "lark") return String(body?.card?.header?.title?.content ?? body?.content?.text ?? "");
  return String(body?.alert?.title ?? "");
}

export async function startSink(options: { port: number; dir: string; secret?: string }): Promise<void> {
  const received: Received[] = [];
  const nonces = new Set<string>();
  const reports = path.join(options.dir, "reports");
  await fs.mkdir(reports, { recursive: true });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://sink");
    const send = (status: number, body: unknown, type = "application/json") => {
      res.writeHead(status, { "content-type": type });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    const json = () => {
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    };
    const accept = (channel: string, reply: unknown) => {
      const body = json();
      received.unshift({ at: new Date().toISOString(), channel, title: titleOf(channel, body), body });
      received.length = Math.min(received.length, 200);
      console.log(`[sink] ${channel}: ${received[0]?.title}`);
      send(200, reply);
    };

    try {
      if (req.method === "POST" && /^\/bot[^/]+\/sendMessage$/.test(url.pathname)) return accept("telegram", { ok: true, result: { message_id: received.length + 1 } });
      if (req.method === "POST" && url.pathname === "/slack") return accept("slack", "ok");
      if (req.method === "POST" && url.pathname === "/lark") return accept("lark", { code: 0, msg: "success" });
      if (req.method === "POST" && url.pathname === "/webhook") return accept("webhook", { ok: true });

      if (req.method === "POST" && url.pathname === "/api/runs/publish") {
        if (!options.secret) return send(503, { error: "LOOKOUT_PORTAL_SECRET is not set on the sink" });
        const checked = verifyRequest({ secret: options.secret, method: "POST", pathname: url.pathname, body: raw, headers: req.headers as Record<string, string> });
        if (!checked.ok) return send(401, { error: `signature ${checked.reason}` });
        if (nonces.has(checked.nonce)) return send(401, { error: "signature replayed" });
        nonces.add(checked.nonce);
        const body = json() as { run?: { suite?: string; slug?: string }; files?: { name: string; encoding: string; data: string }[] } | null;
        const suite = body?.run?.suite;
        const slug = body?.run?.slug;
        if (!suite || !slug || !/^[\w-]+$/.test(suite) || !/^[\w-]+$/.test(slug)) return send(400, { error: "run.suite and run.slug are required" });
        const dir = path.join(reports, suite, slug);
        await fs.mkdir(dir, { recursive: true });
        for (const file of body?.files ?? []) {
          if (!/^[\w.-]+$/.test(file.name)) continue;
          await fs.writeFile(path.join(dir, file.name), Buffer.from(file.data, file.encoding === "base64" ? "base64" : "utf8"));
        }
        received.unshift({ at: new Date().toISOString(), channel: "publish", title: `${suite} ${slug}`, body: body?.run });
        console.log(`[sink] publish: ${suite} ${slug}`);
        return send(200, { ok: true, url: `http://${req.headers.host}/reports/${suite}/${slug}/report.html` });
      }

      if (req.method === "GET" && url.pathname.startsWith("/reports/")) {
        const file = path.join(reports, path.normalize(url.pathname.slice("/reports/".length)));
        if (!file.startsWith(reports)) return send(400, { error: "bad path" });
        return send(200, await fs.readFile(file, "utf8"), contentType(file));
      }

      if (req.method === "GET" && url.pathname === "/api/received") return send(200, received);
      if (req.method === "GET" && url.pathname === "/") {
        const rows = received
          .map((item) => `<tr><td>${esc(item.at.replace("T", " ").slice(0, 19))}</td><td><b>${esc(item.channel)}</b></td><td>${esc(item.title)}</td><td><details><summary>payload</summary><pre>${esc(JSON.stringify(item.body, null, 2))}</pre></details></td></tr>`)
          .join("");
        return send(
          200,
          `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="5"><title>Lookout sink</title><style>body{font:14px system-ui;margin:24px}table{border-collapse:collapse;width:100%}td{border-top:1px solid #ddd;padding:6px 8px;vertical-align:top}pre{white-space:pre-wrap;max-width:60ch}</style><h1>Lookout sink</h1><p>Alerts and published runs received by this stand-in. The page refreshes every 5 seconds.</p><table>${rows || "<tr><td>Nothing received yet.</td></tr>"}</table>`,
          "text/html; charset=utf-8",
        );
      }
      send(404, { error: "not found" });
    } catch (error) {
      send(500, { error: error instanceof Error ? error.message : String(error) });
    }
  });

  await new Promise<void>((resolve) => server.listen(options.port, "0.0.0.0", resolve));
  console.log(`[sink] listening on http://localhost:${options.port} — data in ${options.dir}`);
}
