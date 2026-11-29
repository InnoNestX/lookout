import type { Finding } from "@lookout/core";
import type { LocaleSpec, Script } from "../target.ts";

/**
 * Language checks over the text a page actually shows. Everything here is a
 * pure function of collected text, so each rule is covered by unit tests and
 * a new rule is one more entry in DETECTORS.
 */
export interface TextNode {
  text: string;
  /** Where the text came from: an element's own text, or an attribute such as placeholder. */
  source: "text" | "placeholder" | "title" | "aria-label" | "alt";
  selector: string;
  /** The box cuts the text off and shows an ellipsis. */
  truncated: boolean;
  /** The box cuts the text off with nothing to show for it. */
  clipped: boolean;
}

export interface AuditContext {
  locale: LocaleSpec;
  baseline: LocaleSpec;
  /** Text seen on the same page in the baseline locale. */
  baselineTexts: ReadonlySet<string>;
  /** Selectors whose text is already cut off in the baseline locale: that is the design, not a translation problem. */
  baselineCut: ReadonlySet<string>;
  /**
   * True when the text came from the server as data (a product name, a log line, a release note)
   * rather than from the UI's own copy. Such text is reported for information, not as a defect.
   */
  isData: (text: string) => boolean;
  /** Text that is identical in every language on purpose. */
  allow: readonly RegExp[];
  pageLang: string;
  route: string;
}

type Detector = (nodes: readonly TextNode[], ctx: AuditContext) => Finding[];

const SCRIPT: Record<Script, RegExp> = {
  latin: /[A-Za-zÀ-ɏḀ-ỿ]/,
  cjk: /[぀-ヿ㐀-䶿一-鿿豈-﫿]/,
  devanagari: /[ऀ-ॿ]/,
  arabic: /[؀-ۿݐ-ݿ]/,
  cyrillic: /[Ѐ-ӿ]/,
  thai: /[฀-๿]/,
};
const scriptCount = (text: string, script: Script) => [...text].filter((char) => SCRIPT[script].test(char)).length;

/** Text that carries no language: numbers, dates, ids, addresses, single symbols. */
const NEUTRAL = [
  /^[\d\s.,:;%+\-–—/()#*×·|<>=~$€£¥₹]+$/,
  /^[\w.+-]+@[\w-]+\.[\w.-]+$/,
  /^(https?:\/\/|\/)[\w./?=&%#:+~-]*$/i,
  /^[A-Z0-9][A-Z0-9_.\-/]{1,}$/,
  /^v?\d+(\.\d+)+/,
  /^[\d.,]+\s?(ms|s|min|h|kb|mb|gb|px|%)$/i,
];
const neutral = (text: string, allow: readonly RegExp[]) => text.length < 2 || NEUTRAL.some((rule) => rule.test(text)) || allow.some((rule) => rule.test(text));
const words = (text: string) => text.split(/\s+/).filter((word) => /\p{L}{2,}/u.test(word)).length;
const where = (ctx: AuditContext) => ({ locale: ctx.locale.code, route: ctx.route });

/**
 * Whether a text is data rather than interface copy. Interfaces often join
 * several data fields into one line ("Jakarta · Nusantara Cellular"), so a
 * line also counts as data when every part of it is data or carries no language.
 */
export function fromData(text: string, ctx: Pick<AuditContext, "isData" | "allow">): boolean {
  if (ctx.isData(text)) return true;
  const parts = text.split(/\s*[·•|/()（）]\s*|,\s+/).map((part) => part.trim()).filter(Boolean);
  const worded = parts.filter((part) => /\p{L}/u.test(part));
  return parts.length > 1 && worded.length > 0 && worded.every((part) => neutral(part, ctx.allow) || ctx.isData(part));
}

/** The switch itself: a page that reads exactly like the baseline was never translated at all. */
export const switchHadNoEffect: Detector = (nodes, ctx) => {
  if (ctx.locale.code === ctx.baseline.code) return [];
  const prose = nodes.filter((node) => !neutral(node.text, ctx.allow) && words(node.text) >= 1 && !fromData(node.text, ctx));
  if (prose.length < 5) return [];
  const same = prose.filter((node) => ctx.baselineTexts.has(node.text)).length;
  if (same / prose.length < 0.9) return [];
  return [{ kind: "switch_failed", severity: "critical", message: `Switching to ${ctx.locale.label} changed nothing: ${same} of ${prose.length} texts are still the ${ctx.baseline.label} ones`, ...where(ctx) }];
};

/**
 * Copy left in the baseline language. Longer text is the stronger signal.
 * Text that arrived as data is listed separately and never fails a page: whether
 * content is localized is an editorial decision, whether the interface is, is not.
 */
export const untranslated: Detector = (nodes, ctx) => {
  if (ctx.locale.code === ctx.baseline.code) return [];
  return nodes
    .filter((node) => ctx.baselineTexts.has(node.text) && !neutral(node.text, ctx.allow) && scriptCount(node.text, ctx.baseline.script) >= 3)
    .map((node): Finding => {
      const data = fromData(node.text, ctx);
      return {
        kind: data ? "content_not_localized" : "untranslated",
        severity: data ? "info" : words(node.text) >= 3 ? "major" : "minor",
        message: data ? `Content is served in ${ctx.baseline.label} only` : `Still in ${ctx.baseline.label}${node.source === "text" ? "" : ` (${node.source})`}`,
        text: node.text,
        selector: node.selector,
        ...where(ctx),
      };
    });
};

/** Characters from a writing system this locale never uses, e.g. Chinese on the English page. */
export const foreignScript: Detector = (nodes, ctx) => {
  const foreign = (Object.keys(SCRIPT) as Script[]).filter((script) => script !== ctx.locale.script && script !== "latin");
  return nodes.flatMap((node) => {
    if (neutral(node.text, ctx.allow)) return [];
    const hit = foreign.find((script) => scriptCount(node.text, script) >= 2);
    return hit ? [{ kind: "foreign_script", severity: "major" as const, message: `${hit} text on the ${ctx.locale.label} page`, text: node.text, selector: node.selector, ...where(ctx) }] : [];
  });
};

/** Things that are never meant to reach a user: message keys, unfilled placeholders, stringified values. */
export const rawKey: Detector = (nodes, ctx) => {
  // A message key is dotted words (home.title, errors.network.timeout). Versions, hosts and file names look similar and are not.
  const rules: [RegExp, string][] = [
    [/^(?!.*\.(com|org|net|io|dev|app|test|ai|cn|co|json|html|js|ts|css|png|jpg|svg|md|txt|log)$)[a-z][a-zA-Z0-9]*(\.[a-zA-Z_][a-zA-Z0-9_]*){1,5}$/, "Untranslated message key"],
    [/\{\{\s*[\w.]+\s*\}\}|\{\d+\}|\{[a-z]\w*\}|%[sd]|\$\{[\w.]+\}/, "Unfilled placeholder"],
    [/\bundefined\b|\bNaN\b|\[object Object\]|\bnull\b(?!\s*\w)/, "A raw value leaked into the UI"],
  ];
  return nodes.flatMap((node) => {
    if (ctx.allow.some((rule) => rule.test(node.text)) || ctx.isData(node.text)) return [];
    const hit = rules.find(([rule]) => rule.test(node.text));
    return hit ? [{ kind: "raw_key", severity: "major" as const, message: hit[1], text: node.text, selector: node.selector, ...where(ctx) }] : [];
  });
};

/** Translations that do not fit their box. Only reported where the baseline fits, so design-intended ellipses are not noise. */
export const overflow: Detector = (nodes, ctx) =>
  nodes
    .filter((node) => ctx.locale.code !== ctx.baseline.code && (node.clipped || node.truncated) && node.source === "text" && !ctx.baselineCut.has(node.selector))
    .map((node): Finding => ({
      kind: node.clipped ? "clipped" : "truncated",
      severity: node.clipped ? "major" : "minor",
      message: node.clipped ? "Text is cut off by its container" : "Text is shortened with an ellipsis",
      text: node.text,
      selector: node.selector,
      ...where(ctx),
    }));

/** Screen readers and browser translation rely on the document language being right. */
export const langAttribute: Detector = (_nodes, ctx) => {
  const declared = ctx.pageLang.toLowerCase().split("-")[0] ?? "";
  if (declared === ctx.locale.code.toLowerCase().split("-")[0]) return [];
  return [{ kind: "lang_attribute", severity: "minor", message: `<html lang> is "${ctx.pageLang || "(empty)"}" on the ${ctx.locale.label} page`, expected: ctx.locale.code, ...where(ctx) }];
};

export const DETECTORS: readonly Detector[] = [untranslated, foreignScript, rawKey, overflow, langAttribute];

/** Runs every rule and merges repeats of the same text into one finding with a count. */
export function audit(nodes: readonly TextNode[], ctx: AuditContext): Finding[] {
  const unswitched = switchHadNoEffect(nodes, ctx);
  // When the switch did nothing, every line would also be "untranslated"; one clear finding is more useful.
  const raw = unswitched.length ? [...unswitched, ...langAttribute(nodes, ctx)] : DETECTORS.flatMap((detect) => detect(nodes, ctx));
  const merged = new Map<string, Finding>();
  const content: Finding[] = [];
  for (const finding of raw) {
    if (finding.kind === "content_not_localized") {
      content.push(finding);
      continue;
    }
    const key = `${finding.kind}|${finding.text ?? finding.message}`;
    const known = merged.get(key);
    if (known) known.count = (known.count ?? 1) + 1;
    else merged.set(key, { ...finding });
  }
  // Content is one line per page however much of it there is: it is context, and must not bury the defects.
  const first = content[0];
  if (first) {
    const samples = [...new Set(content.map((item) => item.text ?? ""))].slice(0, 3).join(" | ");
    merged.set("content", { ...first, selector: undefined, text: samples, count: content.length });
  }
  return [...merged.values()];
}
