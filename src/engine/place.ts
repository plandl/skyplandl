// Puts a ready-made house on the land, or turns, mirrors or changes the options of the house that is there. The house is
// turned in its own file (turn.ts), so its plan reads as it is drawn. Which way it turns and where it stands is worked
// out here, from the street, the garden or the sun, and the room inside the fence; PlanDL then checks the whole file.

import { formatPlan, resolveSource, SPEC_VERSION } from "@plandl/core";
import type { Point, ResolvedPlan, ResolvedSocket } from "@plandl/core";
import { built, EMPTY_PLOT, housesOf, isApartment, pathsToTheDoor, pathsTurned, planKeys, plotKey, withoutLostPaths } from "./house.ts";
import { planOf } from "./houses.ts";
import { optionsOf, pickedIn } from "./options.ts";
import { checked, diagnosticLine, isObject } from "./plan.ts";
import type { Json, Version } from "./plan.ts";
import { sideAfter, switchOption, turnPlan } from "./turn.ts";
import type { Side, Turn } from "./turn.ts";

export const SIDES: readonly Side[] = ["top", "right", "bottom", "left"];

export interface Wishes {
  /** Clockwise as drawn, by quarter turns; after a mirroring. */
  quarters?: number | undefined;
  mirror?: boolean | undefined;
  /** The side of the land its front door should be on, and the one its living room should look to. */
  front?: Side | "street" | undefined;
  living?: Side | "sun" | undefined;
  /** Options to pick, or with false to leave out. */
  options?: Record<string, boolean> | undefined;
}

export interface Placement extends Version {
  turn: Turn;
  front: Side | undefined;
  street: Side | undefined;
  living: Side[];
  /** The options switched, as they are now. */
  switched: [option: string, on: boolean][];
  /** Every option, and whether it is picked. */
  options: [option: string, on: boolean][];
  /** Furniture left out, because there is no way to write it once turned. */
  lost: string[];
  /** The land was only the app's own suggestion, and too small: it was made larger. */
  land?: [number, number];
  /** There was no way left on the land for a path to it: that was taken up. */
  pathless?: boolean;
}

export type PlaceResult = ({ ok: true } & Placement) | { ok: false; why: string };

const no = (why: string): PlaceResult => ({ ok: false, why });
const alone = (key: string, plan: unknown): Json => ({ version: SPEC_VERSION, [key]: plan });

interface Rect {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/** Kept free between a house and the fence, mm, where the land allows it; and in front of a new house. */
const MARGIN = 1000;
const FRONT = 7000;
/** Round a house on land that is made for it. */
const AROUND = 5000;
/** Kept free about the middle of a tree. */
const TRUNK = 400;
/** Where the first places will not do, the land is searched at steps of this. */
const STEP = 1000;
/** Positions given to PlanDL to check, for each way a house is turned, and over all of them. */
const PLACES = 4;
const TRIES = 14;

const steps = (from: number, to: number): number[] => (to < from ? [] : [...Array.from({ length: Math.floor((to - from) / STEP) + 1 }, (_, index) => from + index * STEP), down(to)]);

/** A plan by itself: which side its front door is on, where its living room's glass looks, and the ground it takes. */
interface Facing {
  front: Side | undefined;
  living: Partial<Record<Side, number>>;
  /** With its outside steps, mm. */
  size: [number, number];
  /** How far those go out from it on each side, mm. */
  steps: Record<Side, number>;
}

/** The ground a building takes, its outside steps included. */
function groundOf({ bounds, steps }: ResolvedSocket): Rect {
  const all = [bounds, ...(steps ?? []).map(({ ground }) => ground)];
  return { minX: Math.min(...all.map(({ minX }) => minX)), maxX: Math.max(...all.map(({ maxX }) => maxX)), minY: Math.min(...all.map(({ minY }) => minY)), maxY: Math.max(...all.map(({ maxY }) => maxY)) };
}

function facingOf(key: string, plan: unknown): Facing | undefined {
  const field = 400_000;
  const name = key.slice("plan:".length);
  // No building of a plot is an apartment: for which way it faces, it is taken for a house.
  const { apartment: _, ...whole } = isObject(plan) ? plan : {};
  const { plan: seen } = resolveSource(formatPlan({
    version: SPEC_VERSION,
    "plot:Field": { points: [[0, 0], [field, 0], [field, field], [0, field]], [`building:${name}`]: { plan: name, at: [field / 4, field / 4] } },
    [key]: whole
  }));
  const socket = seen.sockets?.[0];
  const house = seen.plans?.[0]?.plan;
  if (!socket || !house) return undefined;
  const { bounds, entrance } = socket;
  // Merged rooms are one: the glass of the kitchen's part looks where the living room does.
  const days = new Set(house.rooms.filter(({ roomType }) => roomType === "LIVING").map(({ compound }) => compound));
  const rooms = new Set(house.rooms.filter(({ compound }) => days.has(compound)).map(({ name: room }) => room));
  const living: Facing["living"] = {};
  for (const { type, room, side, width, glass, inferred, inWindow } of house.openings) {
    const at = side.toLowerCase() as Side;
    if (!rooms.has(room) || inferred || inWindow || !SIDES.includes(at) || !(type === "WINDOW" || glass)) continue;
    living[at] = (living[at] ?? 0) + width;
  }
  const ground = groundOf(socket);
  const steps = { top: Math.ceil(ground.maxY - bounds.maxY), right: Math.ceil(ground.maxX - bounds.maxX), bottom: Math.ceil(bounds.minY - ground.minY), left: Math.ceil(bounds.minX - ground.minX) };
  return {
    front: entrance.door ? (entrance.side.toLowerCase() as Side) : undefined, living, steps,
    size: [bounds.maxX - bounds.minX + steps.left + steps.right, bounds.maxY - bounds.minY + steps.bottom + steps.top]
  };
}

const turned = ({ front, living, size, steps }: Facing, turn: Turn): Facing => ({
  steps: Object.fromEntries(Object.entries(steps).map(([side, length]) => [sideAfter(side as Side, turn), length])) as Facing["steps"],
  front: front && sideAfter(front, turn),
  living: Object.fromEntries(Object.entries(living).map(([side, width]) => [sideAfter(side as Side, turn), width])),
  size: turn.quarters % 2 === 0 ? size : [size[1], size[0]]
});
const most = (living: Facing["living"]): Side[] => SIDES.filter((side) => living[side]).sort((a, b) => living[b]! - living[a]!);
const opposite = (side: Side): Side => sideAfter(side, { quarters: 2, mirror: false });

interface Site {
  bounds: Rect;
  points: readonly Point[];
  /** What a house cannot stand on: trunks of trees, other buildings, the pool. */
  taken: Rect[];
  street: Side | undefined;
  /** How much sun comes from each side, from -1 to 1, where the land says which way north is. */
  sun: Record<Side, number> | undefined;
}

function siteOf(plan: ResolvedPlan | undefined, house: string): Site | undefined {
  const plot = plan?.plot;
  if (!plot) return undefined;
  const path = plan.paths?.find(({ to, from }) => to === house || from === house);
  const gate = plot.gates.find(({ name }) => name !== undefined && (name === path?.from || name === path?.to)) ?? plot.gates[0];
  const inward = gate?.inward ?? plot.edges.find(({ beyond }) => beyond === "ROAD")?.inward;
  const street = inward && (Math.abs(inward.x) > Math.abs(inward.y) ? (inward.x > 0 ? "left" : "right") : inward.y > 0 ? "bottom" : "top");
  const { north } = plot;
  const sun = north === undefined ? undefined : (Object.fromEntries(SIDES.map((side, index) => [side, -Math.cos(((index * 90 - north) * Math.PI) / 180)])) as Record<Side, number>);
  const trunks = plan.furniture.filter(({ type }) => type === "TREE").map(({ footprint }) => {
    const [x, y] = (["x", "y"] as const).map((axis) => (Math.min(...footprint.map((one) => one[axis])) + Math.max(...footprint.map((one) => one[axis]))) / 2) as [number, number];
    return { minX: x - TRUNK, maxX: x + TRUNK, minY: y - TRUNK, maxY: y + TRUNK };
  });
  const others = (plan.sockets ?? []).filter(({ name }) => name !== house).map(groundOf);
  return { bounds: plot.bounds, points: plot.points, taken: [...trunks, ...others], street, sun };
}

/** How well a house so turned suits the land and what was asked: what was asked counts most, then the street, then the sun. */
function suits({ front, living, size }: Facing, turn: Turn, wishes: Wishes, site: Site | undefined): number {
  const street = site?.street;
  const sun = site?.sun ?? (street && ({ ...Object.fromEntries(SIDES.map((side) => [side, 0])), [street]: -1, [opposite(street)]: 1 } as Record<Side, number>));
  const glass = Object.values(living).reduce((sum, width) => sum + width, 0) || 1;
  const share = (side: Side): number => (living[side] ?? 0) / glass;
  const door = wishes.front === "street" || !wishes.front ? street : wishes.front;
  let score = front === undefined || door === undefined || front === door ? 100 : front === opposite(door) ? 0 : 30;
  if (wishes.front && front === door) score += 400;
  if (wishes.living) score += wishes.living === "sun" ? 200 * (sun ? SIDES.reduce((sum, side) => sum + share(side) * sun[side], 0) : 0) : 400 * share(wishes.living);
  if (sun) score += SIDES.reduce((sum, side) => sum + 20 * share(side) * sun[side], 0);
  if (site) {
    const free = Math.min(site.bounds.maxX - site.bounds.minX - size[0], site.bounds.maxY - site.bounds.minY - size[1]) / 2;
    score += Math.min(15, (free / 3000) * 15);
  }
  return score - (turn.mirror ? 1 : 0) - (turn.quarters ? 0.5 : 0);
}

const metres = (length: number): string => String(Math.round(length / 100) / 10);
const down = (value: number): number => Math.floor(value / 50) * 50;
const between = (value: number, low: number, high: number): number => Math.max(low, Math.min(high, value));

/** Whether a house so placed is on the land with this much free about it, and on nothing that is there. */
function isFree({ points, taken }: Site, [x, y]: [number, number], [width, depth]: [number, number], margin: number): boolean {
  if (taken.some((one) => x < one.maxX && x + width > one.minX && y < one.maxY && y + depth > one.minY)) return false;
  const [minX, maxX, minY, maxY] = [x - margin, x + width + margin, y - margin, y + depth + margin];
  const inside = (px: number, py: number): boolean => {
    let odd = false;
    points.forEach((a, index) => {
      const b = points[(index + 1) % points.length]!;
      // On the fence counts as inside.
      const off = (b.x - a.x) * (py - a.y) - (b.y - a.y) * (px - a.x);
      if (a.y > py !== b.y > py && off > 0 === b.y > a.y) odd = !odd;
    });
    return odd;
  };
  const IN = 1;
  if (![[minX + IN, minY + IN], [maxX - IN, minY + IN], [maxX - IN, maxY - IN], [minX + IN, maxY - IN]].every(([px, py]) => inside(px!, py!))) return false;
  // No corner of the land reaches into the house.
  return !points.some((one) => one.x > minX + IN && one.x < maxX - IN && one.y > minY + IN && one.y < maxY - IN);
}

/** Where to stand a house of this size, the bottom left corner of its ground, the best first. */
function spots(size: [number, number], site: Site, stood: Rect | undefined): [number, number][] {
  const [width, depth] = size;
  const { bounds, street = "bottom" } = site;
  const across = street === "bottom" || street === "top";
  const [wide, deep] = across ? [bounds.maxX - bounds.minX, bounds.maxY - bounds.minY] : [bounds.maxY - bounds.minY, bounds.maxX - bounds.minX];
  const [long, high] = across ? [width, depth] : [depth, width];
  const [side, rest] = [wide - long, deep - high];
  const edge = (free: number): number => Math.max(0, Math.min(MARGIN, free / 2));
  /** From the left or bottom end of the street, and back from it, to a corner on the land. */
  const at = (along: number, back: number): [number, number] => {
    const [x, y] = across
      ? [bounds.minX + along, street === "bottom" ? bounds.minY + back : bounds.maxY - back - depth]
      : [street === "left" ? bounds.minX + back : bounds.maxX - back - width, bounds.minY + along];
    return [down(x), down(y)];
  };
  const places: [number, number][] = [];
  if (stood) {
    // The house stays about its middle.
    const [x, y] = [(stood.minX + stood.maxX - width) / 2, (stood.minY + stood.maxY - depth) / 2];
    const [freeX, freeY] = [bounds.maxX - bounds.minX - width, bounds.maxY - bounds.minY - depth];
    places.push([down(between(x, bounds.minX + edge(freeX), bounds.maxX - width - edge(freeX))), down(between(y, bounds.minY + edge(freeY), bounds.maxY - depth - edge(freeY)))]);
  }
  const alongs = [side / 2, side - edge(side), edge(side)];
  const backs = [between(Math.min(FRONT, rest / 2), edge(rest), rest - edge(rest)), rest - edge(rest), edge(rest)];
  for (const back of backs) for (const along of alongs) places.push(at(along, back));
  // Then all over the land, the nearest to the best place first.
  const [bestX, bestY] = places[0]!;
  const grid: [number, number][] = [];
  for (const x of steps(bounds.minX, bounds.maxX - width)) for (const y of steps(bounds.minY, bounds.maxY - depth)) grid.push([x, y]);
  grid.sort((a, b) => Math.hypot(a[0] - bestX, a[1] - bestY) - Math.hypot(b[0] - bestX, b[1] - bestY));
  const all = [...places, ...grid];
  const good = all.filter((place) => isFree(site, place, size, Math.min(MARGIN, Math.max(0, side / 2), Math.max(0, rest / 2)) - 50));
  const tight = all.filter((place) => isFree(site, place, size, 0));
  return [...good, ...tight].filter((place, index, list) => list.findIndex((other) => other[0] === place[0] && other[1] === place[1]) === index).slice(0, PLACES);
}

const plain = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** The plan with options picked by default, which is what is drawn; or what is wrong with the wish. */
function pick(key: string, plan: Json, wanted: Record<string, boolean>): { plan: Json; switched: [string, boolean][]; options: [string, boolean][]; lost: string[] } | string {
  const setup = optionsOf(alone(key, plan));
  const before = pickedIn(setup);
  let picked = before;
  let now = alone(key, plan);
  const lost: string[] = [];
  for (const [asked, on] of Object.entries(wanted)) {
    const option = setup.options.find((one) => plain(one) === plain(asked));
    if (!option) return setup.options.length > 0 ? `There is no option ${asked}. The options are ${setup.options.join(", ")}.` : "This house has no options.";
    if (picked.includes(option) === on) continue;
    if (!on && setup.groupOf.get(option)!.pick === "ONE") return `One of ${setup.groupOf.get(option)!.options.join(", ")} is always picked: pick another instead.`;
    const next = switchOption(now, option, on);
    now = next.json;
    lost.push(...next.lost);
    picked = pickedIn(optionsOf(now));
  }
  const options = setup.options.map((option): [string, boolean] => [option, picked.includes(option)]);
  return { plan: now[key] as Json, options, switched: options.filter(([option, on]) => before.includes(option) !== on), lost };
}

/** The land with a path from its gate to the house, where it has a gate and no such path. */
function withPath(land: Json, house: string): Json {
  const gate = Object.keys(land).find((key) => key.startsWith("gate:"))?.slice("gate:".length);
  const has = Object.entries(land).some(([key, value]) => /^path(:|$)/.test(key) && isObject(value) && (value.to === house || value.from === house));
  return has || !gate ? land : { ...land, [`path:To${house}`]: { from: gate, to: house, width: 1200 } };
}

const ALL: Turn[] = [false, true].flatMap((mirror) => [0, 1, 2, 3].map((quarters) => ({ quarters, mirror })));

/**
 * Puts the house of a file of plans on the land, in the place of the one that is there; without one, turns, mirrors or
 * changes the options of that one. Nothing is changed here: the file that comes back has been checked, and is put in
 * the store by the caller.
 */
export function placeHouse(json: Json, plan: ResolvedPlan | undefined, wishes: Wishes, found?: Json): PlaceResult {
  // A house in the place of an apartment stands on land again.
  if (found && isApartment(plan)) {
    const { errors: _, ...empty } = checked(EMPTY_PLOT);
    return placeHouse(empty.json, empty.plan, wishes, found);
  }
  const land = plotKey(json);
  const main = plan?.plot ? housesOf(plan)[0] : undefined;
  const key = main?.placement?.source ?? planKeys(json)[0] ?? "plan:House";
  const buildingOf = (file: Json): [string, Json] | undefined =>
    Object.entries((land && file[land]) as Json | undefined ?? {}).find((entry): entry is [string, Json] => entry[0].startsWith("building:") && isObject(entry[1]) && `plan:${String(entry[1].plan)}` === key);
  let own = found ? planOf(found) : (json[key] as Json | undefined);
  if (!own || Object.keys(own).length === 0) return no("There is no house on the land yet.");

  // A building that the file itself turns is written as it is drawn, like all others.
  const building = found ? undefined : buildingOf(json)?.[1];
  const [rotate, flip] = [typeof building?.rotate === "number" ? building.rotate / 90 : 0, building?.mirror === true];
  if (rotate || flip) own = turnPlan(alone(key, own), { quarters: rotate, mirror: flip })?.json[key] as Json | undefined;
  if (!own) return no("This house cannot be turned.");

  const options = pick(key, own, wishes.options ?? {});
  if (typeof options === "string") return no(options);
  const house = options.plan;
  const facing = facingOf(key, house);
  if (!facing) return no(`PlanDL finds errors in this house: ${checked(alone(key, house)).errors.slice(0, 2).map(diagnosticLine).join(" ")}`);

  const site = siteOf(plan, buildingOf(json)?.[0].slice("building:".length) ?? key.slice("plan:".length));
  const fixed = wishes.quarters !== undefined || wishes.mirror !== undefined;
  const free = found !== undefined || wishes.front !== undefined || wishes.living !== undefined;
  const ways = ALL
    .filter(({ quarters, mirror }) => (free && wishes.quarters === undefined ? true : quarters === (((wishes.quarters ?? 0) % 4) + 4) % 4) && (free && wishes.mirror === undefined ? true : mirror === (wishes.mirror ?? false)))
    .map((turn) => ({ turn, faces: turned(facing, turn) }));
  const ranked = (on: Site | undefined): typeof ways => [...ways].sort((a, b) => suits(b.faces, b.turn, wishes, on) - suits(a.faces, a.turn, wishes, on));

  const finish = (version: Version, { turn, faces }: (typeof ways)[number], lost: string[], larger?: [number, number]): PlaceResult => ({
    ok: true, ...version, turn, front: faces.front, street: site?.street, living: most(faces.living), switched: options.switched, options: options.options, lost: [...options.lost, ...lost], ...(larger ? { land: larger } : {})
  });
  let problem = "";
  if (!land || !site) {
    for (const way of ranked(undefined)) {
      const made = turnPlan(alone(key, house), way.turn);
      if (!made) continue;
      const { errors, ...version } = checked({ ...json, [key]: made.json[key] });
      if (errors.length === 0) return finish(version, way, made.lost);
      problem ||= diagnosticLine(errors[0]!);
    }
    return no(`PlanDL finds errors in this house: ${problem}`);
  }

  // What a house stood on, and how: one that is only begun says nothing of where the next should stand.
  const socket = main && plan?.sockets?.find(({ name }) => name === main.name);
  const ground = socket ? groundOf(socket) : main?.placement?.bounds;
  const area = ({ minX, maxX, minY, maxY }: Rect): number => (maxX - minX) * (maxY - minY);
  const stood = ground && area(ground) > 0.6 * facing.size[0] * facing.size[1] ? ground : undefined;
  const roomOn = ({ bounds }: Site, [width, depth]: [number, number]): boolean => width <= bounds.maxX - bounds.minX && depth <= bounds.maxY - bounds.minY;

  const attempt = (file: Json, on: Site, larger?: [number, number]): PlaceResult | undefined => {
    let tries = 0;
    /** It stands, but no path reaches its door: only where there is no better place is it left without one. */
    let without: (() => PlaceResult) | undefined;
    for (const way of ranked(on).filter(({ faces }) => roomOn(on, faces.size))) {
      const same = way.turn.quarters === 0 && !way.turn.mirror;
      const made = turnPlan(alone(key, house), way.turn);
      if (!made) continue;
      const base = built({ ...file, [key]: made.json[key] });
      const entry = buildingOf(base);
      if (!entry) continue;
      // The house before may have left no room for one.
      const name = entry[0].slice("building:".length);
      base[land] = found ? withPath(base[land] as Json, name) : pathsTurned(base[land] as Json, name, (side) => sideAfter(side, way.turn));
      const { rotate: _r, mirror: _m, width: _w, depth: _d, ...kept } = entry[1];
      // Switching an option leaves the house where it is, as long as it fits there.
      const { from: _f, anchor: _a, ...loose } = kept;
      const places = [...(same && !found && !rotate && !flip ? [kept] : []), ...spots(way.faces.size, on, larger ? undefined : stood).map(([x, y]) => ({ ...loose, at: [x + way.faces.steps.left, y + way.faces.steps.bottom] }))];
      for (const place of places) {
        if ((tries += 1) > TRIES) return without?.();
        const put = { ...base, [land]: { ...(base[land] as Json), [entry[0]]: place } };
        const { errors, ...version } = checked(put, [pathsToTheDoor]);
        if (errors.length === 0) return finish(version, way, made.lost, larger);
        problem ||= diagnosticLine(errors[0]!);
        if (without || !errors.every(({ code }) => code === "PATH_NO_ROUTE")) continue;
        const { errors: more, ...pathless } = checked(put, [pathsToTheDoor, withoutLostPaths]);
        if (more.length === 0) without = () => ({ ...finish(pathless, way, made.lost, larger), pathless: true });
      }
    }
    return without?.();
  };
  const placed = attempt(json, site);
  if (placed) return placed;
  const [width, depth] = ranked(site)[0]!.faces.size;
  const { minX, maxX, minY, maxY } = site.bounds;
  const small = `The house takes ${metres(width)} x ${metres(depth)} m and the land is ${metres(maxX - minX)} x ${metres(maxY - minY)} m.`;
  const suggested = JSON.stringify((json[land] as Json).points) === JSON.stringify((EMPTY_PLOT["plot:Plot"] as Json).points);
  if (suggested && !ways.some(({ faces }) => roomOn(site, faces.size))) {
    const larger: [number, number] = [Math.max(maxX, Math.ceil((width + 2 * AROUND) / 1000) * 1000), Math.max(maxY, Math.ceil((depth + FRONT + AROUND) / 1000) * 1000)];
    const corners = [[0, 0], [larger[0], 0], larger, [0, larger[1]]] as const;
    const plot: Json = { ...(json[land] as Json), points: corners };
    const wide = attempt({ ...json, [land]: plot }, { ...site, points: corners.map(([x, y]) => ({ x, y })), bounds: { minX: 0, minY: 0, maxX: larger[0], maxY: larger[1] } }, larger);
    if (wide) return wide;
  }
  if (!ways.some(({ faces }) => roomOn(site, faces.size))) return no(`${small} It does not fit${fixed ? " turned that way" : ", however it is turned"}.`);
  return no(`There is no free place on the land for it. ${small} ${problem}`.trim());
}

