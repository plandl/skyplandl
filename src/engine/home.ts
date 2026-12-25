// Where a door or an opening is written. One "between" two rooms stands beside them in the file, and PlanDL puts it in
// the wall they share. One at an offset is on the wall of a room, and is written in that room.

import { isObject } from "./plan.ts";
import type { Json } from "./plan.ts";

const SPACE = /^(room|terrace|stair|void):/;
const read = (json: Json, keys: readonly string[]): unknown => keys.reduce<unknown>((at, key) => (isObject(at) ? at[key] : undefined), json);

/**
 * The keys an opening beside the rooms gets once it is on a wall of one of them: in that room, under its own name or the
 * next free one. A stair from the storey below and a room written once for each option do not take it in: it stays.
 */
export function homeOf(json: Json, keys: readonly string[], room: string): string[] {
  const inside = keys.slice(0, -1);
  const around = read(json, inside);
  const space = isObject(around) ? Object.keys(around).find((key) => SPACE.test(key) && key.split(":").length === 2 && key.split(":")[1] === room) : undefined;
  if (space === undefined) return [...keys];
  const taken = (around as Json)[space] as Json;
  const [kind, name, ...options] = keys.at(-1)!.split(":") as [string, string, ...string[]];
  let own = keys.at(-1)!;
  for (let next = 2; own in taken; next += 1) own = [kind, `${name}-${next}`, ...options].join(":");
  return [...inside, space, own];
}

/** Where an opening is now that is no longer under its keys: it went into a room when it was moved, or came back out. */
export function movedHome(json: Json, keys: readonly string[]): string[] | undefined {
  const own = keys.at(-1)!;
  if (!/^(door|opening):/.test(own)) return undefined;
  const inside = keys.slice(0, SPACE.test(keys.at(-2) ?? "") ? -2 : -1);
  const around = read(json, inside);
  if (!isObject(around)) return undefined;
  const found = [...(own in around ? [[...inside, own]] : []), ...Object.entries(around).flatMap(([key, value]) => (SPACE.test(key) && isObject(value) && own in value ? [[...inside, key, own]] : []))];
  return found.length === 1 ? found[0] : undefined;
}
