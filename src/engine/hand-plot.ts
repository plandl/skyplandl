// Moving things on the land by hand: its corners and edges, which is its size, the buildings, carports and pools, the
// gates, and the trees, plants and furniture of the garden. The paths have no place of their own: the compiler leads
// them from the gate to the door again after every move.

import type { ResolvedFurniture, ResolvedPlan, ResolvedSocket } from "@plandl/core";
import { mergeDeep, read, resolved, written } from "./hand.ts";
import type { HandEdit, Move, Point } from "./hand.ts";
import { plotKey } from "./house.ts";
import { isObject } from "./plan.ts";
import type { Json } from "./plan.ts";

/** Everything on the land is put on this grid, mm. */
const STEP = 100;
/** A piece drawn this far out from what it stands along, mm, is let go of it and stands by itself. */
const LOOSE = 2500;

export interface Box {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface Outdoor {
  kind: "garden" | "building" | "gate";
  keys: string[];
  /** Its outline on the drawing. */
  outline: Point[];
  /** Round: a tree's crown, a bush. */
  round: boolean;
  /** The compiler's line for it, by which the 3D model names it too. */
  line: number;
  /** What its size is measured over: a building's outer walls, a carport's roofed ground, a pool's water. */
  sized?: Box;
}

const round = (value: number): number => Math.round(value / STEP) * STEP;
const middle = (outline: readonly Point[]): Point => ({ x: outline.reduce((sum, { x }) => sum + x, 0) / outline.length, y: outline.reduce((sum, { y }) => sum + y, 0) / outline.length });
export const middleOf = ({ outline }: Outdoor): Point => middle(outline);

/**
 * The rectangle a building's size is that of, outer face to outer face of its outer walls, as it is turned on the land.
 * Its `bounds` are the ground it takes up, with its terraces, and a pool's have the deck round it: those are not counted.
 */
function sizedOf(plan: ResolvedPlan, { name, size: [width, depth], bounds }: ResolvedSocket): Box {
  const placement = plan.plans?.find((one) => one.name === name);
  const walls = placement?.plan.grid?.outerBounds;
  if (placement && walls) {
    const { x, y } = placement.offset;
    return { minX: walls.minX + x, maxX: walls.maxX + x, minY: walls.minY + y, maxY: walls.maxY + y };
  }
  // A house without outer walls is as large as its ground.
  if (width <= 0 || depth <= 0) return { ...bounds };
  const [x, y] = [(bounds.minX + bounds.maxX) / 2, (bounds.minY + bounds.maxY) / 2];
  return { minX: x - width / 2, maxX: x + width / 2, minY: y - depth / 2, maxY: y + depth / 2 };
}

/** What stands on the land, each with the JSON it was read from: the n-th of its kind in the file is the n-th resolved. */
export function outdoors(plan: ResolvedPlan, json: Json): Outdoor[] {
  const key = plotKey(json);
  const land = key && json[key];
  if (!key || !isObject(land) || !plan.plot) return [];
  const keysOf = (kind: string): string[][] => Object.keys(land).filter((one) => (one === kind || one.startsWith(`${kind}:`)) && isObject(land[one])).map((one) => [key, one]);
  const found: Outdoor[] = [];
  const pair = <T extends { location: { line: number } }>(kind: string, items: readonly T[], make: (item: T) => Pick<Outdoor, "kind" | "outline" | "round" | "sized">): void => {
    const keys = keysOf(kind);
    if (keys.length !== items.length) return;
    [...items].sort((a, b) => a.location.line - b.location.line).forEach((item, index) => found.push({ keys: keys[index]!, line: item.location.line, ...make(item) }));
  };
  for (const type of new Set(plan.furniture.map((one) => one.type))) {
    pair(type.toLowerCase(), plan.furniture.filter((one) => one.type === type), ({ footprint }: ResolvedFurniture) => ({ kind: "garden", outline: footprint, round: type === "TREE" || type === "BUSH" }));
  }
  for (const type of ["BUILDING", "CARPORT", "POOL"] as const) {
    pair(type.toLowerCase(), (plan.sockets ?? []).filter((one) => one.type === type), (socket) => {
      const { minX, maxX, minY, maxY } = socket.bounds;
      return { kind: "building", outline: [{ x: minX, y: minY }, { x: maxX, y: minY }, { x: maxX, y: maxY }, { x: minX, y: maxY }], round: false, sized: sizedOf(plan, socket) };
    });
  }
  pair("gate", plan.plot.gates, ({ start, end, inward }) => ({ kind: "gate", outline: [start, end, { x: end.x + inward.x * 300, y: end.y + inward.y * 300 }, { x: start.x + inward.x * 300, y: start.y + inward.y * 300 }], round: false }));
  return found;
}

const find = (plan: ResolvedPlan, json: Json, keys: readonly string[]): Outdoor | undefined => outdoors(plan, json).find((one) => one.keys.join("/") === keys.join("/"));

/** The furthest a thing gets from where it is towards `by`: all the way, along one of the two directions, or part of it. */
function furthest(by: Point, move: (by: Point) => Move | undefined): Move | undefined {
  for (const one of [by, { x: by.x, y: 0 }, { x: 0, y: by.y }]) {
    if (Math.hypot(one.x, one.y) < 1) continue;
    const whole = move(one);
    if (whole) return whole;
  }
  let best: Move | undefined;
  let [fits, not] = [0, 1];
  for (let halves = 0; halves < 5; halves += 1) {
    const share = (fits + not) / 2;
    const part = { x: round(by.x * share), y: round(by.y * share) };
    const found = part.x === 0 && part.y === 0 ? undefined : move(part);
    if (found) [best, fits] = [found, share];
    else not = share;
  }
  return best;
}

/** Moves a building, a gate or a piece of the garden so that its middle comes to `target`, or as near as it fits. */
export function moveOutdoor(plan: ResolvedPlan, json: Json, keys: readonly string[], target: Point): Move | undefined {
  const held = find(plan, json, keys);
  const object = read(json, keys);
  if (!held || !isObject(object)) return undefined;
  if (held.kind === "gate") return moveGate(plan, json, held, object, target);
  const now = middleOf(held);
  const by = { x: round(target.x - now.x), y: round(target.y - now.y) };
  const put = (place: Json): Move | undefined => resolved(json, written(keys, place), [{ kind: "placed", keys: [...keys], place }]);
  if (Array.isArray(object.at)) {
    const at = object.at as [number, number];
    return furthest(by, ({ x, y }) => put({ at: [Math.round(at[0] + x), Math.round(at[1] + y)] }));
  }
  return moveAlong(plan, json, held, object, target, put);
}

/** A piece along a fence, a path or a house: its offset along it and its padding out from it, as far as it is near. */
function moveAlong(plan: ResolvedPlan, json: Json, held: Outdoor, object: Json, target: Point, put: (place: Json) => Move | undefined): Move | undefined {
  const { offset, padding = 0 } = object as { offset: number; padding?: number };
  if (typeof offset !== "number" || typeof padding !== "number") return undefined;
  const from = middleOf(held);
  /** Which way a piece goes on the drawing as a length grows: found by trying it, for a wall of any slope. */
  const way = (place: (by: number) => Json): Point | undefined => {
    for (const by of [100, -100]) {
      const move = put(place(by));
      const now = move && find(move.plan, move.json, held.keys);
      if (now) return { x: (middleOf(now).x - from.x) / by, y: (middleOf(now).y - from.y) / by };
    }
    return undefined;
  };
  const along = way((by) => ({ offset: Math.max(0, offset + by) }));
  if (!along || Math.hypot(along.x, along.y) < 0.5) return undefined;
  const size = Math.hypot(along.x, along.y);
  const unit = { x: along.x / size, y: along.y / size };
  const outline = held.outline;
  // Out from the wall: from the edge of the piece at its back to the one in front.
  const out = outline.length === 4 ? { x: (outline[3]!.x - outline[0]!.x), y: (outline[3]!.y - outline[0]!.y) } : { x: -unit.y, y: unit.x };
  const deep = Math.hypot(out.x, out.y) || 1;
  const by = { x: target.x - from.x, y: target.y - from.y };
  const goes = by.x * unit.x + by.y * unit.y;
  const rises = (by.x * out.x + by.y * out.y) / deep;
  if (padding + rises > LOOSE || (padding + rises < -1000 && plan.plot)) {
    const loose = put({ at: [round(target.x), round(target.y)], wall: null, offset: null, padding: null });
    if (loose) return loose;
  }
  const place = (share: number): Move | undefined => put({ offset: Math.max(0, round(offset + goes * share)), padding: Math.max(0, round(padding + rises * share)) });
  return place(1) ?? place(0.75) ?? place(0.5) ?? place(0.25);
}

function moveGate(plan: ResolvedPlan, json: Json, held: Outdoor, object: Json, target: Point): Move | undefined {
  const edges = plan.plot!.edges.map((edge) => {
    const unit = { x: (edge.end.x - edge.start.x) / edge.length, y: (edge.end.y - edge.start.y) / edge.length };
    const along = Math.max(0, Math.min(edge.length, (target.x - edge.start.x) * unit.x + (target.y - edge.start.y) * unit.y));
    const away = Math.hypot(target.x - edge.start.x - unit.x * along, target.y - edge.start.y - unit.y * along);
    // It stays in its own fence until it is clearly nearer to another.
    return { edge, along, away: away - (edge.index === object.edge ? 1000 : 0) };
  });
  const { edge, along } = edges.sort((a, b) => a.away - b.away)[0]!;
  const width = Math.hypot(held.outline[1]!.x - held.outline[0]!.x, held.outline[1]!.y - held.outline[0]!.y);
  const offset = Math.max(0, Math.min(Math.floor(edge.length - width), round(along - width / 2)));
  const place: Json = { offset, ...(edge.index === object.edge ? {} : { edge: edge.index }) };
  return resolved(json, written(held.keys, place), [{ kind: "placed", keys: held.keys, place }]);
}

// ---- The land's own size

/** Moves a corner of the land (`index` from 0), or with `edge` the whole edge that starts there, straight out or in. */
export function moveLand(plan: ResolvedPlan, json: Json, index: number, edge: boolean, by: Point): Move | undefined {
  const key = plotKey(json);
  const land = key && json[key];
  if (!key || !isObject(land) || !plan.plot || !Array.isArray(land.points)) return undefined;
  const points = land.points as [number, number][];
  const held = edge ? [index, (index + 1) % points.length] : [index];
  let way = by;
  if (edge) {
    const { inward } = plan.plot.edges[index]!;
    const out = by.x * inward.x + by.y * inward.y;
    way = { x: inward.x * out, y: inward.y * out };
  }
  return furthest({ x: round(way.x), y: round(way.y) }, (step) => {
    const moved = points.map(([x, y], one): [number, number] => (held.includes(one) ? [x + step.x, y + step.y] : [x, y]));
    // Nothing on the land lies below 0: a fence moved past it moves the land's origin instead.
    const origin = [0, 1].map((axis) => -Math.min(0, ...moved.map((point) => point[axis]!))) as [number, number];
    const over = ([x, y]: [number, number]): [number, number] => [x + origin[0], y + origin[1]];
    const edits: HandEdit[] = [];
    let patch = written([key], { points: moved.map(over) });
    if (origin[0] !== 0 || origin[1] !== 0) {
      edits.push({ kind: "origin", keys: [key], by: origin });
      for (const [name, value] of Object.entries(land)) {
        if (isObject(value) && Array.isArray(value.at) && value.from === undefined) patch = mergeDeep(patch, written([key, name], { at: over(value.at as [number, number]) }));
      }
    }
    edits.push({ kind: "corners", keys: [key], count: points.length, moved: held.map((one) => ({ index: one, from: over(points[one]!), to: over(moved[one]!) })) });
    const move = resolved(json, patch, edits);
    return move && { ...move, shift: { x: origin[0], y: origin[1] } };
  });
}
