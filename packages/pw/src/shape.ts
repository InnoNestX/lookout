/**
 * Partial JSON matching for API expectations. A shape is the part of the
 * response you care about: literals must be equal, objects are matched key by
 * key (extra keys are fine), and `is.*` matchers cover everything that is not
 * a fixed value. Pure functions, so they are unit-tested without a network.
 */
export type Matcher = { readonly __matcher: string; test(value: unknown): boolean };
export type Shape = string | number | boolean | null | RegExp | Matcher | Shape[] | { [key: string]: Shape };

const matcher = (name: string, test: (value: unknown) => boolean): Matcher => ({ __matcher: name, test });

export const is = {
  string: matcher("a string", (value) => typeof value === "string"),
  nonEmptyString: matcher("a non-empty string", (value) => typeof value === "string" && value.length > 0),
  number: matcher("a number", (value) => typeof value === "number" && Number.isFinite(value)),
  boolean: matcher("a boolean", (value) => typeof value === "boolean"),
  /** Numbers that travel as strings, e.g. "158.00". */
  numeric: matcher("a numeric value", (value) => (typeof value === "number" || typeof value === "string") && value !== "" && Number.isFinite(Number(value))),
  isoDate: matcher("an ISO date", (value) => typeof value === "string" && !Number.isNaN(Date.parse(value))),
  gte: (min: number) => matcher(`>= ${min}`, (value) => Number(value) >= min),
  lte: (max: number) => matcher(`<= ${max}`, (value) => Number(value) <= max),
  oneOf: (...options: unknown[]) => matcher(`one of ${JSON.stringify(options)}`, (value) => options.includes(value)),
  /** An array with at least `min` items, each matching `item` when given. */
  array: (min = 0, item?: Shape) =>
    matcher(`an array of at least ${min}`, (value) => Array.isArray(value) && value.length >= min && (item === undefined || value.every((entry) => mismatches(entry, item).length === 0))),
};

const isMatcher = (value: unknown): value is Matcher => typeof value === "object" && value !== null && "__matcher" in value;
const show = (value: unknown) => {
  const text = JSON.stringify(value);
  return text === undefined ? String(value) : text.length > 80 ? `${text.slice(0, 77)}…` : text;
};

/** Every way `actual` differs from `shape`, as readable lines. Empty means it matches. */
export function mismatches(actual: unknown, shape: Shape, at = "$"): string[] {
  if (isMatcher(shape)) return shape.test(actual) ? [] : [`${at}: expected ${shape.__matcher}, got ${show(actual)}`];
  if (shape instanceof RegExp) return typeof actual === "string" && shape.test(actual) ? [] : [`${at}: expected to match ${shape}, got ${show(actual)}`];
  if (Array.isArray(shape)) {
    if (!Array.isArray(actual)) return [`${at}: expected an array, got ${show(actual)}`];
    return shape.flatMap((item, index) => mismatches(actual[index], item, `${at}[${index}]`));
  }
  if (shape !== null && typeof shape === "object") {
    if (actual === null || typeof actual !== "object") return [`${at}: expected an object, got ${show(actual)}`];
    return Object.entries(shape).flatMap(([key, value]) => mismatches((actual as Record<string, unknown>)[key], value, `${at}.${key}`));
  }
  return Object.is(actual, shape) ? [] : [`${at}: expected ${show(shape)}, got ${show(actual)}`];
}

/** Reads `a.b[0].c` from a value; undefined when any part is missing. */
export function pick(value: unknown, path: string): unknown {
  return path
    .replace(/\[(\d+)\]/g, ".$1")
    .split(".")
    .filter(Boolean)
    .reduce<unknown>((current, key) => (current !== null && typeof current === "object" ? (current as Record<string, unknown>)[key] : undefined), value);
}

/** Replaces `{{name}}` in every string of a value. Unknown names are left in place so the failure is visible. */
export function fill<T>(value: T, bag: Readonly<Record<string, unknown>>): T {
  if (typeof value === "string") {
    return value.replace(/\{\{(\w+)\}\}/g, (whole, name: string) => (name in bag ? String(bag[name]) : whole)) as T;
  }
  if (Array.isArray(value)) return value.map((item) => fill(item, bag)) as T;
  if (value !== null && typeof value === "object" && !(value instanceof RegExp) && !isMatcher(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fill(item, bag)])) as T;
  }
  return value;
}
