import assert from "node:assert/strict";
import { test } from "node:test";
import { buildScene } from "@plandl/3d";
import { PlanStore } from "../src/engine/plan.ts";
import type { Cause, Json } from "../src/engine/plan.ts";
import { compare, dropped, easeInOut, easeOut, LONGEST, over, swell } from "../src/window/motion.ts";
import type { Thing } from "../src/window/motion.ts";
import { arrivals, blocksOf, departure, Finder, glide, pose, put, runsOf, seen, Triangles } from "../src/window/solids.ts";

const thing = (kind: string, x: number, width = 1000, more: Partial<Thing> = {}): Thing => ({ kind, shape: `${width}`, box: { min: [x, 0], max: [x + width, 200] }, ...more });
const HOME: Json = {
  "plan:House": {
    grid: { lines_x: [5000, 8000], lines_y: [4000] },
    "room:Living": { type: "living", x: [0, 1], y: [0, 1], window: { wall: "bottom", offset: 1500, width: 2000 }, sofa: { wall: "left", offset: 800, width: 2200 } },
    "room:Kitchen": { type: "kitchen", x: [1, 2], y: [0, 1], fridge: { wall: "top", offset: 1000, width: 600 } },
    "door:Living-Kitchen": { between: ["Living", "Kitchen"], width: 900 }
  }
};

test("two drawings are told apart by what stayed, moved, was stretched, came and went", () => {
  const old = [thing("wall", 0, 3000, { elastic: true }), thing("sofa", 500), thing("chair", 2000, 400), thing("lamp", 9000, 100)];
  const now = [thing("wall", 0, 3600, { elastic: true }), thing("sofa", 900), thing("chair", 2000, 400), thing("table", 4000, 800)];
  const { same, moved, stretched, come, gone } = compare(old, now);
  assert.deepEqual(same, [{ old: 2, now: 2 }]);
  assert.deepEqual(moved, [{ old: 1, now: 1 }]);
  assert.deepEqual(stretched, [{ old: 0, now: 0 }]);
  assert.deepEqual([come, gone], [[3], [3]]);
});

test("every motion ends exactly in place, in less than a second", () => {
  assert.deepEqual([easeOut(1), easeInOut(1), swell(1), dropped(1)].map((at) => Math.round(at * 1e9) / 1e9), [1, 1, 1, 0]);
  const store = new PlanStore();
  assert.ok(store.apply(HOME).ok);
  const model = buildScene(store.plan!);
  const blocks = blocksOf(model);
  assert.ok(blocks.length > 10);
  for (const replaces of [false, true]) {
    const motions = [...arrivals(blocks, model, 5000, replaces), ...blocks.map(({ box }) => glide(box, { min: box.min.map((at) => at - 700), max: box.max }, 5000))];
    for (const motion of motions) {
      assert.ok(motion.start >= 5000 && motion.start + motion.lasts <= 5000 + LONGEST, motion.way);
      const { scale, shift } = pose(motion, motion.start + motion.lasts);
      for (const at of scale) assert.ok(Math.abs(at - 1) < 1e-9, motion.way);
      for (const at of shift) assert.ok(Math.abs(at) < 1e-9, motion.way);
    }
  }
  for (const block of blocks) assert.ok(Math.min(...pose(departure(block, 0), 1000).scale) < 0.001, "what is gone is not seen");
});

test("a house is built from the ground: floor, walls, then what stands in it", () => {
  const store = new PlanStore();
  assert.ok(store.apply(HOME).ok);
  const model = buildScene(store.plan!);
  const blocks = blocksOf(model);
  const motions = arrivals(blocks, model, 0, false);
  const ends = (kind: string): number => Math.max(...motions.filter((_, index) => blocks[index]!.solid.kind === kind).map(({ start, lasts }) => start + lasts));
  assert.ok(ends("slab") < ends("wall"));
  assert.ok(ends("wall") < ends("furniture"));
});

test("a change that comes while something glides takes it up from where it is", () => {
  const [from, to] = [{ min: [0, 0, 0], max: [1000, 500, 800] }, { min: [2000, 0, 0], max: [3000, 500, 800] }];
  const motion = glide(to, from, 100);
  const half = seen(motion, to, 100 + motion.lasts / 2);
  assert.ok(Math.abs(half.min[0]! - 1000) < 1);
  assert.equal(over(motion, 100 + motion.lasts), true);
  assert.deepEqual(seen(motion, to, 100 + motion.lasts), to);
});

test("only the triangles that are new and in a moving box are written, and at the end they are as they were", () => {
  const triangle = (x: number): number[] => [x, 0, 0, x + 0.5, 0, 0, x, 0.5, 1];
  const [old, now] = [new Float32Array(triangle(0)), new Float32Array([...triangle(0), ...triangle(3), ...triangle(3.1), ...triangle(9)])];
  const had = new Triangles([old]);
  const box = { min: [2900, 0, 0], max: [3700, 600, 1000] };
  const runs = runsOf(now, new Finder([box]), (hash) => !had.has(hash));
  assert.deepEqual(runs, [{ from: 9, to: 27, owner: 0 }]);
  const base = now.slice();
  const motion = glide(box, { min: [1900, 0, 0], max: [2700, 600, 1000] }, 0);
  assert.deepEqual(put(base, now, runs, [pose(motion, 0)]), { from: 9, to: 27 });
  assert.ok(Math.abs(now[9]! - 2) < 1e-6, "drawn where it comes from");
  assert.deepEqual([...now.slice(0, 9), ...now.slice(27)], [...base.slice(0, 9), ...base.slice(27)]);
  put(base, now, runs, [pose(motion, motion.lasts)]);
  now.forEach((at, index) => assert.ok(Math.abs(at - base[index]!) < 1e-6));
  assert.equal(put(base, now, runs, [undefined]), undefined, "what is in place is not written again");
});

test("the plan says who changed it: the model, a hand, or undo", () => {
  const store = new PlanStore();
  const causes: Cause[] = [];
  store.onChange((cause) => causes.push(cause));
  store.begin();
  assert.ok(store.apply(HOME).ok);
  const { text, json, plan } = store;
  store.move({ text, json, plan: plan!, patch: {}, edits: [] }, "By hand");
  store.undo();
  store.redo();
  assert.deepEqual(causes, ["other", "model", "hand", "history", "history"]);
});
