// The options of a plan's file. What is drawn is what its groups pick by default, so an option is switched there.

import { formatPlan, optionSetup, parsePlan } from "@plandl/core";
import type { OptionSetup } from "@plandl/core";
import type { Json } from "./plan.ts";

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

/** The groups and options of a file with one plan in it. */
export function optionsOf(json: Json): OptionSetup {
  return optionSetup(parsePlan(formatPlan(json)).document);
}

export const pickedIn = (setup: OptionSetup): string[] => setup.groups.flatMap(({ defaults }) => defaults);

/** A plan with its groups written so that these options are picked. A group stands in the plan or in one of its storeys. */
export function picking(plan: Json, setup: OptionSetup, picked: readonly string[]): Json {
  const next = { ...plan };
  for (const { name, pick, options, defaults } of setup.groups) {
    const now = options.filter((option) => picked.includes(option));
    if (name === undefined || now.join() === defaults.join()) continue;
    const key = `group:${name}`;
    const storey = Object.keys(next).find((one) => one.startsWith("storey:") && isObject(next[one]) && key in (next[one] as Json));
    const inside = storey === undefined ? next : { ...(next[storey] as Json) };
    if (storey !== undefined) next[storey] = inside;
    inside[key] = { ...(isObject(inside[key]) ? inside[key] : {}), default: pick === "ONE" ? now[0] : now };
  }
  return next;
}

/** Writes a plan's groups, wherever they stand, as another version of it has them. */
export function takeGroups(plan: Json, from: Json): void {
  for (const key of Object.keys(plan)) if (key.startsWith("group:") && !(key in from)) delete plan[key];
  for (const [key, value] of Object.entries(from)) {
    if (key.startsWith("group:")) plan[key] = structuredClone(value);
    else if (key.startsWith("storey:") && isObject(value) && isObject(plan[key])) takeGroups(plan[key], value);
  }
}

/** Whether an object is there with these options picked: "terrace:Porch:Outside:Covered" needs Covered. */
export function isThere(key: string, picked: readonly string[]): boolean {
  return key.split(":").slice(2).every((option, index) => index % 2 === 0 || picked.includes(option));
}

/**
 * Whether spaces come and go with an option. The walls of those beside them are measured from elsewhere without them:
 * they are merged, or the corner between them is another.
 */
export function wallsVary(plan: Json): boolean {
  return Object.entries(plan).some(([key, value]) => isObject(value) && (key.startsWith("storey:") ? wallsVary(value) : /^(room|terrace|stair|void):[^:]*:/.test(key)));
}
