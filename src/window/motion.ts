// How a changed plan comes to be seen: what is new grows or drops into place, what moved glides, what is gone goes. This
// is the part that the drawing (drawing-motion.ts) and the model (model-motion.ts) share, without a window: what became of
// each thing, when each one moves, and how. The changed plan is always shown whole at once; motion only delays where its
// things are seen, by the clock, so a change that comes during another waits for nothing.

import type { Scene3D } from "@plandl/3d";
import type { Glided } from "../engine/director.ts";
import type { Flight } from "../engine/flight.ts";
import type { Hit, Mark } from "../engine/select.ts";

/** The longest any change is in motion, ms. */
export const LONGEST = 950;

export interface Box {
  min: readonly number[];
  max: readonly number[];
}

/** A thing as it is drawn: a wall, a sofa, a label. `shape` is all that is seen of it but where it is. */
export interface Thing {
  /** What may become what: a wall that is longer now is still the wall, a door never becomes one. */
  kind: string;
  shape: string;
  box: Box;
  /** It may be drawn out or shortened: a wall, a floor. */
  elastic?: boolean;
}

export interface Pair {
  old: number;
  now: number;
}

/** What became of the things, by their places in the two lists. */
export interface Comparison {
  same: Pair[];
  moved: Pair[];
  stretched: Pair[];
  come: number[];
  gone: number[];
}

/** Two walls' ends together may be this far from where they were, for it to be the same wall, mm. */
const STRETCH = 4500;
/** Past so many pairs to compare it is another plan. */
const MOST_PAIRS = 400_000;

const near = (a: Box, b: Box): number => a.min.reduce((sum, at, axis) => sum + Math.abs(at - b.min[axis]!) + Math.abs(a.max[axis]! - b.max[axis]!), 0);
const placed = ({ box }: Thing): string => box.min.map(Math.round).join(" ");
/** Along which axes it is long: a wall never becomes one that crosses it. */
const lies = ({ min, max }: Box): string => {
  const sizes = min.map((at, axis) => max[axis]! - at);
  const most = Math.max(...sizes);
  return sizes.map((size) => (size > most / 3 ? 1 : 0)).join("");
};

/** The nearest pairs first, each thing in one of them. */
function pairs(old: readonly Thing[], now: readonly Thing[], olds: readonly number[], nows: readonly number[], sort: (thing: Thing) => string, furthest: number): Pair[] {
  const sorted = new Map<string, number[]>();
  for (const index of olds) {
    const key = sort(old[index]!);
    const list = sorted.get(key);
    if (list) list.push(index);
    else sorted.set(key, [index]);
  }
  const all: (Pair & { apart: number })[] = [];
  for (const index of nows) {
    for (const other of sorted.get(sort(now[index]!)) ?? []) {
      const apart = near(old[other]!.box, now[index]!.box);
      if (apart <= furthest) all.push({ old: other, now: index, apart });
      if (all.length > MOST_PAIRS) return [];
    }
  }
  all.sort((a, b) => a.apart - b.apart || a.now - b.now);
  const taken = { old: new Set<number>(), now: new Set<number>() };
  return all.flatMap(({ old: one, now: other }) => {
    if (taken.old.has(one) || taken.now.has(other)) return [];
    taken.old.add(one);
    taken.now.add(other);
    return [{ old: one, now: other }];
  });
}

export function compare(old: readonly Thing[], now: readonly Thing[]): Comparison {
  const there = new Map<string, number[]>();
  old.forEach((thing, index) => {
    const key = `${thing.kind}|${thing.shape}|${placed(thing)}`;
    const list = there.get(key);
    if (list) list.push(index);
    else there.set(key, [index]);
  });
  const same: Pair[] = [];
  let come: number[] = [];
  now.forEach((thing, index) => {
    const found = there.get(`${thing.kind}|${thing.shape}|${placed(thing)}`)?.shift();
    if (found === undefined) come.push(index);
    else same.push({ old: found, now: index });
  });
  let gone = [...there.values()].flat().sort((a, b) => a - b);
  const without = (found: readonly Pair[]): void => {
    const [olds, nows] = [new Set(found.map((pair) => pair.old)), new Set(found.map((pair) => pair.now))];
    gone = gone.filter((index) => !olds.has(index));
    come = come.filter((index) => !nows.has(index));
  };
  const moved = pairs(old, now, gone, come, ({ kind, shape }) => `${kind}|${shape}`, Infinity);
  without(moved);
  const elastic = (list: readonly Thing[], indexes: readonly number[]): number[] => indexes.filter((index) => list[index]!.elastic);
  const stretched = pairs(old, now, elastic(old, gone), elastic(now, come), ({ kind, box }) => `${kind}|${lies(box)}`, STRETCH);
  without(stretched);
  // Another house where one stood: what is alike in the two by chance does not fly from the one to the other.
  const kept = same.length + moved.length;
  if (come.length + stretched.length > 60 && gone.length + stretched.length > 60 && moved.length + stretched.length > 0 && come.length + stretched.length > kept / 2) {
    const all = [...moved, ...stretched];
    return { same, moved: [], stretched: [], come: [...come, ...all.map((pair) => pair.now)].sort((a, b) => a - b), gone: [...gone, ...all.map((pair) => pair.old)].sort((a, b) => a - b) };
  }
  return { same, moved, stretched, come, gone };
}

// ---- The ways things move. Each gives where a thing is at `t`, from 0 to 1, and is exactly there at 1.

const held = (t: number): number => Math.max(0, Math.min(1, t));

/** Quick off the mark and gently to a stop. */
export const easeOut = (t: number): number => 1 - (1 - held(t)) ** 3;
export const easeInOut = (t: number): number => {
  const at = held(t);
  return at < 0.5 ? 4 * at ** 3 : 1 - (2 - 2 * at) ** 3 / 2;
};
/** How far above its place a dropped thing is: 1 at first, 0 when it lands, then a small bounce and a smaller one. */
export const dropped = (t: number): number => {
  const at = held(t);
  if (at < 0.5) return 1 - (at / 0.5) ** 2;
  if (at < 0.82) return 0.16 * (1 - ((at - 0.66) / 0.16) ** 2);
  return Math.max(0, 0.035 * (1 - ((at - 0.91) / 0.09) ** 2));
};
/** Grows a little past its size and comes back to it. */
export const swell = (t: number): number => {
  const at = held(t) - 1;
  return 1 + 2.3 * at ** 3 + 1.3 * at ** 2;
};

/** When something moves: from `start`, by the clock of performance.now(), for so many ms. */
export interface Span {
  start: number;
  lasts: number;
}

export const through = ({ start, lasts }: Span, now: number): number => (lasts <= 0 ? 1 : held((now - start) / lasts));
export const over = ({ start, lasts }: Span, now: number): boolean => now >= start + lasts;

export const between = (from: Box, to: Box, share: number): Box => {
  const mix = (a: readonly number[], b: readonly number[]): number[] => a.map((at, axis) => at + (b[axis]! - at) * share);
  return { min: mix(from.min, to.min), max: mix(from.max, to.max) };
};

/** Between the window and the 3D view, which is loaded later. */
export interface Between {
  /** Whether the model shown next is a change to be seen happen, and whether one is. */
  moves: boolean;
  moving: () => boolean;
  /** How many models the 3D view was given. */
  shows: number;
  drawn: () => string;
  /** Something was clicked in the model. */
  clicked: (hit: Hit) => void;
  /** What to draw round in a model, and to do so now. */
  marks: ((scene: Scene3D) => Mark[]) | undefined;
  mark: () => void;
  /** Where on the screen a point of a solid is, and how many marks are drawn, for the checks. */
  spot: (id: RegExp, face?: "top" | "side") => { x: number; y: number } | undefined;
  marked: () => number;
  /** Takes the walker along a flight, as Viewer.glide of director.ts says. */
  glide: (flight: Flight, signal: AbortSignal) => Promise<Glided>;
  /** Where the camera is, metres, for the checks. */
  eye: () => { x: number; y: number; z: number } | undefined;
}

export const model: Between = { moves: false, moving: () => false, shows: 0, drawn: () => "", clicked: () => {}, marks: undefined, mark: () => {}, spot: () => undefined, marked: () => 0, glide: async () => "cut", eye: () => undefined };

/** Whether a changed plan is to move: the person's choice, which is kept, and the system's setting, which goes before it. */
export class Wish {
  private static readonly KEPT = "still";
  private readonly still = matchMedia("(prefers-reduced-motion: reduce)");

  get chosen(): boolean {
    return localStorage.getItem(Wish.KEPT) === null;
  }

  set chosen(moves: boolean) {
    if (moves) localStorage.removeItem(Wish.KEPT);
    else localStorage.setItem(Wish.KEPT, "yes");
  }

  /** The system asks every app for less motion. */
  get forbidden(): boolean {
    return this.still.matches;
  }

  get moves(): boolean {
    return this.chosen && !this.forbidden;
  }
}
