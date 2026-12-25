// The model's part of motion that needs no 3D: which of its solids changed, how each comes and goes, and which of the
// triangles drawn are its own. The viewer draws the model as one mesh for each material and storey; the triangles of
// what moves are found in them by comparing them with those drawn before, and by the box each solid fills.

import type { Scene3D, Solid } from "@plandl/3d";
import { between, compare, dropped, easeInOut, easeOut, LONGEST, over, swell, through } from "./motion.ts";
import type { Box, Comparison, Span, Thing } from "./motion.ts";

/** Metres, as the viewer draws. */
const M = 1000;
/** How far outside its solid's box a corner may be for rounding, m. */
const SLACK = 0.002;

export interface Block extends Thing {
  solid: Solid;
}

export type Way = "rise" | "spread" | "drop" | "lower" | "swell" | "glide" | "sink" | "lift";

export interface Motion extends Span {
  way: Way;
  box: Box;
  from?: Box;
  /** The height it grows from: a window grows with its wall, from the floor. */
  floor: number;
}

/** Scaled about a point, then moved: x' = at + (x - at) * scale + shift, on each axis. */
export interface Pose {
  at: [number, number, number];
  scale: [number, number, number];
  shift: [number, number, number];
}

/** Two numbers mixed from all it is given: the same for what looks the same. */
class Mix {
  private a = 0x811c9dc5;
  private b = 0x1b873593;
  add(value: number): void {
    const one = Math.round(value) | 0;
    this.a = Math.imul(this.a ^ one, 0x01000193) ^ (this.a >>> 15);
    this.b = Math.imul(this.b ^ (one + 0x9e3779b9), 0x85ebca6b) ^ (this.b >>> 13);
  }
  word(text: string): void {
    for (let index = 0; index < text.length; index += 1) this.add(text.charCodeAt(index));
  }
  get text(): string {
    return `${this.a >>> 0}.${this.b >>> 0}`;
  }
}

const FROM_FLOOR = new Set(["wall", "window", "door", "stair", "railing", "post", "curtain"]);
const ELASTIC = new Set(["wall", "slab", "roof", "window", "railing"]);

export function blocksOf(model: Scene3D): Block[] {
  return model.solids.map((solid) => {
    const [min, max] = [[Infinity, Infinity, solid.bottom], [-Infinity, -Infinity, solid.top]] as [number[], number[]];
    const fill = (x: number, y: number, z: number): void => {
      min[0] = Math.min(min[0]!, x); min[1] = Math.min(min[1]!, y); min[2] = Math.min(min[2]!, z);
      max[0] = Math.max(max[0]!, x); max[1] = Math.max(max[1]!, y); max[2] = Math.max(max[2]!, z);
    };
    for (const { x, y } of solid.footprint) { fill(x, y, solid.bottom); fill(x, y, solid.top); }
    for (const { footprint, bottom, top } of solid.parts ?? []) for (const { x, y } of footprint) { fill(x, y, bottom); fill(x, y, top); }
    for (const { positions } of solid.surfaces ?? []) for (let index = 0; index < positions.length; index += 3) fill(positions[index]!, positions[index + 1]!, positions[index + 2]!);
    const [x0, y0, z0] = min as [number, number, number];
    const mix = new Mix();
    const outline = (points: readonly { x: number; y: number }[]): void => { for (const { x, y } of points) { mix.add(x - x0); mix.add(y - y0); } };
    for (const one of [solid.material, solid.sides, solid.inside, solid.under, solid.finish, solid.lining]) mix.word(one ?? "-");
    outline(solid.footprint);
    mix.add(solid.top - z0);
    for (const { material, footprint, bottom, top } of solid.parts ?? []) { mix.word(material); outline(footprint); mix.add(bottom - z0); mix.add(top - z0); }
    for (const { positions } of solid.surfaces ?? []) positions.forEach((at, index) => mix.add(at - min[index % 3]!));
    return { solid, kind: `${solid.kind} ${solid.storey} ${solid.ceiling === true}`, shape: mix.text, box: { min, max }, ...(ELASTIC.has(solid.kind) ? { elastic: true } : {}) };
  });
}

const wayOf = ({ kind, parts, ceiling }: Solid): Way =>
  parts?.some(({ plant }) => plant) ? "swell" : ceiling || kind === "roof" || kind === "carport-roof" ? "lower" : kind === "slab" ? "spread" : FROM_FLOOR.has(kind) ? "rise" : "drop";

/** What is new comes: storey by storey from the ground, in each the floor, the walls, and then what stands in it; the roof last. */
export function arrivals(blocks: readonly Block[], model: Scene3D, at: number, replaces: boolean): Motion[] {
  if (blocks.length === 0) return [];
  const storeys = [...new Set(blocks.map(({ solid }) => solid.storey))].sort((a, b) => a - b);
  const [left, front] = [0, 1].map((axis) => Math.min(...blocks.map(({ box }) => box.min[axis]!))) as [number, number];
  const across = Math.max(1, ...blocks.map(({ box: { max } }) => max[0]! - left + max[1]! - front));
  const built = blocks.filter(({ solid }) => solid.kind === "wall").length > 3;
  const spread = Math.min(160, across / 100);
  const first = at + (replaces && built ? 120 : 0);
  // Each storey begins while the one under it is being finished.
  const step = storeys.length > 1 ? Math.min(210, 330 / (storeys.length - 1)) : 0;
  return blocks.map(({ solid, box }) => {
    const way = wayOf(solid);
    const floor = FROM_FLOOR.has(solid.kind) ? Math.min(solid.bottom, model.storeys[solid.storey]?.elevation ?? solid.bottom) : box.min[2]!;
    const along = ((solid.footprint[0]!.x - left + solid.footprint[0]!.y - front) / across) * spread;
    const wait = first + storeys.indexOf(solid.storey) * step + along;
    const lasts = { rise: 330, spread: 220, drop: 400, lower: 380, swell: 420 }[way as "rise"];
    const after = !built ? 0 : { rise: 50, spread: 0, drop: 190, lower: 250, swell: 100 }[way as "rise"];
    return { way, box, floor, lasts, start: Math.min(wait + after, at + LONGEST - lasts) };
  });
}

/** What is gone: walls go down into the ground, and what stood in the rooms is lifted out. */
export function departure({ solid, box }: Block, at: number): Motion {
  const way = wayOf(solid);
  return { way: way === "rise" || way === "spread" ? "sink" : "lift", box, floor: box.min[2]!, start: at, lasts: 230 };
}

export function glide(box: Box, from: Box, at: number): Motion {
  return { way: "glide", box, from, floor: 0, start: at, lasts: 450 };
}

/** Where what is gliding is now, for it to go on from there to another place. */
export const seen = (motion: Motion | undefined, box: Box, at: number): Box => (motion?.from && !over(motion, at) ? between(motion.from, box, easeInOut(through(motion, at))) : box);

/** Nothing is ever scaled to nothing: its faces would have no side to be lit from. */
const LEAST = 0.0001;

export function pose(motion: Motion, now: number): Pose {
  const t = through(motion, now);
  const { min, max } = motion.box;
  const [x, y, z] = [(min[0]! + max[0]!) / 2 / M, (min[1]! + max[1]!) / 2 / M, motion.floor / M];
  const about = (sx: number, sy: number, sz: number, rise = 0): Pose => ({ at: [x, y, z], scale: [Math.max(LEAST, sx), Math.max(LEAST, sy), Math.max(LEAST, sz)], shift: [0, 0, rise] });
  // Not begun, or gone: not even its flat top is seen.
  const there = motion.way === "sink" ? (t < 1 ? 1 : 0) : t > 0 ? 1 : 0;
  switch (motion.way) {
    case "rise":
      return about(there, there, easeOut(t));
    case "spread":
      return about(easeOut(t), easeOut(t), there);
    case "drop": {
      // It shows as it begins to fall.
      const size = Math.min(1, t * 5);
      return about(size, size, size, 0.9 * dropped(t));
    }
    case "lower": {
      const size = Math.min(1, t * 3);
      return about(size, size, size, 2.2 * (1 - easeOut(t)));
    }
    case "swell": {
      const size = swell(t);
      return about(size, size, size);
    }
    case "sink":
      return about(there, there, 1 - easeInOut(t));
    case "lift": {
      const size = 1 - easeInOut(t);
      return about(size, size, size, 0.7 * easeInOut(t));
    }
    case "glide": {
      const seen = between(motion.from!, motion.box, easeInOut(t));
      const at = [0, 1, 2].map((axis) => min[axis]! / M) as Pose["at"];
      const scale = [0, 1, 2].map((axis) => {
        const size = max[axis]! - min[axis]!;
        return size < 1 ? 1 : (seen.max[axis]! - seen.min[axis]!) / size;
      }) as Pose["scale"];
      return { at, scale, shift: [0, 1, 2].map((axis) => (seen.min[axis]! - min[axis]!) / M) as Pose["shift"] };
    }
  }
}

// ---- Triangles

/** The triangles a mesh had, to tell which of another's are new. */
export class Triangles {
  private readonly table: Uint32Array;
  private readonly mask: number;

  constructor(meshes: readonly Float32Array[]) {
    const count = meshes.reduce((sum, { length }) => sum + length / 9, 0);
    let size = 1024;
    while (size < count * 2) size *= 2;
    this.table = new Uint32Array(size);
    this.mask = size - 1;
    for (const positions of meshes) {
      const bits = new Uint32Array(positions.buffer, positions.byteOffset, positions.length);
      for (let start = 0; start < bits.length; start += 9) {
        const hash = Triangles.hash(bits, start);
        let slot = hash & this.mask;
        while (this.table[slot] !== 0 && this.table[slot] !== hash) slot = (slot + 1) & this.mask;
        this.table[slot] = hash;
      }
    }
  }

  static hash(bits: Uint32Array, start: number): number {
    let hash = 0x9747b28c;
    for (let index = start; index < start + 9; index += 1) {
      hash = Math.imul(hash ^ bits[index]!, 0x5bd1e995);
      hash ^= hash >>> 15;
    }
    return hash >>> 0 || 1;
  }

  has(hash: number): boolean {
    let slot = hash & this.mask;
    while (this.table[slot] !== 0) {
      if (this.table[slot] === hash) return true;
      slot = (slot + 1) & this.mask;
    }
    return false;
  }
}

/** Whether a point, in metres as the viewer draws, lies in a box or on its face. */
export const holds = ({ min, max }: Box, point: readonly number[]): boolean => point.every((at, axis) => at * M >= min[axis]! - 5 && at * M <= max[axis]! + 5);

/** Which of some boxes three corners lie in: the smallest. */
export class Finder {
  private readonly cells = new Map<number, number[]>();
  private readonly boxes: { min: number[]; max: number[]; size: number }[];

  constructor(boxes: readonly Box[]) {
    this.boxes = boxes.map(({ min, max }) => {
      const [low, high] = [min.map((at) => at / M - SLACK), max.map((at) => at / M + SLACK)];
      return { min: low, max: high, size: high.reduce((product, at, axis) => product * (at - low[axis]!), 1) };
    });
    // The smallest first, so the first that holds a triangle is the one.
    const order = this.boxes.map((_, index) => index).sort((a, b) => this.boxes[a]!.size - this.boxes[b]!.size);
    for (const index of order) {
      const { min, max } = this.boxes[index]!;
      for (let x = Math.floor(min[0]!); x <= Math.floor(max[0]!); x += 1) {
        for (let y = Math.floor(min[1]!); y <= Math.floor(max[1]!); y += 1) {
          const cell = this.cells.get(x * 65536 + y);
          if (cell) cell.push(index);
          else this.cells.set(x * 65536 + y, [index]);
        }
      }
    }
  }

  /** Whose a triangle is, of the boxes `may` lets through; -1 when it is in none. */
  find(positions: Float32Array, start: number, may: (index: number) => boolean = () => true): number {
    const [ax, ay, az] = [positions[start]!, positions[start + 1]!, positions[start + 2]!];
    const [bx, by, bz] = [positions[start + 3]!, positions[start + 4]!, positions[start + 5]!];
    const [cx, cy, cz] = [positions[start + 6]!, positions[start + 7]!, positions[start + 8]!];
    const cell = this.cells.get(Math.floor((ax + bx + cx) / 3) * 65536 + Math.floor((ay + by + cy) / 3));
    if (!cell) return -1;
    const [x0, x1] = [Math.min(ax, bx, cx), Math.max(ax, bx, cx)];
    const [y0, y1] = [Math.min(ay, by, cy), Math.max(ay, by, cy)];
    const [z0, z1] = [Math.min(az, bz, cz), Math.max(az, bz, cz)];
    for (const index of cell) {
      const { min, max } = this.boxes[index]!;
      if (x0 >= min[0]! && x1 <= max[0]! && y0 >= min[1]! && y1 <= max[1]! && z0 >= min[2]! && z1 <= max[2]! && may(index)) return index;
    }
    return -1;
  }
}

/** Triangles that follow one another in a mesh and move together: the first and the last number, and whose they are. */
export interface Run {
  from: number;
  to: number;
  owner: number;
}

/** The runs of the triangles that are to move: those `moves` says may, in the box of one that does. */
export function runsOf(positions: Float32Array, finder: Finder, moves: (hash: number) => boolean): Run[] {
  const bits = new Uint32Array(positions.buffer, positions.byteOffset, positions.length);
  const runs: Run[] = [];
  let last: Run | undefined;
  for (let start = 0; start < positions.length; start += 9) {
    if (!moves(Triangles.hash(bits, start))) continue;
    const owner = finder.find(positions, start);
    if (owner < 0) continue;
    if (last && last.owner === owner && last.to === start) last.to = start + 9;
    else runs.push((last = { from: start, to: start + 9, owner }));
  }
  return runs;
}

/** Writes the corners of what has a pose; what has none stays. Returns the first and the last number written. */
export function put(base: Float32Array, positions: Float32Array, runs: readonly Run[], poses: readonly (Pose | undefined)[]): { from: number; to: number } | undefined {
  let written: { from: number; to: number } | undefined;
  for (const { from, to, owner } of runs) {
    const now = poses[owner];
    if (!now) continue;
    if (written) written.to = to;
    else written = { from, to };
    const { at: [x, y, z], scale: [sx, sy, sz], shift: [dx, dy, dz] } = now;
    const [ox, oy, oz] = [x - x * sx + dx, y - y * sy + dy, z - z * sz + dz];
    for (let index = from; index < to; index += 3) {
      positions[index] = base[index]! * sx + ox;
      positions[index + 1] = base[index + 1]! * sy + oy;
      positions[index + 2] = base[index + 2]! * sz + oz;
    }
  }
  return written;
}

export type { Comparison };
export { compare, over };
