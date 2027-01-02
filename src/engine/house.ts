// The land and the houses on it. A plot's file has the plot and, beside it, the plans its buildings are built to; a
// plan alone has neither. This is where the rest of the engine asks for rooms without minding which it is.

import { BASE_VERSION, SPEC_VERSION } from "@plandl/core";
import type { ResolvedPlacement, ResolvedPlan, ResolvedRoom } from "@plandl/core";
import type { Json } from "./plan.ts";
import type { Side } from "./turn.ts";

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

export interface House {
  /** The building's name on the plot; undefined for a plan alone. */
  name: string | undefined;
  /** The plan as it stands, turned and mirrored with its building. */
  plan: ResolvedPlan;
  /** Where its (0, 0) is on the plot, mm. */
  offset: { x: number; y: number };
  placement?: ResolvedPlacement;
}

/** The houses, the largest first; carports and pools, which have no plan of their own in the file, are left out. */
export function housesOf(plan: ResolvedPlan): House[] {
  if (!plan.plot) return [{ name: undefined, plan, offset: { x: 0, y: 0 } }];
  return (plan.plans ?? [])
    .filter(({ hash }) => hash !== "")
    .map((placement) => ({ name: placement.name, plan: placement.plan, offset: placement.offset, placement }))
    .sort((a, b) => b.placement.area - a.placement.area);
}

export function roomsOf(plan: ResolvedPlan | undefined): ResolvedRoom[] {
  return plan ? housesOf(plan).flatMap((house) => house.plan.rooms) : [];
}

/** Whether a plan is an apartment: one home in a building of many, with a corridor at its door and the city outside its windows. */
export const isApartment = (plan: ResolvedPlan | undefined): boolean => plan?.apartment !== undefined;
/** What the home is called in what is said of it. */
export const homeWord = (plan: ResolvedPlan | undefined): "apartment" | "house" => (isApartment(plan) ? "apartment" : "house");

/** The land a new plan starts from: a street in front, neighbours on the other sides, and a gate in the middle. */
export const EMPTY_PLOT: Json = {
  version: "1.0",
  "plot:Plot": {
    points: [[0, 0], [20000, 0], [20000, 24000], [0, 24000]],
    beyond: "neighbour",
    "fence:1": { edge: 1, type: "open", beyond: "road" },
    "gate:Front": { edge: 1, offset: 9400, width: 1200 }
  }
};

export const plotKey = (json: Json): string | undefined => Object.keys(json).find((key) => key.startsWith("plot:"));
export const planKeys = (json: Json): string[] => Object.keys(json).filter((key) => key.startsWith("plan:"));

const PLOT_KINDS = /^(building|carport|pool|fence|gate|path|tree|bush|flowers)(:|$)/;
const GARDEN_KINDS = /^(barbecue|lounger|table|bench)(:|$)/;
const PLOT_FIELDS = new Set(["points", "beyond", "north", "fence"]);

/** A patch without the "plan:…" or "plot:…" around it, put where its objects belong. */
export function wrap(patch: Json, json: Json): Json {
  const plot = plotKey(json);
  const plans = planKeys(json);
  if (plans.length > 1 || (!plot && plans.length === 0)) return patch;
  const wrapped: Json = {};
  for (const [key, value] of Object.entries(patch)) {
    if (/^(version$|note$|plan:|plot:)/.test(key)) {
      wrapped[key] = isObject(value) && isObject(wrapped[key]) ? { ...wrapped[key], ...value } : value;
      continue;
    }
    const land = plot !== undefined && (PLOT_KINDS.test(key) || GARDEN_KINDS.test(key) || PLOT_FIELDS.has(key));
    const under = land ? plot : (plans[0] ?? "plan:House");
    wrapped[under] = { ...(isObject(wrapped[under]) ? wrapped[under] : {}), [key]: value };
  }
  return wrapped;
}

/** The building a path's end is at: "House.Deck.left" is the steps on the left of its terrace Deck. */
const buildingOf = (end: unknown): string | undefined => (typeof end === "string" ? end.split(".")[0] : undefined);
const isPath = (key: string): boolean => /^path(:|$)/.test(key);

/** How far from the street and from the left fence a new house is put, mm. */
const FRONT = 7000;
const LEFT = 5000;

/** A plan without its roofs, and without the steps down to the ground at its doors and terraces. */
function offTheGround(json: Json): Json {
  const without = (object: Json, here: string): Json => Object.fromEntries(Object.entries(object)
    .filter(([key]) => !/^roof(:|$)/.test(key) && !(/^(terrace|door)(:|$)/.test(here) && /^steps(:|$)/.test(key)))
    .map(([key, value]) => [key, isObject(value) ? without(value, key) : value]));
  return without(json, "");
}

/**
 * An apartment stands on no land, and has no roof and no steps down to the ground: where a plan is made one, they go, and
 * the file names the version of PlanDL that has apartments. A file with more houses than that is left to the checker.
 */
export function asApartment(json: Json): Json {
  const plans = planKeys(json);
  const home = plans.length === 1 ? json[plans[0]!] : undefined;
  if (!isObject(home) || !isObject(home.apartment)) return json;
  const key = plotKey(json);
  const { [key ?? ""]: _, ...rest } = json;
  return { ...rest, version: json.version === undefined || json.version === BASE_VERSION ? SPEC_VERSION : json.version, [plans[0]!]: offTheGround(home) };
}

/**
 * Every plan of a plot's file is built: one that no building is built to yet gets a building, with a path to it from
 * the gate, and a building whose plan was taken away goes with it. So a room can be asked for without a word on the land.
 */
export function built(json: Json): Json {
  const key = plotKey(json);
  const land = key && json[key];
  if (!key || !isObject(land)) return json;
  const next: Json = { ...land };
  const plans = planKeys(json).map((one) => one.slice("plan:".length));
  const buildings = (): [string, Json][] => Object.entries(next).filter((entry): entry is [string, Json] => /^building(:|$)/.test(entry[0]) && isObject(entry[1]));
  let changed = false;
  for (const [building, { plan }] of buildings()) {
    if (typeof plan !== "string" || plans.includes(plan)) continue;
    const name = building.slice("building:".length);
    delete next[building];
    for (const [path, value] of Object.entries(next)) if (/^path(:|$)/.test(path) && isObject(value) && (buildingOf(value.from) === name || buildingOf(value.to) === name)) delete next[path];
    changed = true;
  }
  const gate = Object.keys(next).find((one) => one.startsWith("gate:"))?.slice("gate:".length);
  for (const plan of plans) {
    if (buildings().some(([, building]) => building.plan === plan)) continue;
    const first = buildings().length === 0;
    const others = buildings().length * 1000;
    next[`building:${plan}`] = { plan, at: first ? [LEFT, FRONT] : [1000, FRONT + 9000 + others] };
    if (gate && first && !Object.values(next).some((one) => isObject(one) && one.to === plan)) next[`path:To${plan}`] = { from: gate, to: plan, width: 1200 };
    changed = true;
  }
  return changed ? { ...json, [key]: next } : json;
}

/**
 * A house that has grown past the fence is put back on the land, as near as it can be to where it stood; undefined where
 * that is not what is wrong, or the land is too small for it.
 */
export function broughtBack(json: Json, plan: ResolvedPlan): Json | undefined {
  const key = plotKey(json);
  const land = key && json[key];
  if (!key || !isObject(land) || !plan.plot || !plan.diagnostics.some(({ code }) => code === "BUILDING_OUTSIDE_PLOT")) return undefined;
  const { bounds } = plan.plot;
  let next = json;
  for (const socket of plan.sockets ?? []) {
    const at = land[`building:${socket.name}`];
    if (socket.type !== "BUILDING" || !isObject(at) || !Array.isArray(at.at) || at.from !== undefined) continue;
    const by = (["X", "Y"] as const).map((axis) => {
      const [low, high] = [socket.bounds[`min${axis}`], socket.bounds[`max${axis}`]];
      const [from, to] = [bounds[`min${axis}`], bounds[`max${axis}`]];
      const spare = Math.max(0, Math.min(1000, (to - from - (high - low)) / 2));
      if (high > to) return Math.max(to - spare - high, from - low);
      return low < from ? from + spare - low : 0;
    });
    if (by.every((one) => one === 0)) continue;
    const moved = (at.at as number[]).map((value, index) => Math.floor((value + by[index]!) / 50) * 50);
    next = { ...next, [key]: { ...(next[key] as Json), [`building:${socket.name}`]: { ...at, at: moved } } };
  }
  return next === json ? undefined : next;
}

/** The paths that no longer find a way are taken up: the checker's warning then asks for another. */
export function withoutLostPaths(json: Json, plan: ResolvedPlan): Json | undefined {
  const lost = plan.diagnostics.filter(({ code }) => code === "PATH_NO_ROUTE").map(({ location }) => location?.pointer?.split("/").slice(1));
  let next: Json | undefined;
  for (const keys of lost) {
    const land = keys?.length === 2 ? (next ?? json)[keys[0]!] : undefined;
    if (!keys || !isObject(land)) continue;
    const { [keys[1]!]: _, ...rest } = land;
    next = { ...(next ?? json), [keys[0]!]: rest };
  }
  return next;
}

/** The land once the house on it is turned: a path to the steps on one side of a terrace goes on to them. */
export function pathsTurned(land: Json, house: string, after: (side: Side) => Side): Json {
  const end = (value: unknown): unknown => {
    const [building, terrace, side] = typeof value === "string" ? value.split(".") : [];
    return building === house && side !== undefined && /^(top|right|bottom|left)$/.test(side) ? `${building}.${terrace}.${after(side as Side)}` : value;
  };
  return Object.fromEntries(Object.entries(land).map(([key, value]) => [key, isPath(key) && isObject(value) ? { ...value, from: end(value.from), to: end(value.to) } as Json : value]));
}

/**
 * Where another house stands now, or one with other options, a path to a terrace that this one does not have, or that
 * no steps lead up to, goes to its front door, and is taken up where one from the same place goes there already.
 */
export function pathsToTheDoor(json: Json, plan: ResolvedPlan): Json | undefined {
  let next: Json | undefined;
  for (const { code, location } of plan.diagnostics) {
    const [plot, key, ...more] = location?.pointer?.split("/").slice(1) ?? [];
    const land = plot === undefined ? undefined : (next ?? json)[plot];
    const path = key !== undefined && isObject(land) ? land[key] : undefined;
    if (!["UNKNOWN_PATH_END", "PATH_NO_ROUTE"].includes(code) || more.length > 0 || !isObject(land) || !isObject(path)) continue;
    const [from, to] = [path.from, path.to].map((end) => (typeof end === "string" && `building:${buildingOf(end)}` in land ? buildingOf(end)! : end)) as [Json[string], Json[string]];
    if (from === path.from && to === path.to) continue;
    const { [key!]: _, ...rest } = land;
    const same = Object.entries(rest).some(([other, one]) => isPath(other) && isObject(one) && ((one.from === from && one.to === to) || (one.from === to && one.to === from)));
    next = { ...(next ?? json), [plot!]: from === to || same ? rest : { ...land, [key!]: { ...path, from, to } } };
  }
  return next;
}
