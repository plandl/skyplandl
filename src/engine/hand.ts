// Moving things by hand: what can be moved, the patch that moves it, and how such a move and a patch the model was still
// writing go together. Only places change here: a grid line's; where on which wall a door, a window or a piece of
// furniture stands; how wide a window is; and on the land (hand-plot.ts) its corners and edges, the buildings, the gates
// and the garden.
// Nothing is added or removed, and a door goes on joining the same two rooms.

import { formatPlan, mergePatch, resolveSource } from "@plandl/core";
import type { ResolvedFurniture, ResolvedOpening, ResolvedPlacement, ResolvedPlan, ResolvedRoom } from "@plandl/core";
import { homeOf } from "./home.ts";
import { isThere } from "./options.ts";
import { isObject } from "./plan.ts";
import type { Json } from "./plan.ts";

export interface Point {
  x: number;
  y: number;
}

export type Side = "TOP" | "BOTTOM" | "LEFT" | "RIGHT";
type Axis = "x" | "y";

/** A piece of furniture, a door or a window: the keys to it in the plan's JSON, and how it was resolved. */
export interface Placed {
  kind: "furniture" | "opening";
  keys: string[];
  item: ResolvedFurniture | ResolvedOpening;
}

/** A room or another space, with the keys to it. */
export interface Space {
  keys: string[];
  room: ResolvedRoom;
}

/** The low x or y end of a window, or the high one. */
export type End = "low" | "high";

/** A grid line, by its axis and its index among the resolved ones. */
export interface GridLine {
  kind: "line";
  axis: Axis;
  index: number;
}


/** What a move by hand did, for a patch written before it. */
export type HandEdit =
  | { kind: "placed"; keys: string[]; place: Json }
  /** A door between two rooms that is on a wall of one of them now, and written there. */
  | { kind: "rehomed"; keys: string[]; to: string[] }
  | { kind: "followed"; keys: string[]; from: unknown; to: unknown }
  | { kind: "grid"; keys: string[]; list: "lines_x" | "lines_y"; moved: [from: number, to: number][] }
  | { kind: "gridline"; keys: string[]; axis: Axis; to: number }
  | { kind: "corners"; keys: string[]; count: number; moved: { index: number; from: [number, number]; to: [number, number] }[] }
  | { kind: "origin"; keys: string[]; by: [number, number] };

/** A move that leaves the plan without errors. */
export interface Move {
  patch: Json;
  edits: HandEdit[];
  json: Json;
  plan: ResolvedPlan;
  text: string;
  /** How far the coordinates moved under everything, where the line or the fence they count from was moved. */
  shift?: Point;
}

/** A plan of the file as it was written, and where it is drawn. */
export interface House {
  /** "plan:House". */
  key: string;
  plan: ResolvedPlan;
  /** The keys to its building on the plot; undefined for a plan alone. */
  building?: string[];
  placement?: ResolvedPlacement;
  /** From the plan's coordinates to the drawing's, and back. */
  out(point: Point): Point;
  in(point: Point): Point;
}

const asDrawn = (point: Point): Point => point;

/** The plans of the file with the places they are drawn at; one built twice is there twice. */
export function houses(plan: ResolvedPlan, json: Json): House[] {
  if (!plan.plot) {
    const key = planKey(json);
    return key ? [{ key, plan, out: asDrawn, in: asDrawn }] : [];
  }
  const land = Object.keys(json).find((key) => key.startsWith("plot:"));
  return (plan.plans ?? []).flatMap((placement): House[] => {
    if (!land || !placement.source.startsWith("plan:")) return [];
    const { source: key, rotate, mirror, offset } = placement;
    const turned = rotate !== 0 || mirror;
    const own = turned ? resolveSource(JSON.stringify({ version: "1.0", [key]: json[key] })).plan : placement.plan;
    const [from, to] = [middle(own), middle(placement.plan)];
    const [cos, sin] = [Math.round(Math.cos((rotate * Math.PI) / 180)), Math.round(Math.sin((rotate * Math.PI) / 180))];
    return [{
      key,
      plan: own,
      placement,
      building: [land, `building:${placement.name}`],
      out: ({ x, y }) => {
        const [dx, dy] = [mirror ? from.x - x : x - from.x, y - from.y];
        return { x: to.x + dx * cos + dy * sin + offset.x, y: to.y - dx * sin + dy * cos + offset.y };
      },
      in: ({ x, y }) => {
        const [dx, dy] = [x - offset.x - to.x, y - offset.y - to.y];
        const across = dx * cos - dy * sin;
        return { x: from.x + (mirror ? -across : across), y: from.y + dx * sin + dy * cos };
      }
    }];
  });
}

/** The middle of a plan's outline, which turns onto the middle of the turned plan's. */
function middle({ grid }: ResolvedPlan): Point {
  if (!grid) return { x: 0, y: 0 };
  const around = grid.outerBounds ?? { minX: grid.x[0]!, maxX: grid.x.at(-1)!, minY: grid.y[0]!, maxY: grid.y.at(-1)! };
  return { x: (around.minX + around.maxX) / 2, y: (around.minY + around.maxY) / 2 };
}

const houseIn = (move: { plan: ResolvedPlan; json: Json }, { key, placement }: House): House | undefined =>
  houses(move.plan, move.json).find((one) => one.key === key && one.placement?.name === placement?.name);

/** Everything is put on this grid, mm. */
const STEP = 50;
/** Nearer than this to the end or the middle of its wall, mm, a thing goes right there. */
const SNAP = 90;
/** Two grid lines come no nearer to each other than this, mm, unless they already are. */
const APART = 300;
/** The narrowest a window is made by hand, mm. */
const NARROW = 300;
/** A door's or a window's usual distance from the corner, mm. */
const JAMB = 100;
/** Pieces no further apart than this, mm, are one run and stay together when their wall changes. */
const TOUCHING = 20;

const SIDES: readonly Side[] = ["TOP", "BOTTOM", "LEFT", "RIGHT"];
/** What says where a thing stands. */
const PLACE = ["wall", "offset", "padding", "between", "side", "at", "edge"] as const;
/** Pieces that belong against a wall; the others can also stand free in the room. */
const AT_WALL = new Set(["TOILET", "BIDET", "SHOWER", "BATHTUB", "HOOKS", "MIRROR", "WALL_CABINET", "HOOD", "WARDROBE", "FRIDGE", "OVEN", "WASHER", "DISHWASHER", "SINK", "COOKTOP", "HEATER", "SHOE_BENCH", "TV_STAND", "CABINET", "FIREPLACE"]);
/** What a move by hand must not bring about. */
const WRONG = new Set(["WINDOW_IN_INNER_WALL", "OPENINGS_OVERLAP"]);

export const round = (value: number): number => Math.round(value / STEP) * STEP;
export const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(high, value));
const isSide = (side: string): side is Side => (SIDES as readonly string[]).includes(side);
const runsAlong = (side: Side): Axis => (side === "TOP" || side === "BOTTOM" ? "x" : "y");
const other = (axis: Axis): Axis => (axis === "x" ? "y" : "x");
export const read = (json: Json, keys: readonly string[]): unknown => keys.reduce<unknown>((at, key) => (isObject(at) ? at[key] : undefined), json);
/** A value under its keys, as a patch has it. */
export const written = (keys: readonly string[], value: unknown): Json => keys.reduceRight<unknown>((inner, key) => ({ [key]: inner }), value) as Json;
const planKey = (json: Json): string | undefined => {
  const keys = Object.keys(json).filter((key) => /^(plan|plot):/.test(key));
  return keys.length === 1 && keys[0]!.startsWith("plan:") ? keys[0] : undefined;
};

export function centreOf(item: ResolvedFurniture | ResolvedOpening): Point {
  const corners = "footprint" in item ? item.footprint : [item.start, item.end];
  return { x: corners.reduce((sum, { x }) => sum + x, 0) / corners.length, y: corners.reduce((sum, { y }) => sum + y, 0) / corners.length };
}

/**
 * The furniture, doors and windows with the JSON each was read from. The compiler keeps the order of the file, so the
 * n-th sofa resolved is the n-th sofa written; where the two do not agree, the kind is left out.
 */
export function placedIn({ plan, key: top }: House, json: Json): Placed[] {
  const kinds = new Set([...plan.furniture, ...plan.openings].map(({ type }) => type.toLowerCase()));
  const found = new Map<string, { keys: string[]; object: Json }[]>();
  const look = (object: Json, keys: string[]): void => {
    for (const [key, value] of Object.entries(object)) {
      if (!isObject(value) || !isPicked(plan, key)) continue;
      const kind = key.split(":")[0]!;
      if (kinds.has(kind)) {
        if (!found.has(kind)) found.set(kind, []);
        found.get(kind)!.push({ keys: [...keys, key], object: value });
      } else look(value, [...keys, key]);
    }
  };
  look(json[top] as Json, [top]);
  // A door between two rooms is resolved once for each: the side it was written for stands for it.
  const openings = plan.openings.filter((one) => !one.inferred);
  const placed: Placed[] = [];
  for (const [kind, objects] of found) {
    const items = [...plan.furniture, ...openings].filter(({ type }) => type.toLowerCase() === kind).sort((a, b) => a.location.line - b.location.line);
    const agrees = items.length === objects.length && items.every(({ width }, index) => typeof objects[index]!.object.width !== "number" || objects[index]!.object.width === width);
    if (!agrees) continue;
    items.forEach((item, index) => {
      if (isSide(item.side)) placed.push({ kind: "footprint" in item ? "furniture" : "opening", keys: objects[index]!.keys, item });
    });
  }
  return placed;
}

/** Whether an object is in the plan as its options are picked: "terrace:Porch:Outside:Covered" needs Covered. */
function isPicked({ options }: ResolvedPlan, key: string): boolean {
  return options === undefined || isThere(key, options.picked);
}

/** The rooms, terraces, stairs and voids with the keys to each in the plan's JSON. */
export function spacesIn({ plan, key: top }: House, json: Json): Space[] {
  return spaces(plan).flatMap((room) => {
    const place = room.storey === undefined ? [top] : [top, `storey:${room.storey}`];
    for (const at of [place, [top]]) {
      const inside = read(json, at);
      const key = isObject(inside) && Object.keys(inside).find((one) => /^(room|terrace|stair|void):/.test(one) && one.split(":")[1] === room.name && isPicked(plan, one));
      if (key) return [{ keys: [...at, key], room }];
    }
    return [];
  });
}

export const sameKeys = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((key, index) => key === b[index]);

function findPlaced(house: House, json: Json, keys: readonly string[]): Placed | undefined {
  return placedIn(house, json).find((one) => sameKeys(one.keys, keys));
}

/** The rooms an opening joins: all it was resolved for. */
function joins(plan: ResolvedPlan, line: number): string {
  return plan.openings.filter(({ location }) => location.line === line).map(({ room }) => room).sort().join("+");
}

export function resolved(json: Json, patch: Json, edits: HandEdit[]): Move | undefined {
  const next = mergePatch(json, patch) as Json;
  const text = formatPlan(next);
  const { plan } = resolveSource(text);
  if (plan.diagnostics.some(({ severity }) => severity === "error")) return undefined;
  return { patch, edits, json: next, plan, text };
}

const spaces = (plan: ResolvedPlan): ResolvedRoom[] => [...plan.rooms, ...plan.terraces, ...plan.stairs, ...plan.voids];
/** The length an offset runs along on a side of a space, mm. */
const wallLength = ({ wallLengths, bounds }: ResolvedRoom, side: Side): number =>
  wallLengths ? (wallLengths[side] ?? 0) : (runsAlong(side) === "x" ? bounds.maxX - bounds.minX : bounds.maxY - bounds.minY) - 100;

// ---- Furniture, doors and windows

/** How far a thing's middle is from the wall at a side of its room, mm. */
function distance(bounds: { minX: number; maxX: number; minY: number; maxY: number }, side: Side, at: Point): number {
  return { LEFT: at.x - bounds.minX, RIGHT: bounds.maxX - at.x, BOTTOM: at.y - bounds.minY, TOP: bounds.maxY - at.y }[side];
}

function sideFor(plan: ResolvedPlan, { item, kind }: Placed, target: Point): Side {
  const side = item.side as Side;
  const room = spaces(plan).find((one) => one.name === item.room && one.storey === item.storey);
  if (!room) return side;
  const others = SIDES.filter((one) => one !== side && wallLength(room, one) >= item.width);
  const away = (one: Side): number => distance(room.bounds, one, target);
  const nearest = others.sort((a, b) => away(a) - away(b))[0];
  if (!nearest) return side;
  if (kind === "opening" || AT_WALL.has(item.type)) return away(nearest) < away(side) - 300 ? nearest : side;
  // A free piece keeps facing the way it does, until it is pushed into another wall.
  return away(nearest) < (item as ResolvedFurniture).depth / 2 + 150 && away(nearest) < away(side) - 100 ? nearest : side;
}

/** The offset nearest to the one asked that is a place of its own: an end or the middle of the wall, or beside a neighbour. */
function settle(offset: number, free: number, margin: number, neighbours: readonly number[]): number {
  const places = [margin, free - margin, free / 2, ...neighbours].filter((one) => one >= 0 && one <= free);
  const near = places.sort((a, b) => Math.abs(a - offset) - Math.abs(b - offset))[0];
  if (near !== undefined && Math.abs(near - offset) <= SNAP) return Math.round(near);
  return clamp(round(offset), 0, Math.max(0, Math.floor(free)));
}

/** Moves a thing so that its middle comes to `target`, in its plan's coordinates, or as near as its walls let it. */
export function moveTo(house: House, json: Json, keys: readonly string[], target: Point): Move | undefined {
  const held = findPlaced(house, json, keys);
  if (!held) return undefined;
  const { item } = held;
  const wanted = sideFor(house.plan, held, target);
  for (const side of new Set([wanted, item.side as Side])) {
    const move = onSide(house, json, held, side, target);
    if (move) return move;
  }
  return undefined;
}

function onSide(house: House, json: Json, held: Placed, side: Side, target: Point): Move | undefined {
  const { plan } = house;
  const { item, kind, keys } = held;
  const room = spaces(plan).find((one) => one.name === item.room && one.storey === item.storey);
  if (!room) return undefined;
  const along = runsAlong(side);
  const free = wallLength(room, side) - item.width;
  if (free < 0) return undefined;
  const object = read(json, keys) as Json;
  const same = side === item.side;
  // One between two rooms is written in the room whose wall it is measured on, once it has an offset.
  const home = "between" in object ? homeOf(json, keys, item.room) : keys;
  const outside = home.length === keys.length;
  const start = centreOf(item);
  const piece = kind === "furniture" ? (item as ResolvedFurniture) : undefined;

  let padding = piece?.padding ?? 0;
  if (piece && !AT_WALL.has(piece.type)) {
    // 50 mm: half an inner wall, and what an outer one reaches into the room.
    const back = distance(room.bounds, side, target) - piece.depth / 2 - 50;
    const flush = piece.padding <= 150 ? piece.padding : 0;
    padding = back < Math.max(200, flush + 100) ? flush : round(back);
  }

  const beside = piece ? plan.furniture.filter((one) => one !== piece && one.room === piece.room && one.storey === piece.storey && one.side === side && Math.abs(one.padding - padding) < piece.depth && !(piece.setInto || one.setInto)) : [];
  const neighbours = beside.flatMap((one) => [one.offset - item.width, one.offset + one.width]);
  const margin = piece ? 0 : Math.min(JAMB, free / 2);

  /** The thing at an offset, with what is set into it. */
  const at = (offset: number): Move | undefined => {
    const place: Json = {};
    const name = kind === "opening" && typeof object.wall === "string" && object.wall.includes(".") ? `${item.room}.${side.toLowerCase()}` : side.toLowerCase();
    if ("between" in object) {
      const { between: _b, side: _s, at: _a, ...kept } = object;
      if (outside) Object.assign(place, { between: null, side: null, at: null, wall: `${item.room}.${side.toLowerCase()}`, offset });
      else Object.assign(place, kept, { wall: side.toLowerCase(), offset });
      const door = item as ResolvedOpening;
      if (door.swing === "OUTWARD" && !door.slide) place.opening = "outward";
    } else {
      if (!same) place.wall = name;
      place.offset = offset;
      if ("at" in object) place.at = null;
      if (piece && padding !== piece.padding) place.padding = padding === 0 ? null : padding;
      if (piece && offset !== piece.offset) {
        // One made for a corner of the room goes into a corner.
        if ((piece.type === "SHOWER" || piece.type === "BATHTUB") && (object.corner === "start" || object.corner === "end")) {
          place.corner = offset <= free / 2 ? "start" : "end";
          place.offset = offset <= free / 2 ? 0 : Math.round(free);
        }
      }
    }
    let patch = written(home, place);
    if (!outside) patch = mergeDeep(patch, written(keys, null));
    const edits: HandEdit[] = [outside ? { kind: "placed", keys: [...keys], place } : { kind: "rehomed", keys: [...keys], to: [...home] }];
    if (piece?.type === "CABINET" || piece?.type === "ISLAND") {
      for (const inside of placedIn(house, json)) {
        const child = inside.item as ResolvedFurniture;
        if (inside.kind !== "furniture" || !child.setInto || child.room !== piece.room || child.storey !== piece.storey || child.side !== piece.side) continue;
        if (child.offset < piece.offset || child.offset + child.width > piece.offset + piece.width || child.padding < piece.padding || child.padding + child.depth > piece.padding + piece.depth + 1) continue;
        const moved: Json = { offset: (place.offset as number) + child.offset - piece.offset };
        if (!same) moved.wall = name;
        if (padding !== piece.padding) moved.padding = padding + child.padding - piece.padding || null;
        patch = mergeDeep(patch, written(inside.keys, moved));
        edits.push({ kind: "placed", keys: inside.keys, place: moved });
      }
    }
    // The doors set into a window go along with it.
    if (item.type === "WINDOW") {
      for (const inside of placedIn(house, json)) {
        const door = inside.item as ResolvedOpening;
        if (inside.kind !== "opening" || door.inWindow !== item.location.line || "between" in (read(json, inside.keys) as Json)) continue;
        const moved: Json = { offset: door.offset + (place.offset as number) - item.offset, ...(same ? {} : { wall: name }) };
        patch = mergeDeep(patch, written(inside.keys, moved));
        edits.push({ kind: "placed", keys: inside.keys, place: moved });
      }
    }
    const move = resolved(json, patch, edits);
    if (!move) return undefined;
    const after = houseIn(move, house);
    const now = after && findPlaced(after, move.json, home);
    if (!now) return undefined;
    if (kind === "opening") {
      if (joins(plan, item.location.line) !== joins(after.plan, now.item.location.line)) return undefined;
      const had = plan.diagnostics.filter(({ code }) => WRONG.has(code)).length;
      if (after.plan.diagnostics.filter(({ code }) => WRONG.has(code)).length > had) return undefined;
    }
    return move;
  };

  // A wall may be in pieces, whose offsets run on from one to the next: where the thing came to stand tells the rest.
  let offset = same ? item.offset + target[along] - start[along] : target[along] - room.bounds[along === "x" ? "minX" : "minY"] - 50 - item.width / 2;
  let best: Move | undefined;
  const stands = (move: Move): Point => centreOf(findPlaced(houseIn(move, house)!, move.json, home)!.item);
  /** As far towards an offset it does not fit at as it goes: up to a nightstand's room, or another room's wall. */
  const nearer = (from: number, to: number): Move | undefined => {
    let found: Move | undefined;
    let [fits, not] = [0, Math.ceil(Math.abs(to - from) / STEP)];
    while (not - fits > 1) {
      const half = Math.floor((fits + not) / 2);
      const move = at(Math.round(from + Math.sign(to - from) * half * STEP));
      if (move) [found, fits] = [move, half];
      else not = half;
    }
    return found;
  };
  for (let round = 0; round < 2; round += 1) {
    const settled = settle(offset, free, margin, neighbours);
    const move = at(settled) ?? (same ? nearer(item.offset, settled) : undefined);
    if (!move) break;
    best = move;
    const off = target[along] - stands(move)[along];
    if (Math.abs(off) <= SNAP || settled <= margin || settled >= free - margin) break;
    offset = settled + off;
  }
  // A door goes back to being placed by the wall its rooms share, where that is the same place.
  if (best && "between" in object) {
    const stood = stands(best);
    for (const place of ["start", "center", "end"]) {
      const shared: Json = { at: place };
      if (item.side !== side) shared.side = side.toLowerCase();
      const move = resolved(json, written(keys, shared), [{ kind: "placed", keys: [...keys], place: shared }]);
      const after = move && houseIn(move, house);
      const now = after && findPlaced(after, move.json, keys);
      if (now && now.item.side === side && Math.hypot(centreOf(now.item).x - stood.x, centreOf(now.item).y - stood.y) <= SNAP) return move;
    }
  }
  return best;
}

/** The two ends of a door or a window along its wall, the low one first. */
export function endsOf({ start, end, side }: ResolvedOpening): Record<End, Point> {
  const along = runsAlong(side as Side);
  return start[along] <= end[along] ? { low: start, high: end } : { low: end, high: start };
}

/** Moves one end of a window to `target`, or as near as its wall and what is beside it let it. The other end stays. */
export function resizeWindow(house: House, json: Json, keys: readonly string[], end: End, target: Point): Move | undefined {
  const held = findPlaced(house, json, keys);
  if (!held || held.item.type !== "WINDOW") return undefined;
  const item = held.item as ResolvedOpening;
  const room = spaces(house.plan).find((one) => one.name === item.room && one.storey === item.storey);
  if (!room) return undefined;
  const side = item.side as Side;
  const along = runsAlong(side);
  const length = wallLength(room, side);
  const ends = endsOf(item);
  const [low, high] = [item.offset, item.offset + item.width];
  const from = end === "low" ? low : high;
  // The doors set into it stay where they are, in the window.
  const doors = placedIn(house, json).flatMap(({ kind, item: door }) => (kind === "opening" && (door as ResolvedOpening).inWindow === item.location.line ? [door] : []));
  const least = end === "low" ? Math.min(high - Math.min(NARROW, item.width), ...doors.map(({ offset }) => offset)) : Math.max(low + Math.min(NARROW, item.width), ...doors.map(({ offset, width }) => offset + width));
  const [first, last] = end === "low" ? [0, least] : [least, length];
  const still = ends[end === "low" ? "high" : "low"];

  const at = (edge: number): Move | undefined => {
    const place: Json = { offset: end === "low" ? edge : low, width: end === "low" ? high - edge : edge - low };
    if ("at" in (read(json, keys) as Json)) place.at = null;
    const move = resolved(json, written(keys, place), [{ kind: "placed", keys: [...keys], place }]);
    const after = move && houseIn(move, house);
    const now = after && (findPlaced(after, move.json, keys)?.item as ResolvedOpening | undefined);
    if (!now) return undefined;
    const stands = endsOf(now)[end === "low" ? "high" : "low"];
    if (Math.hypot(stands.x - still.x, stands.y - still.y) > 1) return undefined;
    const wrong = (plan: ResolvedPlan): number => plan.diagnostics.filter(({ code }) => WRONG.has(code)).length;
    return wrong(after.plan) > wrong(house.plan) ? undefined : move;
  };

  const asked = clamp(from + target[along] - ends[end][along], first, last);
  const usual = [JAMB, length - JAMB].find((one) => Math.abs(one - asked) <= SNAP && one >= first && one <= last);
  // The width is what comes out round.
  const to = Math.round(usual ?? clamp(end === "low" ? high - round(high - asked) : low + round(asked - low), first, last));
  if (to === from) return undefined;
  const whole = at(to);
  if (whole) return whole;
  let [fits, not] = [0, Math.ceil(Math.abs(to - from) / STEP)];
  let best: Move | undefined;
  while (not - fits > 1) {
    const middle = Math.floor((fits + not) / 2);
    const move = at(Math.round(from + Math.sign(to - from) * middle * STEP));
    if (move) [best, fits] = [move, middle];
    else not = middle;
  }
  return best;
}

export function mergeDeep(a: Json, b: Json): Json {
  const both = { ...a };
  for (const [key, value] of Object.entries(b)) both[key] = isObject(value) && isObject(both[key]) ? mergeDeep(both[key], value) : value;
  return both;
}

// ---- Grid lines

/** The position of a grid line, mm. */
export const lineAt = (plan: ResolvedPlan, { axis, index }: GridLine): number | undefined => plan.grid?.[axis][index];

/** Moves a grid line to a position, or as near to it as what stands along its walls lets it come. */
export function moveLine(house: House, json: Json, line: GridLine, target: number): Move | undefined {
  const { plan } = house;
  const from = lineAt(plan, line);
  if (from === undefined) return undefined;
  const lines = plan.grid![line.axis];
  const [below, above] = [lines[line.index - 1], lines[line.index + 1]];
  const low = below === undefined ? -Infinity : below + Math.min(APART, from - below);
  const high = above === undefined ? Infinity : above - Math.min(APART, above - from);
  const to = clamp(round(target - lines[0]!) + lines[0]!, low, high);
  if (Math.abs(to - from) < 1) return undefined;
  const whole = lineMovedTo(house, json, line, to);
  if (whole) return whole;
  // Halfway, and halfway again: the furthest it can go.
  let [fits, not] = [0, Math.ceil(Math.abs(to - from) / STEP)];
  let best: Move | undefined;
  while (not - fits > 1) {
    const middle = Math.floor((fits + not) / 2);
    const move = lineMovedTo(house, json, line, from + Math.sign(to - from) * middle * STEP);
    if (move) [best, fits] = [move, middle];
    else not = middle;
  }
  return best;
}

function lineMovedTo(house: House, json: Json, line: GridLine, to: number): Move | undefined {
  const { plan, key: top } = house;
  const { axis, index } = line;
  const from = lineAt(plan, line)!;
  const grid = read(json, [top, "grid"]);
  if (!isObject(grid)) return undefined;
  const by = to - from;
  const list = axis === "x" ? "lines_x" : "lines_y";
  const name = plan.grid!.names?.[axis][index];
  let patch: Json;
  const edits: HandEdit[] = [];
  if (name !== undefined) {
    const keys = [top, `gridline:${name}`];
    const now = read(json, [...keys, axis]);
    if (typeof now !== "number") return undefined;
    patch = written(keys, { [axis]: now + by });
    edits.push({ kind: "gridline", keys, axis, to: now + by });
  } else {
    const values = grid[list];
    if (!Array.isArray(values) || !values.every((one) => typeof one === "number")) return undefined;
    // Line 0 is always at 0: where it moves, all the others move against it.
    const moved = (values as number[]).map((value): [number, number] => [value, from === 0 ? value - by : value === from ? to : value]);
    if (from !== 0 && !values.includes(from)) return undefined;
    patch = written([top, "grid"], { [list]: moved.map(([, value]) => value) });
    edits.push({ kind: "grid", keys: [top, "grid"], list, moved: moved.filter(([was, value]) => was !== value) });
    if (from === 0) {
      for (const [key, value] of Object.entries(json[top] as Json)) {
        if (!key.startsWith("gridline:") || !isObject(value) || typeof value[axis] !== "number" || (value.from !== undefined && value.from !== 0)) continue;
        patch = mergeDeep(patch, written([top, key], { [axis]: (value[axis] as number) - by }));
        edits.push({ kind: "gridline", keys: [top, key], axis, to: (value[axis] as number) - by });
      }
    }
  }
  const follow = followers(house, json, axis, from, by);
  if (!follow) return undefined;
  for (const { keys, offset, was } of follow) {
    patch = mergeDeep(patch, written(keys, { offset }));
    edits.push({ kind: "followed", keys: [...keys, "offset"], from: was, to: offset });
  }
  const move = resolved(json, patch, edits);
  return move && inPlace(house, json, line, move);
}

/** A building is placed by a corner of its house: where that corner moved, the rest of the house stays where it was. */
function inPlace(house: House, json: Json, line: GridLine, move: Move): Move | undefined {
  const after = houseIn(move, house);
  const at = house.building && read(json, [...house.building, "at"]);
  if (!house.building && line.index === 0) {
    const by = lineAt(house.plan, { ...line, index: 1 })! - (after ? lineAt(after.plan, { ...line, index: 1 })! : 0);
    return { ...move, shift: line.axis === "x" ? { x: -by, y: 0 } : { x: 0, y: -by } };
  }
  if (!house.building || !after?.plan.grid || !Array.isArray(at)) return move;
  const still = line.index === 0 ? -1 : 0;
  const corner = ({ plan, out }: House): Point => out({ x: plan.grid!.x.at(line.axis === "x" ? still : 0)!, y: plan.grid!.y.at(line.axis === "y" ? still : 0)! });
  const [was, now] = [corner(house), corner(after)];
  const by = [Math.round(was.x - now.x), Math.round(was.y - now.y)];
  if (by.every((one) => one === 0)) return move;
  const place = { at: (at as number[]).map((value, index) => value + by[index]!) };
  return resolved(json, mergeDeep(move.patch, written(house.building, place)), [...move.edits, { kind: "placed", keys: house.building, place }]);
}

/**
 * The new offsets along the walls a grid line makes longer or shorter: what stands nearer to the wall that moves goes
 * with it, and the rest stays where it is. Offsets count from the wall's low end, whichever end moves. Undefined where
 * two pieces would come to stand in one place.
 */
function followers(house: House, json: Json, axis: Axis, from: number, by: number): { keys: string[]; offset: number; was: number }[] | undefined {
  const { plan } = house;
  const found: { keys: string[]; offset: number; was: number }[] = [];
  const all = placedIn(house, json).filter(({ keys, item }) => runsAlong(item.side as Side) === axis && !("between" in (read(json, keys) as Json)));
  for (const room of spaces(plan)) {
    const [low, high] = axis === "x" ? [room.bounds.minX, room.bounds.maxX] : [room.bounds.minY, room.bounds.maxY];
    if (low !== from && high !== from) continue;
    const longer = high === from ? by : -by;
    for (const side of SIDES.filter((one) => runsAlong(one) === axis)) {
      const length = wallLength(room, side);
      const here = all.filter(({ item }) => item.room === room.name && item.storey === room.storey && item.side === side).sort((a, b) => a.item.offset - b.item.offset);
      const runs: Placed[][] = [];
      for (const kind of ["furniture", "opening"]) {
        let end = -Infinity;
        for (const one of here.filter((each) => each.kind === kind)) {
          if (one.item.offset <= end + TOUCHING && kind === "furniture") runs.at(-1)!.push(one);
          else runs.push([one]);
          end = Math.max(end, one.item.offset + one.item.width);
        }
      }
      let filled = -Infinity;
      for (const run of runs) {
        const start = Math.min(...run.map(({ item }) => item.offset));
        const end = Math.max(...run.map(({ item }) => item.offset + item.width));
        const room = length + longer - (end - start);
        if (room < 0) continue;
        const goes = length - end < start ? start + longer : start;
        const offset = clamp(goes, 0, room);
        if (run[0]!.kind === "furniture") {
          // Free pieces may stand before one another; those against the wall may not.
          const against = run.some(({ item }) => (item as ResolvedFurniture).padding < 200);
          if (against && offset < filled - 1) return undefined;
          if (against) filled = Math.max(filled, offset + end - start);
        }
        if (offset === start) continue;
        for (const { keys, item } of run) found.push({ keys, offset: Math.round(item.offset + offset - start), was: item.offset });
      }
    }
  }
  return found;
}

// ---- Together with the model

/**
 * A patch the model wrote from the plan as it was before moves by hand, made to fit the plan as it is after them: what
 * the person moved stays where they put it, and the rest of the patch is as it was. Says what was kept.
 */
export function reconcile(patch: Json, edits: readonly HandEdit[], json: Json): { patch: Json; kept: string[] } {
  if (edits.length === 0) return { patch, kept: [] };
  const next = structuredClone(patch);
  const kept = new Set<string>();
  for (const edit of edits) {
    if (edit.kind === "origin") {
      const land = read(next, edit.keys);
      if (!isObject(land)) continue;
      const over = (point: unknown): unknown => (Array.isArray(point) ? point.map((value, index) => (typeof value === "number" ? value + edit.by[index]! : value)) : point);
      if (Array.isArray(land.points)) land.points = land.points.map(over);
      for (const value of Object.values(land)) if (isObject(value) && Array.isArray(value.at) && value.from === undefined) value.at = over(value.at);
      continue;
    }
    if (edit.kind === "followed") {
      const parent = read(next, edit.keys.slice(0, -1));
      if (isObject(parent) && parent.offset === edit.from) parent.offset = edit.to;
      continue;
    }
    if (edit.kind === "rehomed") {
      const beside = read(next, edit.keys.slice(0, -1));
      const own = edit.keys.at(-1)!;
      if (!isObject(beside) || !(own in beside)) continue;
      const theirs = beside[own];
      delete beside[own];
      const room = edit.to.at(-2)!;
      // With its room gone the door is too.
      if (room in beside && !isObject(beside[room])) continue;
      const inside = (beside[room] ??= {}) as Json;
      const rest = isObject(theirs) ? Object.fromEntries(Object.entries(theirs).filter(([key]) => !(PLACE as readonly string[]).includes(key))) : theirs;
      if (isObject(theirs) && Object.keys(rest as Json).length < Object.keys(theirs).length) kept.add(`/${edit.to.join("/")}`);
      inside[edit.to.at(-1)!] = rest;
      continue;
    }
    const object = read(next, edit.keys);
    if (!isObject(object)) continue;
    const pointer = `/${edit.keys.join("/")}`;
    if (edit.kind === "placed") {
      const now = read(json, edit.keys);
      if (!isObject(now)) continue;
      for (const key of "width" in edit.place ? [...PLACE, "width"] : PLACE) {
        if (!(key in object)) continue;
        if (JSON.stringify(object[key]) !== JSON.stringify(now[key] ?? null)) kept.add(pointer);
        object[key] = now[key] ?? null;
      }
    } else if (edit.kind === "gridline") {
      if (edit.axis in object && object[edit.axis] !== edit.to) {
        object[edit.axis] = edit.to;
        kept.add(pointer);
      }
    } else if (edit.kind === "corners") {
      if (!Array.isArray(object.points)) continue;
      const sameShape = object.points.length === edit.count;
      object.points = object.points.map((point: unknown, index) => {
        const moved = edit.moved.find((one) => (sameShape ? one.index === index : JSON.stringify(one.from) === JSON.stringify(point)));
        if (!moved || !Array.isArray(point)) return point;
        kept.add(`${pointer}/points`);
        // Moved to the right by hand and up by the model is both.
        return point.map((value: unknown, axis) => (moved.from[axis] === moved.to[axis] ? value : moved.to[axis]));
      });
    } else if (Array.isArray(object[edit.list])) {
      const to = new Map(edit.moved);
      const lines = object[edit.list] as unknown[];
      if (lines.some((value) => to.has(value as number))) kept.add(`${pointer}/${edit.list}`);
      object[edit.list] = lines.map((value) => to.get(value as number) ?? value);
    }
  }
  return { patch: next, kept: [...kept] };
}
