// What a change did, in a few plain words: for the voice, which reports it, and for the list of what was done.

import type { PlanChange, ResolvedPlan } from "@plandl/core";
import { roomsOf } from "./house.ts";
import { isObject, pointerKeys } from "./plan.ts";
import type { Json } from "./plan.ts";

/** Of "terrace:Porch:Outside:Covered", which is there with the option Covered, the name is Porch. */
const SPACE = /^(room|terrace|stair|void):([^:]+)/;

/** "MainBedroom" and "Bed-2" as words, and "Living" as the living room it is. */
export function spoken(name: string): string {
  const words = name.replace(/[-_]/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([a-z])(\d)/gi, "$1 $2").toLowerCase();
  return /^(living|dining|utility)( \d+)?$/.test(words) ? words.replace(/^\w+/, "$& room") : words;
}

function find(json: Json, keys: readonly string[]): unknown {
  let at: unknown = json;
  for (const key of keys) at = isObject(at) ? at[key] : undefined;
  return at;
}

export function named(json: Json, keys: readonly string[]): string {
  const key = keys.at(-1)!;
  const object = find(json, keys);
  const [kind, name] = key.split(":") as [string, string | undefined];
  if (SPACE.test(key)) {
    const label = isObject(object) && typeof object.label === "string" ? object.label.toLowerCase() : spoken(name!);
    return kind === "room" || label.includes(kind) ? label : `${label} ${kind}`;
  }
  const between = isObject(object) && Array.isArray(object.between) ? (object.between as string[]) : undefined;
  if (between) {
    if (between.includes("outside")) return kind === "door" ? "front door" : `${kind} to the outside`;
    return `${kind} between ${between.map((space) => spoken(space)).join(" and ")}`;
  }
  return kind.replaceAll("_", " ").replace(/^tv/, "TV");
}

/** " in kitchen" for something in a room; "" for what is not. */
export function roomName(json: Json, keys: readonly string[]): string {
  return SPACE.test(keys.at(-2) ?? "") ? ` in the ${named(json, keys.slice(0, -1))}` : "";
}

export function metresOf(length: number): string {
  return String(Math.round(length / 100) / 10);
}

/** "3.9 by 2.9 metres" for a room of the plan. */
export function sizeOf(plan: ResolvedPlan | undefined, name: string): string | undefined {
  const room = roomsOf(plan).find((one) => one.name === name);
  if (!room?.innerDimensions) return undefined;
  const [width, depth] = room.innerDimensions;
  return `${metresOf(width)} by ${metresOf(depth)} metres`;
}

/** Options that were picked and left out: "switched on covered terrace". */
export function optionWords(switched: readonly (readonly [option: string, on: boolean])[]): string[] {
  return [true, false].flatMap((on) => {
    const options = switched.filter((one) => one[1] === on).map(([option]) => spoken(option));
    return options.length > 0 ? [`switched ${on ? "on" : "off"} ${list(options)}`] : [];
  });
}

/** The options a group picks by default, where it says so. */
function defaultsOf(json: Json, keys: readonly string[]): string[] {
  const group = find(json, keys);
  const picked = isObject(group) ? group.default : undefined;
  return (Array.isArray(picked) ? picked : [picked]).filter((one) => typeof one === "string");
}

export function list(items: readonly string[]): string {
  return items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/**
 * The changes as short sentences: "Added kitchen, 3.9 by 2.9 metres, with window and sink". Objects inside a space
 * that was itself added are told with it.
 */
export function describeChanges(changes: readonly PlanChange[], before: Json, after: Json, plan: ResolvedPlan | undefined, planBefore?: ResolvedPlan): string[] {
  const told: string[] = [];
  const home = (json: Json): string | undefined => Object.keys(json).find((key) => key.startsWith("plan:") && isObject((json[key] as Json | undefined)?.apartment));
  const [was, is] = [home(before), home(after)];
  if (is && !was) told.push("made it an apartment in a building: no land and no roof");
  else if (was && !is && was in after) told.push("made it a house");
  else if (is && planBefore?.apartment && plan?.apartment && planBefore.apartment.level !== plan.apartment.level) told.push(`the apartment is ${plan.apartment.level === 0 ? "at the street" : `${plan.apartment.level} storeys above the street`}`);
  const objects = changes.map((change) => ({ ...change, keys: pointerKeys(change.pointer) })).flatMap((one) => {
    // A new house is told by its rooms, not as one thing.
    const house = one.change === "added" && one.keys.length === 1 && one.keys[0]!.startsWith("plan:") ? find(after, one.keys) as Json : {};
    return [one, ...Object.keys(house).filter((key) => isObject(house[key])).map((key) => ({ ...one, keys: [...one.keys, key], fields: undefined }))];
  });
  const newHouse = objects.some(({ change, keys }) => change === "added" && keys.at(-1)!.startsWith("plan:"));
  for (const { change, keys, fields } of objects) {
    const key = keys.at(-1)!;
    if (key === "apartment") continue;
    // The app puts a new house on the land by itself.
    if (newHouse && /^(building|path):/.test(key)) continue;
    if (key.startsWith("group:")) {
      const [was, now] = [defaultsOf(before, keys), defaultsOf(after, keys)];
      told.push(...optionWords([...now.filter((one) => !was.includes(one)).map((one) => [one, true] as const), ...was.filter((one) => !now.includes(one)).map((one) => [one, false] as const)]));
      continue;
    }
    if (/^(grid|gridline|default|plan|plot|version|storey)(:|$)/.test(key)) {
      if (key.startsWith("storey:")) told.push(`${change} ${spoken(key.slice("storey:".length))} storey`);
      continue;
    }
    const parent = keys.at(-2) ?? "";
    const source = change === "removed" ? before : after;
    const space = SPACE.exec(key);
    if (space) {
      if (change === "changed" && fields?.every((field) => field === "x" || field === "y")) continue;
      const size = change === "removed" ? undefined : sizeOf(plan, space[2]!);
      const inside = change === "added" ? Object.keys((find(after, keys) as Json | undefined) ?? {}).filter((child) => isObject(find(after, [...keys, child]))) : [];
      const holds = inside.length > 0 ? ` with ${list([...new Set(inside.map((child) => named(after, [...keys, child])))])}` : "";
      told.push(`${change} ${named(source, keys)}${size ? `, ${size}` : ""}${holds}`);
      continue;
    }
    // Told with its room, when the room is new too.
    if (change === "added" && objects.some((other) => other.change === "added" && other.keys.join("/") === keys.slice(0, -1).join("/"))) continue;
    const where = SPACE.exec(parent) ? ` in ${named(source, keys.slice(0, -1))}` : "";
    const moved = change === "changed" && fields?.some((field) => ["wall", "offset", "padding", "side", "at"].includes(field)) ? "moved" : change;
    told.push(`${moved} ${named(source, keys)}${where}`);
  }
  // A line of the grid that moved: the rooms it made larger or smaller.
  for (const room of roomsOf(plan)) {
    const was = roomsOf(planBefore).find((one) => one.name === room.name);
    if (!was || Math.abs(was.area - room.area) < 1e4) continue;
    told.push(`${spoken(room.name)} is ${room.area > was.area ? "larger" : "smaller"}, now ${sizeOf(plan, room.name) ?? `${Math.round(room.area / 1e6)} square metres`}`);
  }
  return [...new Set(told)];
}

/** The rooms and their sizes, one line each, as the model reads them. */
export function roomLines(plan: ResolvedPlan | undefined): string {
  if (!plan) return "(no rooms yet)";
  return roomsOf(plan)
    .map((room) => `${room.name}${room.storey ? ` [${room.storey}]` : ""}: ${room.innerDimensions ? `${room.innerDimensions.join("x")}mm inside` : "not a rectangle"}, ${(room.area / 1e6).toFixed(1)}m2`)
    .join("\n");
}
