// The builder's two tools for ready-made houses: the search, and putting a house on the land or turning the one there.
// What is said of it is what came of it, not what was asked.

import { list, named, optionWords, spoken } from "./describe.ts";
import { housesOf } from "./house.ts";
import { houseInWords, inThisLanguage } from "./houses.ts";
import type { Houses, Land } from "./houses.ts";
import { placeHouse, SIDES } from "./place.ts";
import type { Placement, Wishes } from "./place.ts";
import { isObject, pointerKeys } from "./plan.ts";
import type { Json, PlanStore } from "./plan.ts";
import type { Side } from "./turn.ts";

export interface Found {
  text: string;
  /** What was looked for and the best that was found, to go on with in the next words. */
  best: string | undefined;
}

export function findHouses(args: Json, houses: Houses, store: PlanStore): Found {
  const bounds = store.plan?.plot?.bounds;
  const land: Land | undefined = bounds && [(bounds.maxX - bounds.minX) / 1000, (bounds.maxY - bounds.minY) / 1000];
  const text = houses.search(args, land);
  const best = text.split(/\nBEST.*\n/)[1];
  return { text, best: best && `find_houses ${JSON.stringify(args)}\n${best}` };
}

export type Placed = { ok: true; text: string; done: string[] } | { ok: false; text: string; failed: string };

const wrong = (text: string): Placed => ({ ok: false, text: `Nothing was done. ${text}`, failed: text });
const isSide = (value: unknown): value is Side => SIDES.includes(value as Side);

/** Carries out place_house. The plan is changed in the step being done, so all of it is undone together. */
export function placeAsAsked(args: Json, houses: Houses, store: PlanStore): Placed {
  const id = typeof args.id === "string" && args.id !== "" ? args.id : undefined;
  const house = id === undefined ? undefined : houses.get(id);
  if (id !== undefined && !house) return wrong(`There is no house ${id}: take an id that find_houses gave.`);
  const { turn, mirror, front, living, options } = args;
  if (turn !== undefined && (typeof turn !== "number" || turn % 90 !== 0)) return wrong("A house is turned by 90, 180 or 270 degrees.");
  const wishes: Wishes = {
    // Models fill in what they were not asked for: "no turn" with a new house is no wish.
    ...(typeof turn === "number" && (turn !== 0 || !house) ? { quarters: (((turn / 90) % 4) + 4) % 4 } : {}),
    ...(mirror === true ? { mirror } : {}),
    ...(isSide(front) || front === "street" ? { front } : {}),
    ...(isSide(living) || living === "sun" ? { living } : {}),
    ...(isObject(options) ? { options: Object.fromEntries(Object.entries(options).filter((one): one is [string, boolean] => typeof one[1] === "boolean")) } : {})
  };
  if (!house && !wishes.quarters && !wishes.mirror && !wishes.front && !wishes.living && Object.keys(wishes.options ?? {}).length === 0) return wrong("Give an id, or what to change in the house that is there.");
  const before = store.plan;
  const stood = before !== undefined && housesOf(before).some(({ plan }) => plan.rooms.length > 0);
  const result = placeHouse(store.json, before, wishes, house && inThisLanguage(house.plandl));
  if (!result.ok) return wrong(result.why);
  const { street, front: door } = result;
  const same = !house && !result.turn.quarters && !result.turn.mirror && result.switched.length === 0;
  if (!same) store.put(result);

  const done: string[] = [];
  if (house) done.push(`${stood ? "replaced the house with" : "placed"} ${houseInWords(house)}`);
  else done.push(...turnWords(result));
  done.push(...optionWords(result.switched), ...faces(result, wishes, house !== undefined));
  if (same && done.length === 0) done.push("the house already stands that way");
  if (result.land) done.push(`made the land ${result.land.map((length) => length / 1000).join(" by ")} metres, which the house needs`);
  if (result.pathless) done.push("there is no room on the land for a path to its door");
  if (result.lost.length > 0) done.push(`left out ${list([...new Set(result.lost.map((pointer) => pieceName(result.json, pointer)))])}, which could not be turned with the house`);
  const about = [
    door ? `front door: ${door}${street ? `, street: ${street}` : ""}` : "",
    result.living.length > 0 ? `living room looks: ${result.living.join(", ")}` : "",
    result.options.length > 0 ? `options: ${result.options.map(([option, on]) => `${option} ${on ? "on" : "off"}`).join(", ")}` : ""
  ].filter(Boolean);
  return { ok: true, text: `${same ? "Nothing to change" : "Done"}: ${done.join("; ")}.\n${about.join("; ")}`, done };
}

function turnWords({ turn: { quarters, mirror } }: Placement): string[] {
  const turned = ["", "turned the house a quarter clockwise", "turned the house half round", "turned the house a quarter anticlockwise"][quarters]!;
  return mirror && turned ? [`mirrored the house and ${turned.replace(" the house", " it")}`] : [mirror ? "mirrored the house" : turned].filter(Boolean);
}

const at = (side: Side): string => (side === "top" || side === "bottom" ? `at the ${side}` : `on the ${side}`);

/** Where the front door and the living room are now, where that was asked for or is not as one expects. */
function faces({ front, street, living, turn }: Placement, wishes: Wishes, isNew: boolean): string[] {
  const told: string[] = [];
  const wanted = wishes.front === "street" ? street : (wishes.front ?? (isNew ? street : undefined));
  const moved = turn.quarters !== 0 || turn.mirror;
  // Where the living room was to look somewhere, that can be the reason as well as the land.
  if (front && wanted && front !== wanted) told.push(`its front door is ${at(front)}, not ${wanted === street ? "towards the street" : at(wanted)}${wishes.living ? "" : ": that way it does not stand on this land as well"}`);
  else if (front && (wishes.front || (!isNew && moved))) told.push(front === street ? "its front door is towards the street" : `its front door is ${at(front)}`);
  const [most] = living;
  if (wishes.living && most) told.push(`its living room looks ${most === "top" || most === "bottom" ? `to the ${most}` : most}`);
  return told;
}

function pieceName(json: Json, pointer: string): string {
  const keys = pointerKeys(pointer);
  const space = keys.at(-2);
  return `${spoken(keys.at(-1)!.split(":")[0]!)}${space?.includes(":") ? ` in the ${named(json, keys.slice(0, -1))}` : ""}`;
}
