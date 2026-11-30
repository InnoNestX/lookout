import { SUITE_LABEL, type CaseResult, type RunResult } from "../model.ts";
import { formatWhen } from "../notify/alert.ts";

/**
 * A Playwright-style HTML test report, rendered from Lookout's own result
 * model. It mirrors the layout of the Playwright HTML reporter — a counts bar,
 * status filters, and expandable test rows with their steps and error — so the
 * portal's "Playwright report" tab looks familiar, while staying one
 * self-contained file (no trace server, no external assets).
 */
const esc = (value: unknown) =>
  String(value ?? "").replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char] as string);

const MARK: Record<CaseResult["status"], string> = { passed: "✓", failed: "✕", flaky: "!", skipped: "–" };
const ms = (value: number) => (value >= 1000 ? `${(value / 1000).toFixed(1)}s` : `${Math.round(value)}ms`);

const CSS = `
:root{color-scheme:light dark;--bg:#fff;--fg:#24292f;--mut:#6a737d;--line:#e1e4e8;--chip:#f3f4f6;--ok:#137333;--okbg:#e6f4ea;--bad:#c5221f;--badbg:#fce8e6;--warn:#a26a00;--warnbg:#fef7e0;--accent:#2563eb}
@media (prefers-color-scheme:dark){:root{--bg:#0d1117;--fg:#e6edf3;--mut:#8b949e;--line:#30363d;--chip:#161b22;--ok:#3fb950;--okbg:#12261a;--bad:#f85149;--badbg:#2b1413;--warn:#d29922;--warnbg:#272115;--accent:#58a6ff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Noto Sans",sans-serif}
.wrap{max-width:1100px;margin:0 auto;padding:20px}
h1{font-size:18px;margin:0 0 2px}.meta{color:var(--mut);font-size:12px;margin-bottom:16px}
.stats{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:14px}
.stat{display:flex;align-items:center;gap:6px;padding:6px 12px;border:1px solid var(--line);border-radius:8px;background:var(--chip);font-weight:600}
.stat small{color:var(--mut);font-weight:500}
.filters{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:12px}
.filters input{flex:1;min-width:180px;height:30px;padding:0 10px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg);font:inherit}
.filters button{font:inherit;padding:4px 11px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg);cursor:pointer}
.filters button[aria-pressed=true]{border-color:var(--accent);color:var(--accent);font-weight:600}
.file{margin:16px 0 6px;color:var(--mut);font-size:12px;font-weight:600}
.row{border:1px solid var(--line);border-radius:8px;margin-bottom:6px;overflow:hidden}
.row>summary{display:flex;align-items:center;gap:10px;padding:9px 12px;cursor:pointer;list-style:none}
.row>summary::-webkit-details-marker{display:none}
.m{width:18px;height:18px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:12px;font-weight:700;flex:0 0 auto;color:#fff}
.passed .m{background:var(--ok)}.failed .m{background:var(--bad)}.flaky .m{background:var(--warn)}.skipped .m{background:var(--mut)}
.title{flex:1;font-weight:500}.title .proj{color:var(--mut);font-weight:400;margin-left:8px;font-size:12px}
.dur{color:var(--mut);font-variant-numeric:tabular-nums}
.retry{color:var(--warn);font-size:11px}
.detail{padding:4px 12px 12px 40px;border-top:1px solid var(--line);background:var(--chip)}
.steps{list-style:none;margin:8px 0;padding:0}
.steps li{display:flex;gap:8px;padding:3px 0;align-items:baseline}
.steps .sm{font-weight:700;width:12px;flex:0 0 auto}.steps .pass{color:var(--ok)}.steps .fail{color:var(--bad)}.steps .skip{color:var(--mut)}
.steps .sd{color:var(--mut);font-variant-numeric:tabular-nums;margin-left:auto}
.steps .note{color:var(--mut)}
.err{margin:8px 0 0;padding:10px;border-radius:6px;background:var(--badbg);color:var(--bad);white-space:pre-wrap;word-break:break-word;font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace}
.att{margin-top:8px;color:var(--mut);font-size:12px}
.empty{color:var(--mut);padding:20px 0}
`;

const JS = `
var q=document.getElementById('q');var want='all';
function apply(){var text=q.value.trim().toLowerCase();
  document.querySelectorAll('.row').forEach(function(r){
    var okStatus=want==='all'||r.dataset.status===want;
    var okText=!text||r.dataset.search.indexOf(text)>=0;
    r.hidden=!(okStatus&&okText);});
  document.querySelectorAll('.file').forEach(function(f){var n=f.nextElementSibling,any=false;
    while(n&&n.classList.contains('row')){if(!n.hidden)any=true;n=n.nextElementSibling;}f.hidden=!any;});}
document.querySelectorAll('.filters button').forEach(function(b){b.addEventListener('click',function(){
  want=b.dataset.show;document.querySelectorAll('.filters button').forEach(function(x){x.setAttribute('aria-pressed',String(x===b));});apply();});});
q.addEventListener('input',apply);
`;

function stepTree(item: CaseResult): string {
  if (item.steps.length === 0) return "";
  const rows = item.steps
    .map((step) => {
      const cls = step.status === "failed" ? "fail" : step.status === "skipped" ? "skip" : "pass";
      const mark = step.status === "failed" ? "✕" : step.status === "skipped" ? "–" : "✓";
      return `<li><span class="sm ${cls}">${mark}</span><span>${esc(step.name)}${step.detail ? ` <span class="note">— ${esc(step.detail)}</span>` : ""}</span><span class="sd">${ms(step.durationMs)}</span></li>`;
    })
    .join("");
  return `<ul class="steps">${rows}</ul>`;
}

function rowBlock(item: CaseResult): string {
  const search = `${item.title} ${item.group} ${item.tags.join(" ")}`.toLowerCase();
  const attachments = [...new Set(item.screenshots), ...(item.comparisons ?? []).flatMap((cmp) => [cmp.before.screenshot, cmp.after.screenshot])];
  const atts = attachments.length ? `<div class="att">${attachments.length} attachment${attachments.length === 1 ? "" : "s"} · see the report tab for screenshots</div>` : "";
  return `<details class="row ${item.status}" data-status="${item.status}" data-search="${esc(search)}"${item.status === "failed" ? " open" : ""}>` +
    `<summary><span class="m">${MARK[item.status]}</span><span class="title">${esc(item.title)}<span class="proj">${esc(item.group)}</span>${item.retries ? `<span class="retry"> · retry ${item.retries}</span>` : ""}</span><span class="dur">${ms(item.durationMs)}</span></summary>` +
    `<div class="detail">${item.error ? `<div class="err">${esc(item.error)}</div>` : ""}${stepTree(item)}${atts}</div></details>`;
}

export function renderPlaywrightReport(result: RunResult): string {
  const t = result.totals;
  const stat = (label: string, value: number, cls = "") => `<span class="stat ${cls}">${value}<small>${label}</small></span>`;
  const stats = [
    stat("total", t.total),
    stat("passed", t.passed, "ok"),
    t.failed ? stat("failed", t.failed, "bad") : "",
    t.flaky ? stat("flaky", t.flaky, "warn") : "",
    t.skipped ? stat("skipped", t.skipped) : "",
    `<span class="stat">${ms(result.durationMs)}<small>duration</small></span>`,
  ].join("");
  // Group by case group, like the reporter groups by spec file.
  const groups = result.groups.map((g) => g.name);
  const byGroup = groups
    .map((name) => {
      const items = result.cases.filter((item) => item.group === name);
      return `<div class="file">${esc(result.suite)}.spec.ts › ${esc(name)}</div>${items.map(rowBlock).join("")}`;
    })
    .join("");
  const title = `${SUITE_LABEL[result.suite]} · ${esc(result.target.name)}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Playwright report · ${esc(result.slug)}</title><style>${CSS}</style></head><body><div class="wrap">
<h1>Playwright report — ${title}</h1>
<div class="meta">Run ${esc(result.slug)} · ${esc(formatWhen(result.startedAt, result.timezone))} · Playwright ${esc(result.environment.playwright)} · ${esc(result.environment.os)}</div>
<div class="stats">${stats}</div>
<div class="filters"><input id="q" type="search" placeholder="Filter tests" aria-label="Filter tests"><button data-show="all" aria-pressed="true">All</button><button data-show="passed" aria-pressed="false">Passed</button><button data-show="failed" aria-pressed="false">Failed</button><button data-show="flaky" aria-pressed="false">Flaky</button><button data-show="skipped" aria-pressed="false">Skipped</button></div>
${byGroup || '<div class="empty">No tests in this run.</div>'}
</div><script>${JS}</script></body></html>`;
}
