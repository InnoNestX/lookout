import type { Target } from "@lookout/pw";
import lyra from "./lyra.ts";

/** Every target this checkout knows. Add yours here; LOOKOUT_TARGET picks one. */
export const targets: Record<string, Target> = { lyra };

export function currentTarget(name = process.env.LOOKOUT_TARGET ?? "lyra"): Target {
  const target = targets[name];
  if (!target) throw new Error(`Unknown target "${name}". Known targets: ${Object.keys(targets).join(", ")}`);
  return target;
}
