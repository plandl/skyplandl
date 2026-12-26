// Where the two lines go that a building's size is written along: its width above it and its depth at its left, as the
// drawing has the land's, or below and at its right where there is no room for them. All of it is in the window's pixels.

import type { Box } from "../engine/hand-plot.ts";

export interface SizeLine {
  axis: "x" | "y";
  /** The line, its two ends, and what joins them to the walls. */
  path: string;
  text: string;
  /** The middle of the text's foot; along y it reads upwards. */
  x: number;
  y: number;
}

export interface Sized {
  /** What is measured. */
  sized: Box;
  /** All that stands there, with the terraces: the lines go round it. */
  ground: Box;
  /** The part of the window that nothing lies over. */
  clear: Box;
  /** What is not to be written over: the land's own size. */
  taken: readonly Box[];
  /** The names of the buildings, each written above its own: the width goes above it in turn. */
  names: readonly Box[];
  width: string;
  depth: string;
}

/** The line is this far from the building; at its right that is past the handle it is moved by. */
const OFF = 12;
const PAST_HANDLE = 32;
/** The text stands this far off its line, and is so high and so wide for each letter. */
const LIFT = 5;
const HIGH = 10;
const LETTER = 7.6;
const TICK = 4;

const overlap = (a: Box, b: Box): boolean => a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;
const within = (a: Box, b: Box): boolean => a.minX >= b.minX && a.maxX <= b.maxX && a.minY >= b.minY && a.maxY <= b.maxY;
const between = (value: number, low: number, high: number): number => Math.max(low, Math.min(high, value));

export function linesOf({ sized, ground, clear, taken, names, width, depth }: Sized): SizeLine[] {
  /** The middle of a text of this length on the part of the line that is seen; one longer than its line keeps to one end. */
  const along = (from: number, to: number, low: number, high: number, long: number, end: "from" | "to"): number => {
    if (long > to - from) return end === "from" ? from + long / 2 : to - long / 2;
    const [first, last] = [Math.max(from, low), Math.min(to, high)];
    return between((first + last) / 2, from + long / 2, to - long / 2);
  };
  /** The first place that is seen and free, then the first that is seen; zoomed in past them all, the edge of what is seen. */
  const choose = (places: readonly number[], outward: readonly number[], box: (at: number, out: number) => Box, low: number, high: number): { at: number; out: number } => {
    const all = places.map((at, index) => ({ at, out: outward[index]! }));
    const seen = all.filter(({ at, out }) => within(box(at, out), clear));
    const [first] = all as [{ at: number; out: number }];
    return seen.find(({ at, out }) => ![...taken, ...names].some((one) => overlap(one, box(at, out)))) ?? seen[0] ?? { at: between(first.at, low + LIFT + HIGH, high), out: first.out };
  };
  /** The far edge of the text, seen from its line. */
  const reach = (at: number, out: number): [number, number] => [at + out * LIFT, at + out * (LIFT + HIGH)].sort((a, b) => a - b) as [number, number];

  const long = width.length * LETTER;
  const x = along(sized.minX, sized.maxX, clear.minX, clear.maxX, long, "to");
  let above = ground.minY - OFF;
  for (const name of [...names].sort((a, b) => b.maxY - a.maxY)) {
    if (overlap(name, { minX: Math.min(sized.minX, x - long / 2), maxX: Math.max(sized.maxX, x + long / 2), minY: above - LIFT - HIGH, maxY: above + 2 })) above = name.minY - LIFT;
  }
  const across = choose([above, ground.maxY + OFF], [-1, 1], (at, out) => {
    const [minY, maxY] = reach(at, out);
    return { minX: x - long / 2, maxX: x + long / 2, minY, maxY };
  }, clear.minY, clear.maxY);

  const high = depth.length * LETTER;
  // Away from the width's text, where the building is smaller than either.
  const y = along(sized.minY, sized.maxY, clear.minY, clear.maxY, high, across.out < 0 ? "from" : "to");
  const up = choose([ground.minX - OFF, ground.maxX + PAST_HANDLE], [-1, 1], (at, out) => {
    const [minX, maxX] = reach(at, out);
    return { minX, maxX, minY: y - high / 2, maxY: y + high / 2 };
  }, clear.minX, clear.maxX);

  const n = (value: number): string => value.toFixed(1);
  const wallY = across.out < 0 ? sized.minY : sized.maxY;
  const wallX = up.out < 0 ? sized.minX : sized.maxX;
  return [
    {
      axis: "x",
      path: `M${n(sized.minX)} ${n(across.at)}H${n(sized.maxX)}${[sized.minX, sized.maxX].map((end) => `M${n(end)} ${n(wallY + across.out * 2)}V${n(across.at + across.out * TICK)}M${n(end - TICK)} ${n(across.at + TICK)}L${n(end + TICK)} ${n(across.at - TICK)}`).join("")}`,
      text: width,
      x,
      y: across.out < 0 ? across.at - LIFT : across.at + LIFT + HIGH
    },
    {
      axis: "y",
      path: `M${n(up.at)} ${n(sized.minY)}V${n(sized.maxY)}${[sized.minY, sized.maxY].map((end) => `M${n(wallX + up.out * 2)} ${n(end)}H${n(up.at + up.out * TICK)}M${n(up.at - TICK)} ${n(end + TICK)}L${n(up.at + TICK)} ${n(end - TICK)}`).join("")}`,
      text: depth,
      x: up.out < 0 ? up.at - LIFT : up.at + LIFT + HIGH,
      y
    }
  ];
}
