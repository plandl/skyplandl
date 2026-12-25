// Turns and mirrors a whole plan, so that its file says what is drawn: "left" in it is left on the screen, for the model
// and for a move by hand. PlanDL's orientPlan does it. Options are switched here too. The walls beside a room that comes
// with one are measured from elsewhere without it: every piece is compared with where it stood, and put there.

import { formatPlan, orientPlan, pickOption, resolveSource } from "@plandl/core";
import { FIXED_FURNITURE } from "@plandl/core/internal";
import type { FurnitureType, ResolvedPlan } from "@plandl/core";
import { homeOf } from "./home.ts";
import { isThere, optionsOf, pickedIn, picking, takeGroups, wallsVary } from "./options.ts";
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
  /** For an opening, the space whose wall it is on, and whether its door opens out of that. */
  room?: string;
  outward?: boolean;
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

/** The last plans read: the options of a house are often switched one after another. */
const lately = new Map<string, Read>();

function readPlan(json: Json): Read {
  const text = formatPlan(json);
  const known = lately.get(text);
  if (known) return known;
  const { plan, document } = resolveSource(text);
  const pieces = new Map<string, Piece>();
  const put = (line: number, side: string, points: readonly { x: number; y: number }[], more: Pick<Piece, "room" | "outward"> = {}): void => {
    const pointer = document.json?.pointers[line - 1];
    const at = side.toLowerCase();
    if (pointer !== undefined && (isEdge(pointer) || !pieces.has(pointer)) && ROUND.includes(at as Side)) {
      // A post parts a railing, and its parts come one by one.
      const parts = isEdge(pointer) ? pieces.get(pointer)?.box : undefined;
      const box = boxOf(parts ? [...points, { x: parts.minX, y: parts.minY }, { x: parts.maxX, y: parts.maxY }] : points);
      pieces.set(pointer, { side: at as Side, box, ...more });
    }
  };
  for (const { location, side, footprint, width, depth } of plan.furniture) {
    // A piece turned about its middle is measured along its wall as if it were not.
    const box = boxOf(footprint);
    const [x, y] = [(box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2];
    const [across, up] = side === "TOP" || side === "BOTTOM" ? [width / 2, depth / 2] : [depth / 2, width / 2];
    put(location.line, side, [{ x: x - across, y: y - up }, { x: x + across, y: y + up }]);
  }
  for (const { location, side, start, end, inferred, room, swing, slide } of plan.openings) if (!inferred) put(location.line, side, [start, end], { room, outward: swing === "OUTWARD" && !slide });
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

/** The nearest a piece is put to where it stood, mm: lengths are written to a tenth of one. */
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
  /** Furniture there was no way to write where it stood, by JSON Pointer: it was left out. */
  lost: string[];
}

/** A plan's file turned and mirrored; undefined when it cannot be. The plan stands alone in it, without a plot. */
export function turnPlan(json: Json, turn: Turn): Turned | undefined {
  if (turn.quarters % 4 === 0 && !turn.mirror) return { json, lost: [] };
  const text = orientPlan(formatPlan(json), turn.quarters, turn.mirror);
  if (text === undefined) return undefined;
  const next = JSON.parse(text) as Json;
  return { json: next, lost: text.includes('"partition') ? repair(turnedPartitions(json, next, turn), next) : [] };
}

/** Where a plan's partitions stand once it is turned. orientPlan (0.15.0) puts one across a step in its wall beside the step. */
function turnedPartitions(json: Json, next: Json, turn: Turn): Map<string, Piece> {
  const [before, now] = [readPlan(json), readPlan(next)];
  // The turned plan starts at (0, 0) again: its rooms say how far that is.
  const whole = ({ rooms, terraces }: ResolvedPlan): Box => boxOf([...rooms, ...terraces].flatMap(({ bounds: { minX, minY, maxX, maxY } }) => [{ x: minX, y: minY }, { x: maxX, y: maxY }]));
  const [from, to] = [turnBox(whole(before.plan), turn), whole(now.plan)];
  const [byX, byY] = [to.minX - from.minX, to.minY - from.minY];
  return new Map([...before.pieces].filter(([pointer]) => isPartition(pointer) && now.pieces.has(pointer)).map(([pointer, { box, side }]) => {
    const { minX, minY, maxX, maxY } = turnBox(box, turn);
    return [pointer, { side: sideAfter(side, turn), box: { minX: minX + byX, maxX: maxX + byX, minY: minY + byY, maxY: maxY + byY } }];
  }));
}

/**
 * Picks an option of a plan's file or leaves it out, and what stands there stays where it is: with a space gone from
 * beside it, a wall can be measured from elsewhere. What comes with an option that is not picked is written for
 * when that one is added to those picked now, as orientPlan writes it.
 */
export function switchOption(json: Json, option: string, on: boolean): Turned {
  const key = Object.keys(json).find((one) => one.startsWith("plan:"))!;
  const plan = json[key] as Json;
  const setup = optionsOf(json);
  const [was, now] = [pickedIn(setup), pickOption(setup, pickedIn(setup), option, on)];
  const next = structuredClone({ ...json, [key]: picking(plan, setup, now) });
  if (!wallsVary(plan)) return { json: next, lost: [] };
  const after = next[key] as Json;
  const there = (picked: readonly string[]) => (pointer: string): boolean => pointerKeys(pointer).every((one) => isThere(one, picked));
  const lost = repair(standing(json, there(now)), next);
  for (const other of setup.options.filter((one) => one !== option && !was.includes(one) && !now.includes(one))) {
    const [before, then] = [pickOption(setup, was, other, true), pickOption(setup, now, other, true)];
    const from = { ...json, [key]: picking(plan, setup, before) };
    const own = (pointer: string): boolean => there(then)(pointer) && !there(then.filter((one) => one !== other))(pointer);
    takeGroups(after, picking(plan, setup, then));
    lost.push(...repair(standing(from, own), next));
  }
  takeGroups(after, picking(plan, setup, now));
  return { json: next, lost };
}

const standing = (json: Json, ours: (pointer: string) => boolean): Map<string, Piece> => new Map([...readPlan(json).pieces].filter(([pointer]) => ours(pointer)));

/** Puts these things in the plan `next` where they are wanted, as far as that goes. Gives what had to be left out. */
function repair(wanted: Map<string, Piece>, next: Json): string[] {
  const written = structuredClone(next);
  let now = readPlan(next);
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
  const moved = [...wanted.keys()].filter((pointer) => !right(pointer));
  if (moved.length === 0) return [];
  const off = moved.map((pointer) => {
    const object = at(written, pointer) as Json;
    if (object.between === undefined) return pointer;
    // The stretch two spaces share is another now: an offset on the wall of one of them says where on it.
    const { between: _b, side: _s, at: _a, ...kept } = object;
    const { side, room, outward } = wanted.get(pointer)!;
    const keys = pointerKeys(pointer);
    const home = homeOf(written, keys, room!);
    const own = home.map((key) => `/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`).join("");
    for (const json of [written, next]) {
      write(json, pointer, undefined);
      write(json, own, { ...kept, wall: home.length === keys.length ? `${room}.${side}` : side, offset: 0, ...(outward ? { opening: "outward" } : {}) });
    }
    wanted.set(own, wanted.get(pointer)!);
    if (own !== pointer) wanted.delete(pointer);
    return own;
  });
  now = readPlan(next);
  const felt = feelWalls(next, now.plan, off);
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

const padding = (object: Json): number => (typeof object.padding === "number" ? object.padding : 0);

/**
 * The ways to write a thing on its wall that would bring it to where it should stand, the likeliest first; or with
 * `slide`, no further from there than that, the nearest first.
 */
function placesFor(json: Json, pointer: string, { side, box }: Piece, walls: Walls, slide: number): Json[] {
  const object = at(json, pointer) as Json;
  const opening = isOpening(pointer);
  const usual = padding(object);
  const partition = isPartition(pointer);
  const on = (wall: Side): Json[] => (walls.get(wallKey(pointer, wall)) ?? [])
    .map((one) => ({ offset: slide ? one.offset : one.offset + startOf(box, wall) - one.start, padding: rise(box, wall) - one.rise, away: Math.abs(one.start - startOf(box, wall)) }))
    .filter((one) => one.away < (slide || FEEL) && one.offset > -NEAR && (opening ? Math.abs(one.padding) <= THICK : one.padding > -NEAR))
    .sort((a, b) => (slide ? 0 : Math.abs(a.padding - usual) - Math.abs(b.padding - usual)) || a.away - b.away)
    .map((one) => ({ offset: tenth(Math.max(0, one.offset)), ...(opening || Math.abs(one.padding - usual) <= NEAR ? {} : { padding: tenth(Math.max(0, one.padding)) }) }))
    .filter((place, index, all) => all.findIndex((other) => other.offset === place.offset && other.padding === place.padding) === index);
  const places = on(side);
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
function feelWalls(json: Json, plan: ResolvedPlan, pointers: readonly string[]): Map<string, Felt[]> {
  const copy = structuredClone(json);
  const walls = new Set(pointers
    .filter((pointer) => /^(room|terrace|stair|void):/.test(pointerKeys(pointer).at(-2) ?? "") && typeof (at(json, pointer) as Json).offset === "number")
    .flatMap((pointer) => {
      const side = String((at(json, pointer) as Json).wall).split(".").at(-1) as Side;
      return ROUND.includes(side) ? [wallKey(pointer, side), wallKey(pointer, sideAfter(side, ACROSS))] : [];
    }));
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
  return felt;
}
