// What a person has selected, whichever view they clicked it in: which thing of the plan a solid of the 3D model is, where
// a selected thing stands in the model, and how a selection goes on when the plan changes under it.

import type { ResolvedPlan } from "@plandl/core";
import type { Scene3D, Solid } from "@plandl/3d";
import { houses, placedIn, read, sameKeys, spacesIn } from "./hand.ts";
import type { End, House, Point } from "./hand.ts";
import { movedHome } from "./home.ts";
import { outdoors } from "./hand-plot.ts";
import type { Json } from "./plan.ts";

/** What is selected or moved, in a form that still finds it once the plan has changed. */
export type Held =
  | { kind: "placed"; house: string; keys: string[] }
  /** One end of a window, which makes it wider or narrower. */
  | { kind: "end"; house: string; keys: string[]; end: End }
  /** Selected, and never moved: a press on it moves the drawing. */
  | { kind: "room"; house: string; keys: string[] }
  | { kind: "line"; house: string; axis: "x" | "y"; index: number }
  | { kind: "outdoor"; keys: string[] }
  | { kind: "edge"; index: number }
  | { kind: "corner"; index: number };

export const idOf = (house: House): string => `${house.key} ${house.placement?.name ?? ""}`;
export const same = (a: Held | undefined, b: Held | undefined): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Where a click meets the model, mm, and which way the face it meets looks. */
export interface Hit {
  solid: Solid | undefined;
  at: { x: number; y: number; z: number };
  facing: { x: number; y: number; z: number };
}

/** A block to draw round what is selected in the model, mm; a flat one lies on the floor. */
export interface Mark {
  footprint: Point[];
  bottom: number;
  top: number;
  storey: number;
}

/** A wall stands at most this far from the grid line it is on, mm: an outer one is beside it. */
const BESIDE = 400;
const LINED = /^(furniture|window|door|curtains|mat|well|opening)@(\d+)/;

type Box = { minX: number; maxX: number; minY: number; maxY: number };
const boxOf = (points: readonly Point[]): Box => ({ minX: Math.min(...points.map(({ x }) => x)), maxX: Math.max(...points.map(({ x }) => x)), minY: Math.min(...points.map(({ y }) => y)), maxY: Math.max(...points.map(({ y }) => y)) });
const cornersOf = ({ minX, maxX, minY, maxY }: Box): Point[] => [{ x: minX, y: minY }, { x: maxX, y: minY }, { x: maxX, y: maxY }, { x: minX, y: maxY }];
const wider = ({ minX, maxX, minY, maxY }: Box, by: number): Box => ({ minX: minX - by, maxX: maxX + by, minY: minY - by, maxY: maxY + by });
const within = ({ minX, maxX, minY, maxY }: Box, { x, y }: Point): boolean => x >= minX && x <= maxX && y >= minY && y <= maxY;

/** The storeys under the ground: on a plot the model counts a house's storeys from the one above them. */
const below = ({ plan, placement }: House): number => (placement ? Math.max(0, (plan.storeys ?? []).findIndex(({ basement }) => !basement)) : 0);

/** The house a solid is of, and the solid's name in it. */
function partOf(id: string, all: readonly House[]): { house: House; part: string } | undefined {
  for (const house of all) {
    const before = house.placement ? `${house.placement.name}/` : "";
    if (id.startsWith(before)) return { house, part: id.slice(before.length) };
  }
  return undefined;
}

/** The thing of the plan that was clicked in the model: the same as a press on it on the drawing selects. */
export function heldAt({ solid, at, facing }: Hit, plan: ResolvedPlan, json: Json): Held | undefined {
  if (!solid) return undefined;
  const all = houses(plan, json);
  const found = plan.plot && !solid.id.includes("/") ? undefined : partOf(solid.id, all);
  if (!found) return onLand(solid, at, plan, json);
  const { house, part } = found;
  const own = placedAt(house, part, json);
  if (own) return { kind: "placed", house: idOf(house), keys: own };
  const under = facing.z < -0.5;
  if (part.startsWith("wall:")) {
    const wall = lineOf(house, solid, facing);
    if (wall) return wall;
  }
  const named = partOfRoom(house, solid, part, json);
  if (named) return named;
  // A roof is the house's, and so is a chimney over it. Seen from below a roof is the ceiling of a room.
  const room = (solid.kind === "roof" && !under) || /^(chimney|vent)@\d+:(stack|cap|pot|post)/.test(part) ? undefined : roomAt(house, solid, { x: at.x + facing.x * 200, y: at.y + facing.y * 200 }, under, json);
  if (room) return room;
  return house.building && read(json, house.building) ? { kind: "outdoor", keys: house.building } : undefined;
}

/** The keys to the furniture, door or window a solid is part of. The model names it by its line in the turned plan. */
function placedAt(house: House, part: string, json: Json): string[] | undefined {
  const [, kind, line] = LINED.exec(part) ?? [];
  if (!kind) return undefined;
  const list = kind === "furniture" ? "furniture" : "openings";
  const drawn: readonly { location: { line: number } }[] = (house.placement?.plan ?? house.plan)[list];
  const item = house.plan[list][drawn.findIndex(({ location }) => location.line === Number(line))];
  return item && placedIn(house, json).find((one) => one.item.type === item.type && one.item.location.line === item.location.line)?.keys;
}

/** What is named for its stair or terrace, or stands at a terrace's edge: its steps, walls, railings, posts and roof. */
function partOfRoom(house: House, { id, kind, storey, footprint }: Solid, part: string, json: Json): Held | undefined {
  const [, sort, line] = /^(steps|railing)@(\d+)/.exec(part) ?? [];
  const drawn = house.placement?.plan ?? house.plan;
  const at = <T extends { location: { line: number } }>(all: readonly T[] | undefined): T | undefined => all?.find(({ location }) => location.line === Number(line));
  const name = /^(?:stair|terrace-roof):([^:]+):/.exec(part)?.[1] ?? (sort === "steps" ? at(drawn.steps)?.terrace : sort === "railing" ? at(drawn.railings)?.terrace : undefined);
  const level = house.plan.storeys?.[storey + below(house)]?.name;
  const rooms = spacesIn(house, json).filter(({ room }) => level === undefined || room.storey === undefined || room.storey === level);
  const middle = boxOf(footprint.map(house.in));
  const found = name !== undefined
    ? (rooms.find(({ room }) => room.name === name) ?? spacesIn(house, json).find(({ room }) => room.name === name))
    : kind === "post" && id.includes("column") ? rooms.find(({ keys, room }) => keys.at(-1)!.startsWith("terrace:") && within(wider(room.bounds, BESIDE), { x: (middle.minX + middle.maxX) / 2, y: (middle.minY + middle.maxY) / 2 })) : undefined;
  return found && { kind: "room", house: idOf(house), keys: found.keys };
}

/** The grid line a piece of a wall is on. The model numbers the pieces as the plan does its walls; a corner between two walls goes by the side clicked. */
function lineOf(house: House, { id, footprint, storey }: Solid, facing: Point = { x: 0, y: 0 }): Extract<Held, { kind: "line" }> | undefined {
  const { grid } = house.plan;
  if (!grid) return undefined;
  const box = boxOf(footprint.map(house.in));
  const drawn = house.placement?.plan ?? house.plan;
  const level = drawn.storeys?.[storey + below(house)]?.name;
  const wall = drawn.walls.filter((one) => one.thickness > 0 && (level === undefined || one.storey === level))[Number(/wall:[^:]*:(\d+)/.exec(id)?.[1] ?? NaN)];
  const centre = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
  const [here, there] = [{ x: 0, y: 0 }, wall ? { x: wall.end.y - wall.start.y, y: wall.start.x - wall.end.x } : { x: facing.x * 100, y: facing.y * 100 }].map(house.in) as [Point, Point];
  const side = Math.abs(there.x - here.x) >= Math.abs(there.y - here.y);
  // Of the walls that meet in a corner, the one on that side, or else the one there is.
  const stands = (up: boolean): boolean => house.plan.walls.some((one) => one.thickness > 0 && (level === undefined || one.storey === level)
    && Math.abs(up ? one.start.x - one.end.x : one.start.y - one.end.y) < 1 && fromSegment(one.start, one.end, centre) < BESIDE);
  const on = (up: boolean): Extract<Held, { kind: "line" }> | undefined => {
    const [axis, middle] = up ? ["x" as const, centre.x] : ["y" as const, centre.y];
    const index = nearest(grid[axis], (line) => Math.abs(line - middle));
    return index !== undefined && Math.abs(grid[axis][index]! - middle) <= BESIDE ? { kind: "line", house: idOf(house), axis, index } : undefined;
  };
  if (wall) return on(side);
  return (stands(side) ? on(side) : undefined) ?? (stands(!side) ? on(!side) : undefined);
}

function nearest<T>(items: readonly T[], far: (item: T) => number): number | undefined {
  let best: number | undefined;
  items.forEach((item, index) => { if (best === undefined || far(item) < far(items[best]!)) best = index; });
  return best;
}

function roomAt(house: House, { id, storey, ceiling, kind }: Solid, at: Point, under: boolean, json: Json): Held | undefined {
  const { storeys } = house.plan;
  // The floor over a room is its ceiling, and counts to the storey above, unless nothing is above.
  const level = storey + below(house) - (under && kind === "slab" && !ceiling && !id.includes(":over:") ? 1 : 0);
  const name = storeys?.[level]?.name;
  const point = house.in(at);
  const rooms = spacesIn(house, json).filter(({ room }) => (name === undefined || room.storey === undefined || room.storey === name) && within(room.bounds, point));
  const size = ({ minX, maxX, minY, maxY }: Box): number => (maxX - minX) * (maxY - minY);
  const index = nearest(rooms, ({ room }) => size(room.bounds));
  return index === undefined ? undefined : { kind: "room", house: idOf(house), keys: rooms[index]!.keys };
}

function onLand({ id, kind }: Solid, at: Point, plan: ResolvedPlan, json: Json): Held | undefined {
  if (!plan.plot) return undefined;
  const all = outdoors(plan, json);
  const line = Number(/^(?:furniture|gate)@(\d+)/.exec(id)?.[1] ?? NaN);
  const name = id.includes("/") ? id.split("/")[0] : /^socket:(.+)$/.exec(id)?.[1];
  const one = all.find((each) => each.line === line) ?? all.find(({ kind: sort, keys }) => sort === "building" && keys.at(-1)!.split(":")[1] === name);
  if (one) return { kind: "outdoor", keys: one.keys };
  if (id.startsWith("fence:")) {
    const index = nearest(plan.plot.edges, ({ start, end }) => fromSegment(start, end, at));
    return index === undefined ? undefined : { kind: "edge", index };
  }
  // The lawn, a path and what lies past the fence are nothing to select, as on the drawing.
  if (kind === "slab") return undefined;
  const over = all.find((each) => each.kind === "building" && within(boxOf(each.outline), at));
  return over && { kind: "outdoor", keys: over.keys };
}

export function fromSegment(a: Point, b: Point, { x, y }: Point): number {
  const length = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
  const share = length === 0 ? 0 : Math.max(0, Math.min(1, ((x - a.x) * (b.x - a.x) + (y - a.y) * (b.y - a.y)) / length));
  return Math.hypot(x - a.x - share * (b.x - a.x), y - a.y - share * (b.y - a.y));
}

/** Where a selected thing stands in the model, to draw round it there; nothing when the model has none of it. */
export function marksOf(held: Held, scene: Scene3D, plan: ResolvedPlan, json: Json): Mark[] {
  if (held.kind === "edge" || held.kind === "corner") {
    const { plot } = plan;
    if (!plot) return [];
    const storey = scene.groundStorey ?? 0;
    if (held.kind === "corner") {
      const at = plot.points[held.index];
      return at ? [{ footprint: cornersOf(wider(boxOf([at]), 150)), bottom: 0, top: 1400, storey }] : [];
    }
    const edge = plot.edges[held.index];
    const along = edge ? scene.solids.filter(({ id, footprint }) => id.startsWith("fence:") && footprint.every((point) => fromSegment(edge.start, edge.end, point) < 250)) : [];
    return along.filter(({ id }) => !id.includes(":post:")).map(({ footprint, bottom, top }) => ({ footprint, bottom, top, storey }));
  }
  if (held.kind === "outdoor") {
    const one = outdoors(plan, json).find(({ keys }) => sameKeys(keys, held.keys));
    if (!one) return [];
    const storey = scene.groundStorey ?? 0;
    // Round the foot of a house: a box round all of it would hide it.
    if (one.kind === "building") return [{ footprint: cornersOf(wider(boxOf(one.outline), 350)), bottom: 0, top: 60, storey }];
    return whole(scene.solids.filter(({ id }) => id === `furniture@${one.line}` || id.startsWith(`furniture@${one.line}:`) || id === `gate@${one.line}`));
  }
  const house = houses(plan, json).find((one) => idOf(one) === held.house);
  if (!house) return [];
  const before = house.placement ? `${house.placement.name}/` : "";
  const own = scene.solids.filter(({ id }) => id.startsWith(before)).map((solid) => ({ solid, part: solid.id.slice(before.length) }));
  if (held.kind === "line") return wallMarks(held, house, own.filter(({ part }) => part.startsWith("wall:")).map(({ solid }) => solid));
  if (held.kind === "room") {
    const space = spacesIn(house, json).find(({ keys }) => sameKeys(keys, held.keys));
    if (!space) return [];
    // Clear of the walls, which stand on its edges.
    const footprint = cornersOf(wider(boxOf(cornersOf(space.room.bounds).map(house.out)), -80));
    const middle = house.out({ x: (space.room.bounds.minX + space.room.bounds.maxX) / 2, y: (space.room.bounds.minY + space.room.bounds.maxY) / 2 });
    const storey = Math.max(0, (house.plan.storeys ?? []).findIndex(({ name }) => name === space.room.storey)) - below(house);
    const floors = own.filter(({ solid }) => solid.kind === "slab" && solid.storey === storey && !solid.ceiling && within(boxOf(solid.footprint), middle)).map(({ solid }) => solid.top);
    const floor = floors.length > 0 ? Math.max(...floors) : scene.storeys[storey]?.elevation ?? 0;
    return [{ footprint, bottom: floor, top: floor, storey }];
  }
  const item = placedIn(house, json).find(({ keys }) => sameKeys(keys, held.keys))?.item;
  const list = item && "faces" in item ? "openings" : "furniture";
  const drawn = (house.placement?.plan ?? house.plan)[list];
  const names = new Set(house.plan[list].flatMap(({ type, location }, index) => (item && type === item.type && location.line === item.location.line ? [`${drawn[index]?.location.line}`] : [])));
  const kinds = list === "furniture" ? /^furniture@(\d+)/ : /^(?:window|door)@(\d+)/;
  const [mark, ...more] = whole(own.filter(({ part }) => names.has(kinds.exec(part)?.[1] ?? "") && !part.includes(":guard")).map(({ solid }) => solid));
  if (!item || !mark || !("faces" in item)) {
    if (mark || !item || "footprint" in item) return mark ? [mark, ...more] : [];
    // An opening without a door has nothing in it to go round.
    return [{ footprint: openingOf(item, house), bottom: 0, top: 2100, storey: Math.max(0, (house.plan.storeys ?? []).findIndex(({ name }) => name === item.storey)) - below(house) }].map((one) => {
      const floor = scene.storeys[one.storey]?.elevation ?? 0;
      return { ...one, bottom: floor, top: floor + one.top };
    });
  }
  // As thick as its wall, or it would lie hidden in it.
  return [{ ...mark, footprint: openingOf(item, house) }];
}

/** Which way is out of a room through the wall on each of its sides. */
const OUT: Partial<Record<string, Point>> = { TOP: { x: 0, y: 1 }, BOTTOM: { x: 0, y: -1 }, LEFT: { x: -1, y: 0 }, RIGHT: { x: 1, y: 0 } };

/** A door's or a window's place in its wall, from face to face. */
function openingOf({ start, end, side, faces }: Extract<ReturnType<typeof placedIn>[number]["item"], { faces: unknown }>, house: House): Point[] {
  const out = OUT[side] ?? { x: 0, y: 0 };
  const off = ({ x, y }: Point, by: number): Point => ({ x: x + out.x * by, y: y + out.y * by });
  return [off(start, faces.outside), off(end, faces.outside), off(end, -faces.inside), off(start, -faces.inside)].map(house.out);
}

/** One block for a thing of several solids: a door with its frame, a tree with its trunk. A table is marked without its chairs. */
function whole(solids: readonly Solid[]): Mark[] {
  const main = solids.filter(({ id }) => !/:(chair|nightstand|bench|wing|wall)(:|$)/.test(id));
  const [first] = main;
  if (!first) return [];
  const outline = main.length === 1 ? first.footprint : cornersOf(boxOf(main.flatMap(({ footprint }) => footprint)));
  const wings = solids.filter(({ id }) => /:wing(:|$)/.test(id)).map(({ footprint, bottom, top, storey }) => ({ footprint, bottom, top, storey }));
  return [{ footprint: outline, bottom: Math.min(...main.map(({ bottom }) => bottom)), top: Math.max(...main.map(({ top }) => top)), storey: first.storey }, ...wings];
}

/** The walls on a grid line, joined over their doors and windows into as few blocks as there are gaps between them. */
function wallMarks({ axis, index }: Extract<Held, { kind: "line" }>, house: House, walls: readonly Solid[]): Mark[] {
  const [from, to] = axis === "x" ? (["minY", "maxY"] as const) : (["minX", "maxX"] as const);
  // The corners between walls are not theirs alone: they go along where walls on both sides are joined over them.
  const mine = walls.filter((solid) => !solid.id.includes(":join:") && lineOf(house, solid)?.axis === axis && lineOf(house, solid)?.index === index)
    .map(({ footprint, bottom, top, storey }) => ({ box: boxOf(footprint.map(house.in)), bottom, top, storey }));
  const joined: typeof mine = [];
  for (const one of mine.sort((a, b) => a.storey - b.storey || a.box[from] - b.box[from])) {
    const last = joined.at(-1);
    if (last && last.storey === one.storey && one.box[from] <= last.box[to] + 350) {
      last.box = boxOf([...cornersOf(last.box), ...cornersOf(one.box)]);
      last.bottom = Math.min(last.bottom, one.bottom);
      last.top = Math.max(last.top, one.top);
    } else joined.push({ ...one });
  }
  return joined.map(({ box, ...rest }) => ({ ...rest, footprint: cornersOf(boxOf(cornersOf(box).map(house.out))) }));
}

// ---- As the plan changes

/** Lines, fences and corners have no names, only places: how many there are, and where this one is. */
interface Place {
  count: number;
  at: Point;
}

function placesOf(held: Held, plan: ResolvedPlan, json: Json): Point[] | undefined {
  if (held.kind === "corner") return plan.plot?.points.map(({ x, y }) => ({ x, y }));
  if (held.kind === "edge") return plan.plot?.edges.map(({ start, end }) => ({ x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 }));
  if (held.kind !== "line") return undefined;
  const house = houses(plan, json).find((one) => idOf(one) === held.house);
  return house?.plan.grid?.[held.axis].map((at) => ({ x: at, y: 0 }));
}

interface Chosen {
  held: Held;
  place: Place | undefined;
}

/** The one thing that is selected. It goes when its thing is removed, and comes back when that is undone. */
export class Selection {
  private now: Chosen | undefined;
  private lost: Chosen | undefined;

  get held(): Held | undefined {
    return this.now?.held;
  }

  choose(held: Held | undefined, plan: ResolvedPlan | undefined, json: Json): void {
    this.lost = undefined;
    this.now = held && plan ? { held, place: Selection.place(held, plan, json) } : undefined;
  }

  /** The plan has changed; `there` says whether a thing is still in it. */
  follow(plan: ResolvedPlan | undefined, json: Json, there: (held: Held) => boolean, undone: boolean): void {
    const sought = this.now ?? (undone ? this.lost : undefined);
    const held = sought && plan && Selection.again(sought, plan, json);
    this.now = held && there(held) ? { held, place: Selection.place(held, plan, json) } : undefined;
    // Only the next undo or redo brings it back: later it would come as a surprise.
    this.lost = this.now ? undefined : sought ?? (undone ? this.lost : undefined);
  }

  private static place(held: Held, plan: ResolvedPlan, json: Json): Place | undefined {
    const all = placesOf(held, plan, json);
    const at = all && "index" in held ? all[held.index] : undefined;
    return all && at && { count: all.length, at };
  }

  /** The same thing in the changed plan. With one line more or fewer, the line at the same place is the same. */
  private static again({ held, place }: Chosen, plan: ResolvedPlan, json: Json): Held | undefined {
    if (held.kind === "placed" && read(json, held.keys) === undefined) return { ...held, keys: movedHome(json, held.keys) ?? held.keys };
    if (!("index" in held) || !place) return held;
    const all = placesOf(held, plan, json);
    if (!all) return undefined;
    if (all.length === place.count) return held;
    const index = all.findIndex(({ x, y }) => Math.hypot(x - place.at.x, y - place.at.y) < 1);
    return index < 0 ? undefined : { ...held, index };
  }
}
