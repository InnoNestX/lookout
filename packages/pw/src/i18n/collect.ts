import type { Page } from "@playwright/test";
import type { TextNode } from "./detectors.ts";

const MAX_NODES = 800;
const MAX_DATA_CHARS = 4_000_000;

/**
 * Remembers every string the page receives as JSON while it loads. Text that
 * shows up on screen and also in a response body is data the server sent, not
 * interface copy; the audit treats the two differently.
 */
export function watchData(page: Page): { isData: (text: string) => boolean } {
  let blob = "";
  const keep = (value: unknown): void => {
    if (blob.length > MAX_DATA_CHARS) return;
    if (typeof value === "string") {
      if (value.length >= 3) blob += `\n${value.replace(/\s+/g, " ")}`;
    } else if (Array.isArray(value)) value.forEach(keep);
    else if (value !== null && typeof value === "object") Object.values(value).forEach(keep);
  };
  page.on("response", (response) => {
    if (!/json/i.test(response.headers()["content-type"] ?? "")) return;
    response.json().then(keep, () => undefined);
  });
  // Short labels ("OK", "Run") appear inside longer data strings by chance, so only longer text is matched as a substring.
  return { isData: (text) => (text.length >= 8 ? blob.includes(text) : `${blob}\n`.includes(`\n${text}\n`)) };
}
const OUTLINE_ATTR = "data-lookout-mark";

/**
 * Reads the text a visitor can see: each visible element's own text plus the
 * attributes that are shown or read aloud. Runs inside the page.
 */
export async function collectText(page: Page): Promise<{ lang: string; nodes: TextNode[] }> {
  return page.evaluate((limit) => {
    const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "CODE", "PRE", "TEXTAREA", "IFRAME", "CANVAS"]);
    const ATTRS = ["placeholder", "title", "aria-label", "alt"] as const;
    const clean = (value: string) => value.replace(/\s+/g, " ").trim().slice(0, 200);

    const visible = (element: Element) => {
      const style = getComputedStyle(element);
      if (style.display === "none" || style.visibility !== "visible" || Number(style.opacity) === 0) return false;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const selectorOf = (element: Element) => {
      const parts: string[] = [];
      for (let node: Element | null = element; node && node !== document.body && parts.length < 5; node = node.parentElement) {
        if (node.id && /^[a-zA-Z][\w-]*$/.test(node.id)) {
          parts.unshift(`#${node.id}`);
          break;
        }
        const tag = node.tagName.toLowerCase();
        const same = node.parentElement ? [...node.parentElement.children].filter((child) => child.tagName === node!.tagName) : [];
        parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(node) + 1})` : tag);
      }
      return parts.join(" > ");
    };
    const overflowOf = (element: HTMLElement) => {
      const style = getComputedStyle(element);
      const cuts = style.overflowX !== "visible" && element.scrollWidth > element.clientWidth + 1;
      return { truncated: cuts && style.textOverflow === "ellipsis", clipped: cuts && style.textOverflow !== "ellipsis" && style.overflowX !== "auto" && style.overflowX !== "scroll" };
    };

    const out: { text: string; source: "text" | (typeof ATTRS)[number]; selector: string; truncated: boolean; clipped: boolean }[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT, {
      acceptNode: (node) => (SKIP.has((node as Element).tagName.toUpperCase()) || (node as Element).closest("[data-lookout-ignore]") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    for (let node = walker.nextNode() as HTMLElement | null; node && out.length < limit; node = walker.nextNode() as HTMLElement | null) {
      if (!visible(node)) continue;
      const own = clean([...node.childNodes].filter((child) => child.nodeType === Node.TEXT_NODE).map((child) => child.textContent ?? "").join(" "));
      const selector = own || ATTRS.some((name) => node!.hasAttribute(name)) ? selectorOf(node) : "";
      if (own) out.push({ text: own, source: "text", selector, ...overflowOf(node) });
      for (const name of ATTRS) {
        const value = clean(node.getAttribute(name) ?? "");
        if (value && value !== own) out.push({ text: value, source: name, selector, truncated: false, clipped: false });
      }
    }
    return { lang: document.documentElement.lang ?? "", nodes: out };
  }, MAX_NODES);
}

/** Draws a red outline around the given elements so one screenshot shows every offending string. */
export async function mark(page: Page, selectors: readonly string[]): Promise<void> {
  await page.evaluate(
    ({ list, attr }) => {
      for (const selector of list) {
        try {
          const element = document.querySelector<HTMLElement>(selector);
          if (!element) continue;
          element.setAttribute(attr, "1");
          element.style.outline = "2px solid #ff3355";
          element.style.outlineOffset = "2px";
        } catch {
          /* a selector that no longer matches is simply not marked */
        }
      }
      document.querySelector(`[${attr}]`)?.scrollIntoView({ block: "center" });
    },
    { list: [...new Set(selectors)].slice(0, 12), attr: OUTLINE_ATTR },
  );
}
