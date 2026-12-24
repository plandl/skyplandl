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

/** The groups of a plan written so that these options are picked: only those that change. */
export function groupsPicking(plan: Json, setup: OptionSetup, picked: readonly string[]): Json {
  const groups: Json = {};
  for (const { name, pick, options, defaults } of setup.groups) {
    const now = options.filter((option) => picked.includes(option));
    if (name === undefined || now.join() === defaults.join()) continue;
    const old = plan[`group:${name}`];
    groups[`group:${name}`] = { ...(isObject(old) ? old : {}), default: pick === "ONE" ? now[0] : now };
  }
  return groups;
}

/** Whether an object is there with these options picked: "terrace:Porch:Outside:Covered" needs Covered. */
export function isThere(key: string, picked: readonly string[]): boolean {
  return key.split(":").slice(2).every((option, index) => index % 2 === 0 || picked.includes(option));
}

/**
 * Whether spaces that come and go with an option are merged with others. The walls of those are then measured from
 * elsewhere with it and without it.
 */
export function wallsVary(plan: Json): boolean {
  const spaces: [string, Json][] = [];
  const look = (inside: Json): void => {
    for (const entry of Object.entries(inside)) {
      if (!isObject(entry[1])) continue;
      if (/^(room|terrace|stair|void):/.test(entry[0])) spaces.push(entry as [string, Json]);
      else if (entry[0].startsWith("storey:")) look(entry[1]);
    }
  };
  look(plan);
  const coming = new Set(spaces.map(([key]) => key.split(":")).filter((parts) => parts.length > 2).map(([, name]) => name));
  return spaces.some(([key, { merge }]) => Array.isArray(merge) && merge.length > 0 && (coming.has(key.split(":")[1]) || merge.some((name) => coming.has(name))));
}
