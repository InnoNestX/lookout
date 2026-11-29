import type { APIRequestContext, Page } from "@playwright/test";
import type { Shape } from "./shape.ts";

/**
 * A target is the whole description of a system under test: where it lives,
 * how to sign in, which pages and endpoints matter and what "healthy" means
 * for each. Suites are generic and read this; covering a new system means
 * writing one target file, not new test code.
 */
export interface Target {
  name: string;
  baseUrl: string;
  /** Signs a request context in. Runs once per worker; cookies are reused by pages and API calls. */
  signIn?: (request: APIRequestContext) => Promise<void>;
  locales: LocaleSpec[];
  /** Switches the UI language before a page is opened. */
  applyLocale?: (page: Page, locale: LocaleSpec) => Promise<void>;
  pages: PageSpec[];
  /** Scripted paths through the UI that cannot be described as data, e.g. the sign-in form. */
  journeys?: JourneySpec[];
  /** Stateless endpoint checks run with every inspection. */
  health: ApiCheck[];
  /** Multi-step API scenarios; later steps can use values captured by earlier ones. */
  flows: ApiFlow[];
  ignore?: {
    /** Failed requests that are expected (analytics beacons, deliberately missing files). */
    requests?: RegExp[];
    consoleErrors?: RegExp[];
    /** Text that is the same in every language on purpose: brand names, codes, units. */
    text?: RegExp[];
  };
}

export type Script = "latin" | "cjk" | "devanagari" | "arabic" | "cyrillic" | "thai";

export interface LocaleSpec {
  code: string;
  label: string;
  script: Script;
  /** The language the UI was written in; other locales are compared against it. */
  baseline?: boolean;
}

export interface PageSpec {
  id: string;
  title: string;
  path: string;
  group: string;
  /** Selector that must be visible before the page counts as loaded. */
  ready: string;
  /** Text that must be on the page in the baseline locale. */
  expectText?: (string | RegExp)[];
  /** Load-time budget in milliseconds; going over is a finding, not a failure. */
  budgetMs?: number;
  /** Set to false for pages without user-facing copy. */
  i18n?: boolean;
  tags?: string[];
}

export interface JourneySpec {
  id: string;
  title: string;
  group: string;
  /** Runs without the saved sign-in, to exercise the public entry points. */
  anonymous?: boolean;
  /** Background errors this journey causes on purpose, matched against "METHOD /path answered STATUS". */
  expected?: RegExp[];
  tags?: string[];
  run: (page: Page, step: StepFn) => Promise<void>;
}

export type StepFn = <T>(name: string, body: () => Promise<T>) => Promise<T>;

export interface ApiCheck {
  id: string;
  title: string;
  group?: string;
  request: {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    /** Path on the target, or an absolute URL. `{{name}}` is replaced from captured values. */
    path: string;
    query?: Record<string, string>;
    json?: unknown;
    headers?: Record<string, string>;
  };
  expect: {
    status?: number;
    /** Partial match against the JSON body; see shape.ts. */
    json?: Shape;
    maxMs?: number;
  };
  /** Values to keep for later steps: name → dot path into the JSON body. */
  capture?: Record<string, string>;
  tags?: string[];
}

export interface ApiFlow {
  id: string;
  title: string;
  group: string;
  tags?: string[];
  steps: ApiCheck[];
}

/** Identity helper that gives target files type checking and editor completion. */
export function defineTarget(target: Target): Target {
  const ids = [...target.pages, ...(target.journeys ?? []), ...target.health, ...target.flows].map((item) => item.id);
  const repeated = ids.find((id, index) => ids.indexOf(id) !== index);
  if (repeated) throw new Error(`target "${target.name}": id "${repeated}" is used twice`);
  if (target.locales.filter((locale) => locale.baseline).length !== 1) {
    throw new Error(`target "${target.name}": exactly one locale must be marked baseline`);
  }
  return target;
}

export const baselineOf = (target: Target): LocaleSpec => target.locales.find((locale) => locale.baseline) as LocaleSpec;
