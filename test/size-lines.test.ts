import assert from "node:assert/strict";
import { test } from "node:test";
import type { Box } from "../src/engine/hand-plot.ts";
import { linesOf } from "../src/window/size-lines.ts";

const box = (minX: number, minY: number, maxX: number, maxY: number): Box => ({ minX, minY, maxX, maxY });
const CLEAR = box(14, 58, 986, 600);
const lines = (sized: Box, more: { ground?: Box; taken?: Box[]; names?: Box[] } = {}) => {
  const [across, up] = linesOf({ sized, ground: more.ground ?? sized, clear: CLEAR, taken: more.taken ?? [], names: more.names ?? [], width: "8.7 m", depth: "4.7 m" });
  return { across: across!, up: up! };
};
/** Where the two texts are, generously. */
const texts = ({ across, up }: ReturnType<typeof lines>): [Box, Box] => [box(across.x - 19, across.y - 10, across.x + 19, across.y), box(up.x - 10, up.y - 19, up.x, up.y + 19)];
const apart = (a: Box, b: Box): boolean => a.maxX <= b.minX || b.maxX <= a.minX || a.maxY <= b.minY || b.maxY <= a.minY;
/** The handle at the top right corner of the ground. */
const handle = ({ maxX, minY }: Box): Box => box(maxX + 2, minY - 24, maxX + 24, minY - 2);

test("a building's width is written above it and its depth at its left, clear of its handle", () => {
  const house = box(300, 200, 600, 400);
  const { across, up } = lines(house);
  assert.deepEqual([across.text, across.x], ["8.7 m", 450]);
  assert.ok(across.y < 200 && across.y > 170);
  assert.deepEqual([up.text, up.y], ["4.7 m", 300]);
  assert.ok(up.x < 300 && up.x > 270);
});

test("they stay clear of the handle and of each other on a building smaller than they are", () => {
  for (const house of [box(300, 200, 310, 206), box(300, 200, 330, 400), box(300, 200, 600, 212), box(300, 62, 312, 70), box(16, 200, 28, 208), box(16, 60, 30, 70)]) {
    const [width, depth] = texts(lines(house));
    assert.ok(apart(width, depth), `each other: ${JSON.stringify([house, width, depth])}`);
    for (const one of [width, depth]) assert.ok(apart(one, handle(house)), `the handle: ${JSON.stringify([house, one])}`);
  }
});

test("they stand outside a terrace, with their ends at the walls", () => {
  const { across, up } = lines(box(300, 200, 500, 400), { ground: box(240, 150, 500, 400) });
  assert.ok(across.y < 150 && up.x < 240);
  assert.match(across.path, /^M300\.0 138\.0H500\.0/);
  assert.equal(across.x, 400);
});

test("the width stands above the building's name, however large it is written", () => {
  const house = box(300, 200, 600, 400);
  for (const high of [6, 12, 40]) {
    const name = box(420, 197 - high, 480, 197);
    const { across } = lines(house, { names: [name, box(700, 100, 900, 190)] });
    assert.ok(across.y < name.minY, `${high}: ${across.y}`);
    assert.ok(Number(/^M\S+ (\S+)H/.exec(across.path)![1]) <= name.minY);
  }
  assert.ok(lines(house, { names: [box(700, 100, 900, 190)] }).across.y > 170, "another's name beside it does not count");
});

test("where the land's own size is written, or the window ends, they go to the other side", () => {
  const house = box(300, 200, 600, 400);
  const { across, up } = lines(house, { taken: [box(200, 170, 700, 190), box(260, 100, 290, 500)] });
  assert.ok(across.y > 400 && up.x > 624);
  const edge = lines(box(20, 65, 400, 300));
  assert.ok(edge.across.y > 300 && edge.up.x > 400);
});

test("zoomed in, they stay in the part of the window that is seen", () => {
  for (const house of [box(-500, -400, 2000, 1500), box(-500, 100, 500, 2000), box(500, -900, 3000, 300)]) {
    for (const one of texts(lines(house))) assert.ok(one.minX >= CLEAR.minX - 1 && one.maxX <= CLEAR.maxX && one.minY >= CLEAR.minY - 1 && one.maxY <= CLEAR.maxY, JSON.stringify([house, one]));
  }
});
