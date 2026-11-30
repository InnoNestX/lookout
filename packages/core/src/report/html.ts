import { SUITE_LABEL, sortFindings, type CaseResult, type Finding, type RunResult, type Totals } from "../model.ts";
import { formatDuration, formatWhen } from "../notify/alert.ts";

/**
 * One self-contained HTML report for every suite: no external assets, so it
 * opens from disk, from a static host, or inside a portal iframe. Screenshots
 * are passed in as data URIs keyed by file name.
 */
const esc = (value: unknown) =>
  String(value ?? "").replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char] as string);

const STATUS_LABEL: Record<CaseResult["status"], string> = { passed: "PASS", failed: "FAIL", skipped: "SKIP", flaky: "FLAKY" };

const CSS = `
:root{color-scheme:light dark;--bg:#f6f7fb;--card:#fff;--ink:#141824;--mut:#5b6478;--line:#e2e6f0;--ok:#12805c;--bad:#c62f3d;--warn:#b26a00;--info:#2f5fd0;--chip:#eef1f8}
@media (prefers-color-scheme:dark){:root{--bg:#0b0e1a;--card:#141830;--ink:#eef1fb;--mut:#9aa4c4;--line:#252b4a;--ok:#2bd699;--bad:#ff6b7d;--warn:#ffb648;--info:#7fa8ff;--chip:#1c2242}}
*{box-sizing:border-box}body{margin:0;padding:24px;background:var(--bg);color:var(--ink);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Noto Sans",sans-serif}
main{max-width:1180px;margin:0 auto}h1{margin:0;font-size:24px;letter-spacing:-.01em}h2{margin:28px 0 10px;font-size:16px}
.sub{color:var(--mut);margin:4px 0 18px}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 14px}.card b{display:block;font-size:24px;line-height:1.2}.card>span{color:var(--mut);font-size:12px}
.bar{display:flex;height:8px;border-radius:4px;overflow:hidden;background:var(--chip);margin:14px 0 6px}.bar i{display:block}
.ok{color:var(--ok)}.bad{color:var(--bad)}.warn{color:var(--warn)}.info{color:var(--info)}
.tag{display:inline-block;padding:1px 8px;border-radius:999px;font-size:11px;font-weight:700;letter-spacing:.04em;border:1px solid currentColor}
.chip{display:inline-block;margin:0 6px 4px 0;padding:2px 9px;border-radius:999px;background:var(--chip);font-size:12px}
section.group{background:var(--card);border:1px solid var(--line);border-radius:12px;margin-bottom:12px;overflow:hidden}
section.group>header{display:flex;justify-content:space-between;gap:12px;padding:10px 14px;border-bottom:1px solid var(--line);font-weight:600}
section.group>header span{color:var(--mut);font-weight:500}
details{border-top:1px solid var(--line)}details:first-of-type{border-top:0}
summary{display:grid;grid-template-columns:64px 1fr auto;gap:10px;align-items:center;padding:9px 14px;cursor:pointer;list-style:none}
summary::-webkit-details-marker{display:none}summary small{color:var(--mut);font-variant-numeric:tabular-nums}
.body{padding:4px 14px 14px 88px}.body pre{margin:8px 0;padding:10px;border-radius:8px;background:var(--chip);white-space:pre-wrap;word-break:break-word;font-size:12px}
table{width:100%;border-collapse:collapse;font-size:13px}th,td{padding:6px 8px;border-top:1px solid var(--line);text-align:left;vertical-align:top}
th{color:var(--mut);font-weight:600;border-top:0}td.n{font-variant-numeric:tabular-nums;white-space:nowrap}
.shot{max-width:260px;max-height:160px;border:1px solid var(--line);border-radius:6px;cursor:zoom-in}.shots{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
.cmp{margin-top:10px}.cmp>b{font-size:13px}.cmp .note{color:var(--mut);font-size:12px;margin:2px 0 6px}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:10px;max-width:760px}
.pair figure{margin:0}.pair figcaption{color:var(--mut);font-size:11px;margin-bottom:4px}
.pair img{width:100%;border:1px solid var(--line);border-radius:6px;cursor:zoom-in;display:block}
@media (max-width:560px){.pair{grid-template-columns:1fr}}
.tools{display:flex;gap:8px;flex-wrap:wrap;margin:18px 0 10px}.tools button{font:inherit;padding:5px 12px;border-radius:999px;border:1px solid var(--line);background:var(--card);color:var(--ink);cursor:pointer}
.tools button[aria-pressed=true]{border-color:var(--info);color:var(--info)}
footer{color:var(--mut);font-size:12px;margin-top:24px}
#zoom{position:fixed;inset:0;display:none;align-items:center;justify-content:center;background:rgba(0,0,0,.8);cursor:zoom-out}#zoom img{max-width:94vw;max-height:94vh}
@media (max-width:640px){body{padding:14px}.body{padding-left:14px}summary{grid-template-columns:54px 1fr}summary small{grid-column:2}}
`;

const JS = `
document.querySelectorAll('.tools button').forEach(function(button){button.addEventListener('click',function(){
  var want=button.dataset.show;document.querySelectorAll('.tools button').forEach(function(b){b.setAttribute('aria-pressed',String(b===button))});
  document.querySelectorAll('details[data-status]').forEach(function(d){d.hidden=want!=='all'&&d.dataset.status!==want&&!(want==='findings'&&d.dataset.findings==='1')});
  document.querySelectorAll('section.group').forEach(function(s){s.hidden=!s.querySelector('details:not([hidden])')});
})});
var zoom=document.getElementById('zoom');
document.addEventListener('click',function(e){var t=e.target;if(t.tagName==='IMG'&&(t.classList.contains('shot')||t.closest('.pair'))){zoom.firstElementChild.src=t.src;zoom.style.display='flex'}else if(zoom.contains(t)){zoom.style.display='none'}});
`;

const tone = (status: CaseResult["status"]) => (status === "failed" ? "bad" : status === "passed" ? "ok" : "warn");
const severityTone = (severity: Finding["severity"]) => (severity === "critical" || severity === "major" ? "bad" : severity === "minor" ? "warn" : "info");

function bar(totals: Totals): string {
  const part = (count: number, color: string) => (count > 0 ? `<i style="width:${(count / Math.max(1, totals.total)) * 100}%;background:var(--${color})"></i>` : "");
  return `<div class="bar">${part(totals.passed, "ok")}${part(totals.flaky, "warn")}${part(totals.failed, "bad")}${part(totals.skipped, "info")}</div>`;
}

/** "readyMs: 1251" reads better as "ready 1,251 ms"; names without a unit suffix are shown as they are. */
function metricLabel(name: string, value: number): string {
  const unit = /^(.*?)\s?(Ms|ms|Kb)$/.exec(name);
  const amount = value.toLocaleString("en-US");
  if (!unit) return `${name} ${amount}`;
  const words = (unit[1] as string).replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return `${words} ${amount} ${unit[2] === "Kb" ? "KB" : "ms"}`;
}

function findingsTable(findings: Finding[]): string {
  if (findings.length === 0) return "";
  const rows = sortFindings(findings)
    .map((finding) => {
      return `<tr><td><span class="tag ${severityTone(finding.severity)}">${esc(finding.severity)}</span></td><td>${esc(finding.kind)}</td>` +
        `<td>${esc(finding.message)}${finding.text ? `<br><code>${esc(finding.text)}</code>` : ""}${finding.expected ? `<br><span class="sub">expected: ${esc(finding.expected)}</span>` : ""}</td>` +
        `<td>${esc([finding.locale, finding.route].filter(Boolean).join(" · "))}</td><td class="n">${finding.count && finding.count > 1 ? `× ${finding.count}` : ""}</td></tr>`;
    })
    .join("");
  return `<table><thead><tr><th>Severity</th><th>Kind</th><th>What</th><th>Where</th><th>Seen</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function comparisonBlocks(item: CaseResult, shots: ReadonlyMap<string, string>): string {
  const side = (shot: { label: string; screenshot: string }) => {
    const src = shots.get(shot.screenshot);
    return `<figure><figcaption>${esc(shot.label)}</figcaption>${src ? `<img loading="lazy" alt="${esc(shot.label)}" src="${src}">` : '<div class="note">(screenshot unavailable)</div>'}</figure>`;
  };
  return (item.comparisons ?? [])
    .filter((cmp) => shots.has(cmp.before.screenshot) || shots.has(cmp.after.screenshot))
    .map((cmp) => `<div class="cmp"><b>${esc(cmp.title)}</b>${cmp.note ? `<div class="note">${esc(cmp.note)}</div>` : ""}<div class="pair">${side(cmp.before)}${side(cmp.after)}</div></div>`)
    .join("");
}

function caseBlock(item: CaseResult, shots: ReadonlyMap<string, string>): string {
  const steps = item.steps.length
    ? `<table><thead><tr><th>Step</th><th>Status</th><th>Time</th><th>Detail</th></tr></thead><tbody>${item.steps
        .map((step) => `<tr><td>${esc(step.name)}</td><td class="${step.status === "failed" ? "bad" : step.status === "passed" ? "ok" : "warn"}">${esc(step.status)}</td><td class="n">${step.durationMs} ms</td><td>${esc(step.detail)}</td></tr>`)
        .join("")}</tbody></table>`
    : "";
  const metrics = Object.entries(item.metrics).map(([name, value]) => `<span class="chip">${esc(metricLabel(name, value))}</span>`).join("");
  const comparisons = comparisonBlocks(item, shots);
  // Single screenshots not already shown as part of a comparison pair.
  const paired = new Set((item.comparisons ?? []).flatMap((cmp) => [cmp.before.screenshot, cmp.after.screenshot]));
  const images = [...new Set(item.screenshots)]
    .filter((name) => shots.has(name) && !paired.has(name))
    .map((name) => `<img class="shot" loading="lazy" alt="" src="${shots.get(name)}">`)
    .join("");
  const note = item.findings.length ? ` · ${item.findings.length} finding${item.findings.length === 1 ? "" : "s"}` : "";
  return `<details data-status="${item.status}" data-findings="${item.findings.length ? 1 : 0}"${item.status === "failed" ? " open" : ""}>` +
    `<summary><span class="tag ${tone(item.status)}">${STATUS_LABEL[item.status]}</span><span>${esc(item.title)}<small>${esc(note)}</small></span><small>${formatDuration(item.durationMs)}${item.retries ? ` · ${item.retries} retr${item.retries === 1 ? "y" : "ies"}` : ""}</small></summary>` +
    `<div class="body">${item.error ? `<pre class="bad">${esc(item.error)}</pre>` : ""}${metrics ? `<div>${metrics}</div>` : ""}${steps}${findingsTable(item.findings)}${comparisons}${images ? `<div class="shots">${images}</div>` : ""}</div></details>`;
}

export function renderReport(result: RunResult, screenshots: ReadonlyMap<string, string> = new Map()): string {
  const title = `${SUITE_LABEL[result.suite]} report · ${result.target.name}`;
  const findingTotal = Object.values(result.findingsByKind).reduce((sum, count) => sum + count, 0);
  const cards = [
    [String(result.totals.total), "Cases"],
    [`<span class="ok">${result.totals.passed + result.totals.flaky}</span>`, "Passed"],
    [`<span class="${result.totals.failed ? "bad" : ""}">${result.totals.failed}</span>`, "Failed"],
    [String(result.totals.skipped), "Skipped"],
    [`${result.passRate.toFixed(1)}%`, "Pass rate"],
    [String(findingTotal), "Findings"],
    [formatDuration(result.durationMs), "Duration"],
  ]
    .map(([value, label]) => `<div class="card"><b>${value}</b><span>${label}</span></div>`)
    .join("");
  const kinds = Object.entries(result.findingsByKind)
    .sort((a, b) => b[1] - a[1])
    .map(([kind, count]) => `<span class="chip">${esc(kind)} × ${count}</span>`)
    .join("");
  const groups = result.groups
    .map((group) => {
      const items = result.cases.filter((item) => item.group === group.name);
      return `<section class="group"><header>${esc(group.name)}<span>${group.totals.passed + group.totals.flaky}/${group.totals.total} passed</span></header>${items.map((item) => caseBlock(item, screenshots)).join("")}</section>`;
    })
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · ${esc(result.slug)}</title><style>${CSS}</style></head><body><main>
<h1>${esc(title)} <span class="tag ${result.status === "failed" ? "bad" : "ok"}">${result.status === "failed" ? "FAILED" : "PASSED"}</span></h1>
<p class="sub">Run ${esc(result.slug)} · started ${esc(formatWhen(result.startedAt, result.timezone))} · ${esc(result.target.baseUrl)}</p>
<div class="cards">${cards}</div>${bar(result.totals)}
${kinds ? `<h2>Findings by kind</h2><div>${kinds}</div>` : ""}
<div class="tools"><button data-show="all" aria-pressed="true">All</button><button data-show="failed" aria-pressed="false">Failed</button><button data-show="findings" aria-pressed="false">With findings</button><button data-show="passed" aria-pressed="false">Passed</button></div>
${groups}
<footer>Lookout · Playwright ${esc(result.environment.playwright)} · Node ${esc(result.environment.node)} · ${esc(result.environment.os)}${result.environment.commit ? ` · ${esc(result.environment.commit.slice(0, 7))}` : ""}</footer>
</main><div id="zoom"><img alt=""></div><script>${JS}</script></body></html>`;
}
