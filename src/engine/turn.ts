// Turns and mirrors a whole plan, so that its file says what is drawn: "left" in it is left on the screen, for the model
// and for a move by hand. PlanDL's orientPlan does it. Where merged rooms have a wall in several stretches, orientPlan
// (0.13.0) can count an offset from the wrong stretch, and the piece lands elsewhere or outside. So every piece is
// compared with where it stood, and put there.

import { formatPlan, orientPlan, pickOption, resolveSource } from "@plandl/core";
import { FIXED_FURNITURE } from "@plandl/core/internal";
import type { FurnitureType, ResolvedPlan } from "@plandl/core";
import { groupsPicking, isThere, optionsOf, pickedIn, wallsVary } from "./options.ts";
import { isObject, pointerKeys } from "./plan.ts";
import type { Json } from "./plan.ts";

export type Side = "top" | "right" | "bottom" | "left";
/** Mirrored left to right first, then turned clockwise by quarter turns. */
export interface Turn {
  quarters: number;
  mirror: boolean;
}

const ROUND: readonly Side[] = ["top", "right", "bottom", "left"];
const ACROSS: Turn = { quarters: 2, mirror: false };
const ALONG: Record<Side, "x" | "y"> = { top: "x", bottom: "x", left: "y", right: "y" };

export function sideAfter(side: Side, { quarters, mirror }: Turn): Side {
  const from = mirror && ALONG[side] === "y" ? ROUND[(ROUND.indexOf(side) + 2) % 4]! : side;
  return ROUND[(ROUND.indexOf(from) + (((quarters % 4) + 4) % 4)) % 4]!;
}

interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface Piece {
  side: Side;
  box: Box;
  /** The space whose wall an opening is measured on. */
  room?: string;
}

const boxOf = (points: readonly { x: number; y: number }[]): Box => ({
  minX: Math.min(...points.map(({ x }) => x)),
  minY: Math.min(...points.map(({ y }) => y)),
  maxX: Math.max(...points.map(({ x }) => x)),
  maxY: Math.max(...points.map(({ y }) => y))
});

/** A box about (0, 0) after the turn. */
function turnBox(box: Box, { quarters, mirror }: Turn): Box {
  let { minX, minY, maxX, maxY } = mirror ? { ...box, minX: -box.maxX, maxX: -box.minX } : box;
  for (let done = 0; done < ((quarters % 4) + 4) % 4; done += 1) [minX, minY, maxX, maxY] = [minY, -maxX, maxY, -minX];
  return { minX, minY, maxX, maxY };
}

interface Read {
  plan: ResolvedPlan;
  pieces: Map<string, Piece>;
  /** What the checker finds wrong, by JSON Pointer. */
  wrong: Set<string>;
}

/** The last plans read: a house is tried in several ways, each time from the same plan. */
const lately = new Map<string, Read>();

function readPlan(json: Json): Read {
  const text = formatPlan(json);
  const known = lately.get(text);
  if (known) return known;
  const { plan, document } = resolveSource(text);
  const pieces = new Map<string, Piece>();
  const put = (line: number, side: string, points: readonly { x: number; y: number }[], room?: string): void => {
    const pointer = document.json?.pointers[line - 1];
    const at = side.toLowerCase();
    if (pointer !== undefined && (isEdge(pointer) || !pieces.has(pointer)) && ROUND.includes(at as Side)) {
      // A post parts a railing, and its parts come one by one.
      const parts = isEdge(pointer) ? pieces.get(pointer)?.box : undefined;
      const box = boxOf(parts ? [...points, { x: parts.minX, y: parts.minY }, { x: parts.maxX, y: parts.maxY }] : points);
      pieces.set(pointer, { side: at as Side, box, ...(room === undefined ? {} : { room }) });
    }
  };
  for (const { location, side, footprint, width, depth } of plan.furniture) {
    // A piece turned about its middle is measured along its wall as if it were not.
    const box = boxOf(footprint);
    const [x, y] = [(box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2];
    const [across, up] = side === "TOP" || side === "BOTTOM" ? [width / 2, depth / 2] : [depth / 2, width / 2];
    put(location.line, side, [{ x: x - across, y: y - up }, { x: x + across, y: y + up }]);
  }
  for (const { location, side, start, end, inferred, room } of plan.openings) if (!inferred) put(location.line, side, [start, end], room);
  for (const { location, side, footprint } of plan.partitions ?? []) put(location.line, side, footprint);
  // Those along a whole side go wherever that is.
  for (const { location, side, start, end } of [...(plan.railings ?? []), ...(plan.steps ?? [])]) {
    const pointer = document.json?.pointers[location.line - 1];
    if (pointer !== undefined && (at(json, pointer) as Json | undefined)?.offset !== undefined) put(location.line, side, [start, end]);
  }
  const wrong = new Set(plan.diagnostics.flatMap(({ severity, location }) => (severity === "error" && location?.pointer !== undefined ? [location.pointer] : [])));
  const read = { plan, pieces, wrong };
  lately.set(text, read);
  if (lately.size > 8) lately.delete(lately.keys().next().value!);
  return read;
}

const at = (json: Json, pointer: string): unknown => pointerKeys(pointer).reduce<unknown>((inside, key) => (isObject(inside) ? inside[key] : undefined), json);

/** The nearest a piece is put to where it stood, mm: orientPlan writes to a tenth of one. */
const NEAR = 2;
/** And a railing or steps: where two meet at a corner, one ends at the other, and which one does can change. */
const EDGE_NEAR = 250;
/** Walls are felt out at steps of this, mm: no stretch that holds anything is shorter. */
const FEEL = 200;
/** A door or a window is measured in its wall, and the walls are felt at their face: no wall is thicker than this, mm. */
const THICK = 600;
/** The furthest a piece is moved along its wall, mm. */
const SLIDE = 1500;

/** How far along its wall a box starts, and how far from the side of the plan the wall is on it stands. */
const startOf = (box: Box, side: Side): number => (ALONG[side] === "x" ? box.minX : box.minY);
const rise = (box: Box, side: Side): number => ({ bottom: box.minY, top: -box.maxY, left: box.minX, right: -box.maxX })[side];

export interface Turned {
  json: Json;
  /** Furniture there was no way to write once turned, by JSON Pointer: it was left out. */
  lost: string[];
}

/** A plan's file turned and mirrored; undefined when it cannot be. The plan stands alone in it, without a plot. */
export function turnPlan(json: Json, turn: Turn): Turned | undefined {
  if (turn.quarters % 4 === 0 && !turn.mirror) return { json, lost: [] };
  const text = orientPlan(formatPlan(json), turn.quarters, turn.mirror);
  if (text === undefined) return undefined;
  const next = JSON.parse(text) as Json;
  turnSides(json, next, turn);
  const seen = new Set<string>();
  const lost = repair(json, next, turn, seen);
  // What is there only with an option that is not picked now has to be right as well: it can be picked later.
  const setup = optionsOf(json);
  const picked = pickedIn(setup);
  const key = Object.keys(json).find((one) => one.startsWith("plan:"))!;
  const [plan, after] = [json[key] as Json, next[key] as Json];
  let others = setup.options.filter((one) => !picked.includes(one) && JSON.stringify(plan).includes(`:${one}"`));
  const apart = wallsVary(plan);
  while (others.length > 0) {
    // As many at once as can be picked together: each reading of a plan takes its time.
    const together = others.reduce((all, option, index) => {
      if (apart && index > 0) return all;
      const more = pickOption(setup, all, option, true);
      return all.every((one) => picked.includes(one) || more.includes(one)) ? more : all;
    }, [...picked]);
    others = others.filter((one) => !together.includes(one));
    lost.push(...withPicked(after, groupsPicking(plan, setup, together), () => repair({ ...json, [key]: { ...plan, ...groupsPicking(plan, setup, together) } }, next, turn, seen)));
  }
  return { json: next, lost };
}

/**
 * The side of an opening "between" two spaces is the second one's. PlanDL measures one beside a stair on the first one's
 * wall, and orientPlan (0.13.1) then writes the side across from the right one.
 */
function turnSides(json: Json, next: Json, turn: Turn): void {
  for (const [pointer, { side, room }] of readPlan(json).pieces) {
    const between = (at(json, pointer) as Json).between;
    const opening = at(next, pointer);
    if (!Array.isArray(between) || between[0] !== room || between[1] === "outside" || !isObject(opening) || opening.side === undefined) continue;
    opening.side = sideAfter(sideAfter(side, ACROSS), turn);
  }
}

/** Does something while a plan's groups pick other options. */
function withPicked<T>(plan: Json, groups: Json, act: () => T): T {
  const were = Object.keys(groups).map((group) => [group, plan[group]] as const);
  Object.assign(plan, structuredClone(groups));
  const result = act();
  for (const [group, was] of were) {
    if (was === undefined) delete plan[group];
    else plan[group] = was;
  }
  return result;
}

/**
 * Picks an option of a plan's file or leaves it out, and what stands there stays where it is: with a space gone that was
 * merged with it, a wall can be measured from elsewhere. What comes with an option that is not picked is written for
 * when that one is added to those picked now, by turnPlan too.
 */
export function switchOption(json: Json, option: string, on: boolean): Turned {
  const key = Object.keys(json).find((one) => one.startsWith("plan:"))!;
  const plan = json[key] as Json;
  const setup = optionsOf(json);
  const [was, now] = [pickedIn(setup), pickOption(setup, pickedIn(setup), option, on)];
  const next = structuredClone({ ...json, [key]: { ...plan, ...groupsPicking(plan, setup, now) } });
  if (!wallsVary(plan)) return { json: next, lost: [] };
  const [still, after] = [{ quarters: 0, mirror: false }, next[key] as Json];
  const there = (picked: readonly string[]) => (pointer: string): boolean => pointerKeys(pointer).every((one) => isThere(one, picked));
  const lost = repair(json, next, still, new Set(), there(now));
  for (const other of setup.options.filter((one) => one !== option && !was.includes(one) && !now.includes(one))) {
    const [before, then] = [pickOption(setup, was, other, true), pickOption(setup, now, other, true)];
    const from = { ...json, [key]: { ...plan, ...groupsPicking(plan, setup, before) } };
    const own = (pointer: string): boolean => there(then)(pointer) && !there(then.filter((one) => one !== other))(pointer);
    // The groups as they were are what the setup compares with, so those that change back are written too.
    const groups = { ...Object.fromEntries(Object.keys(after).filter((one) => one.startsWith("group:")).map((one) => [one, plan[one] ?? after[one]])), ...groupsPicking(plan, setup, then) };
    lost.push(...withPicked(after, groups, () => repair(from, next, still, new Set(), own)));
  }
  return { json: next, lost };
}

/**
 * Puts what stands in the turned plan `next` where it stood in `json`, but for what was `seen` to before
 * and what is not `ours`. Gives what had to be left out.
 */
function repair(json: Json, next: Json, turn: Turn, seen: Set<string>, ours: (pointer: string) => boolean = () => true): string[] {
  const before = readPlan(json);
  const written = structuredClone(next);
  let now = readPlan(next);
  // The turned plan starts at (0, 0) again: its rooms say how far that is.
  const rooms = (plan: ResolvedPlan): Box[] => [...plan.rooms, ...plan.terraces].map(({ bounds }) => bounds);
  const whole = (boxes: readonly Box[]): Box => boxOf(boxes.flatMap(({ minX, minY, maxX, maxY }) => [{ x: minX, y: minY }, { x: maxX, y: maxY }]));
  const [from, to] = [turnBox(whole(rooms(before.plan)), turn), whole(rooms(now.plan))];
  // Not turned, it starts where it did, even if a terrace at its edge is gone.
  const [byX, byY] = turn.quarters % 4 === 0 && !turn.mirror ? [0, 0] : [to.minX - from.minX, to.minY - from.minY];
  const wanted = new Map([...before.pieces].filter(([pointer]) => !seen.has(pointer) && ours(pointer)).map(([pointer, { box, side, room }]): [string, Piece] => {
    const turned = turnBox(box, turn);
    return [pointer, { room, side: sideAfter(side, turn), box: { minX: turned.minX + byX, maxX: turned.maxX + byX, minY: turned.minY + byY, maxY: turned.maxY + byY } }];
  }));
  /** How far a thing is from where it should stand, mm. */
  const awayOf = (pointer: string): number => {
    const { side, box } = wanted.get(pointer)!;
    const piece = now.pieces.get(pointer);
    if (now.wrong.has(pointer) || piece === undefined || (piece.side !== side && isOpening(pointer))) return Infinity;
    return Math.max(Math.abs(piece.box.minX - box.minX), Math.abs(piece.box.minY - box.minY));
  };
  const right = (pointer: string): boolean => awayOf(pointer) <= (isEdge(pointer) ? EDGE_NEAR : NEAR);
  /** Gives each its next place until each is right, or has no more. */
  const put = (places: Map<string, Json[]>, done: (pointer: string) => boolean): string[] => {
    let left = [...places.keys()];
    while (left.some((pointer) => places.get(pointer)!.length > 0)) {
      for (const pointer of left) {
        const place = places.get(pointer)!.shift();
        if (place) write(next, pointer, { ...(at(written, pointer) as Json), ...place });
      }
      now = readPlan(next);
      left = left.filter((pointer) => !done(pointer));
    }
    return left;
  };
  // A door on a slanted wall, too long for it by the tenth of a millimetre that was rounded.
  const slanted = [...now.wrong].filter((pointer) => !wanted.has(pointer) && !seen.has(pointer) && ours(pointer) && typeof (at(next, pointer) as Json | undefined)?.offset === "number");
  put(new Map(slanted.map((pointer) => [pointer, [{ offset: Math.max(0, Math.floor((at(next, pointer) as Json).offset as number) - 1) }]])), () => true);

  for (const pointer of wanted.keys()) seen.add(pointer);
  const off = [...wanted.keys()].filter((pointer) => !right(pointer));
  if (off.length === 0) return [];
  const felt = feelWalls(next, now.plan, off, wanted);
  const waysFor = (pointer: string, slide: number): Json[] => placesFor(written, pointer, wanted.get(pointer)!, felt, slide);
  // Where nothing brings a thing back, the nearest that was tried is taken.
  const best = new Map(off.map((pointer) => [pointer, { away: awayOf(pointer), as: at(next, pointer) as Json }]));
  const nearer = (pointer: string): boolean => {
    const away = awayOf(pointer);
    if (away < best.get(pointer)!.away) best.set(pointer, { away, as: at(next, pointer) as Json });
    return right(pointer);
  };
  const missed = put(new Map(off.map((pointer) => [pointer, waysFor(pointer, 0)])), nearer);
  for (const pointer of missed) if (best.get(pointer)!.away < Infinity) write(next, pointer, best.get(pointer)!.as);
  if (missed.length > 0) now = readPlan(next);
  const left = missed.filter((pointer) => now.wrong.has(pointer) || (best.get(pointer)!.away > SLIDE && !isOpening(pointer)));
  // The rest cannot be written where they stood: they are moved along their wall as little as will do.
  const stands = (pointer: string): boolean => !now.wrong.has(pointer);
  const lost = put(new Map(left.map((pointer) => [pointer, isOpening(pointer) || isPartition(pointer) ? [] : waysFor(pointer, SLIDE)])), stands).filter((pointer) => {
    const { away, as } = best.get(pointer)!;
    if (away < Infinity) write(next, pointer, as);
    return away === Infinity && !isOpening(pointer);
  });
  for (const pointer of lost) write(next, pointer, undefined);
  return lost;
}

function write(json: Json, pointer: string, value: Json | undefined): void {
  const inside = at(json, pointer.slice(0, pointer.lastIndexOf("/"))) as Json;
  const key = pointerKeys(pointer).at(-1)!;
  if (value) inside[key] = Object.fromEntries(Object.entries(value).filter(([, one]) => one !== undefined));
  else delete inside[key];
}

type Walls = ReadonlyMap<string, readonly Felt[]>;
const wallKey = (pointer: string, side: Side): string => `${pointer.slice(0, pointer.lastIndexOf("/"))} ${side}`;

/** The JSON Pointer of a room or another space. */
function spaceAt(json: Json, name: string | undefined, inside = ""): string | undefined {
  for (const [key, value] of Object.entries(json)) {
    if (!isObject(value)) continue;
    const pointer = `${inside}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`;
    if (/^(room|terrace|stair|void):/.test(key) && key.split(":")[1] === name) return pointer;
    const deeper = /^(plan|storey):/.test(key) ? spaceAt(value, name, pointer) : undefined;
    if (deeper) return deeper;
  }
  return undefined;
}
const padding = (object: Json): number => (typeof object.padding === "number" ? object.padding : 0);

/** Where the wall is kept that an opening between two spaces is measured on: a room's by the room, a stair's by the opening. */
function sharedKey(json: Json, pointer: string, room: string | undefined, side: Side): string {
  const space = spaceAt(json, room);
  return `${space === undefined || kindOf(space) === "stair" ? pointer : space} ${side}`;
}

/**
 * The ways to write a thing on its wall that would bring it to where it should stand, the likeliest first; or with
 * `slide`, no further from there than that, the nearest first.
 */
function placesFor(json: Json, pointer: string, { side, box, room }: Piece, walls: Walls, slide: number): Json[] {
  const object = at(json, pointer) as Json;
  const between = object.between !== undefined;
  const opening = isOpening(pointer);
  const usual = padding(object);
  const partition = isPartition(pointer);
  const on = (wall: Side): Json[] => (walls.get(between ? sharedKey(json, pointer, room, wall) : wallKey(pointer, wall)) ?? [])
    .map((one) => ({ offset: slide ? one.offset : one.offset + startOf(box, wall) - one.start, padding: rise(box, wall) - one.rise, away: Math.abs(one.start - startOf(box, wall)) }))
    .filter((one) => one.away < (slide || FEEL) && one.offset > -NEAR && (opening ? Math.abs(one.padding) <= THICK : one.padding > -NEAR))
    .sort((a, b) => (slide ? 0 : Math.abs(a.padding - usual) - Math.abs(b.padding - usual)) || a.away - b.away)
    .map((one) => ({ offset: tenth(Math.max(0, one.offset)), ...(opening || Math.abs(one.padding - usual) <= NEAR ? {} : { padding: tenth(Math.max(0, one.padding)) }) }))
    .filter((place, index, all) => all.findIndex((other) => other.offset === place.offset && other.padding === place.padding) === index);
  const places = on(side);
  // The end of the stretch that two spaces share can be another's once turned: the wall and the offset say which.
  if (between) return places.map((place) => ({ ...place, wall: `${room}.${side}`, between: undefined, side: undefined, at: undefined }));
  const across = sideAfter(side, ACROSS);
  if (partition) return [...places, ...on(across).map((place) => ({ padding: usual, ...place, wall: across }))];
  if (opening || FIXED_FURNITURE[pointerKeys(pointer).at(-1)!.split(":")[0]!.toUpperCase() as FurnitureType]) return places;
  // Written from the wall across the room, and turned round to look the same way: its ends change places.
  const round: Json = { wall: across, rotate: ((typeof object.rotate === "number" ? object.rotate : 0) + 180) % 360 };
  for (const key of ["nightstands", "corner", "chaise", "chairs"]) if (key in object) round[key] = endsSwapped(object[key]);
  return [...places, ...on(across).map((place) => ({ padding: usual, ...place, ...round }))];
}

const endsSwapped = (value: unknown): unknown => (Array.isArray(value) ? value.map(endsSwapped) : value === "start" ? "end" : value === "end" ? "start" : value);

const kindOf = (pointer: string): string => pointerKeys(pointer).at(-1)!.split(":")[0]!;
/** What is in a wall or along the edge of a terrace, and cannot stand off it. */
const isOpening = (pointer: string): boolean => /^(door|window|opening|railing|steps)$/.test(kindOf(pointer));
const isEdge = (pointer: string): boolean => /^(railing|steps)$/.test(kindOf(pointer));
const isPartition = (pointer: string): boolean => kindOf(pointer) === "partition";
const tenth = (length: number): number => Math.floor(length * 10 + 0.01) / 10;

interface Felt {
  offset: number;
  start: number;
  rise: number;
}

/** Where offsets come out on the walls these pieces stand on: narrow pieces are tried all along them, on a copy. */
function feelWalls(json: Json, plan: ResolvedPlan, pointers: readonly string[], wanted: ReadonlyMap<string, Piece>): Map<string, Felt[]> {
  const copy = structuredClone(json);
  const between = pointers.filter((pointer) => (at(json, pointer) as Json).between !== undefined);
  const shared = between.map((pointer) => sharedKey(json, pointer, wanted.get(pointer)!.room, wanted.get(pointer)!.side)).filter((key) => !isOpening(key.slice(0, key.lastIndexOf(" "))));
  const walls = new Set([...shared, ...pointers
    .filter((pointer) => /^(room|terrace|stair|void):/.test(pointerKeys(pointer).at(-2) ?? "") && typeof (at(json, pointer) as Json).offset === "number")
    .flatMap((pointer) => {
      const side = String((at(json, pointer) as Json).wall).split(".").at(-1) as Side;
      return ROUND.includes(side) ? [wallKey(pointer, side), wallKey(pointer, sideAfter(side, ACROSS))] : [];
    })]);
  const spaces = [...plan.rooms, ...plan.terraces, ...plan.stairs, ...plan.voids];
  const tried = new Map<string, { wall: string; offset: number }>();
  for (const wall of walls) {
    const [pointer, side] = wall.split(/ (?=\w+$)/) as [string, Side];
    const name = pointerKeys(pointer).at(-1)!.split(":")[1];
    const inside = at(copy, pointer) as Json;
    const length = spaces.find((one) => one.name === name)?.wallLengths?.[side.toUpperCase() as "TOP"] ?? 0;
    for (let offset = 0; offset < length; offset += FEEL) {
      const key = `mirror:Felt${tried.size}`;
      inside[key] = { wall: side, offset, width: 1 };
      tried.set(`${pointer}/${key}`, { wall, offset });
    }
  }
  const { pieces } = readPlan(copy);
  const felt = new Map<string, Felt[]>([...walls].map((wall) => [wall, []]));
  for (const [pointer, { wall, offset }] of tried) {
    const piece = pieces.get(pointer);
    if (piece) felt.get(wall)!.push({ offset, start: startOf(piece.box, piece.side), rise: rise(piece.box, piece.side) });
  }
  // Nothing stands on a stair's walls to feel them with: an opening is tried at both ends of its own.
  for (const pointer of between) {
    const { side, box, room } = wanted.get(pointer)!;
    const stair = plan.stairs.find(({ name, storey }) => name === room && (storey === undefined || pointerKeys(pointer).includes(`storey:${storey}`)));
    const length = stair?.wallLengths?.[side.toUpperCase() as "TOP"];
    const width = side === "top" || side === "bottom" ? box.maxX - box.minX : box.maxY - box.minY;
    if (length !== undefined) felt.set(sharedKey(json, pointer, room, side), [0, length - width].map((offset) => ({ offset, start: startOf(box, side), rise: rise(box, side) })));
  }
  return felt;
}
