import assert from "node:assert/strict";
import { test } from "node:test";
import { changesOf } from "@plandl/core";
import { CORE_EXAMPLE } from "@plandl/core/spec";
import { describeChanges } from "../src/engine/describe.ts";
import { centreOf, endsOf, houses, moveLine, moveTo, placedIn, resizeWindow, spacesIn } from "../src/engine/hand.ts";
import type { House } from "../src/engine/hand.ts";
import { moveLand, moveOutdoor, outdoors, middleOf } from "../src/engine/hand-plot.ts";
import { roomsOf } from "../src/engine/house.ts";
import { PlanStore } from "../src/engine/plan.ts";
import type { Json } from "../src/engine/plan.ts";

const HOUSE: Json = {
  grid: { lines_x: [5000, 8000], lines_y: [4000] },
  "room:Living": { type: "living", x: [0, 1], y: [0, 1], window: { wall: "bottom", offset: 1500, width: 2000 }, sofa: { wall: "left", offset: 800, width: 2200 }, tv_stand: { wall: "right", offset: 1200, width: 1600 } },
  "room:Kitchen": { type: "kitchen", x: [1, 2], y: [0, 1], cabinet: { wall: "top", offset: 0, width: 1800 }, sink: { wall: "top", offset: 600, width: 800 }, fridge: { wall: "top", offset: 2300, width: 600 } },
  "door:Living-Kitchen": { between: ["Living", "Kitchen"], width: 900 },
  "door:outside-Living": { between: ["outside", "Living"], side: "top", width: 1000 }
};

function onPlot(extra: Json = {}): PlanStore {
  const store = new PlanStore();
  store.begin();
  const result = store.apply({ ...HOUSE, ...extra });
  assert.deepEqual(result.errors, []);
  return store;
}
const house = (store: PlanStore): House => houses(store.plan!, store.json)[0]!;
const at = (json: Json, ...keys: string[]): Json => keys.reduce<Json>((object, key) => object[key] as Json, json);
const placed = (store: PlanStore, kind: string) => placedIn(house(store), store.json).find(({ keys }) => keys.at(-1) === kind)!;

test("a new plan starts from an empty plot, and the first room builds a house on it", () => {
  const store = new PlanStore();
  store.begin();
  assert.equal(store.unsaved, false);
  assert.deepEqual(store.plan!.diagnostics.filter(({ severity }) => severity === "error"), []);
  assert.ok(store.apply({ grid: { lines_x: [5000], lines_y: [4000] }, "room:Living": { type: "living", x: [0, 1], y: [0, 1] } }).ok);
  assert.deepEqual(roomsOf(store.plan).map(({ name }) => name), ["Living"]);
  assert.equal(at(store.json, "plot:Plot", "building:House").plan, "House");
  assert.equal(store.plan!.paths!.length, 1, "a path from the gate");
  store.undo();
  assert.deepEqual(roomsOf(store.plan), []);
  assert.equal(store.unsaved, false);
});

test("a house that outgrows the place it was put is moved back on the land", () => {
  const store = onPlot();
  assert.deepEqual(store.apply({ grid: { lines_x: [5000, 17500] } }).errors, []);
  assert.ok(store.plan!.sockets![0]!.bounds.maxX <= 20000);
});

test("a grid line takes the wall and what stands nearest to it along, and the house stays where it is", () => {
  const store = onPlot();
  const move = moveLine(house(store), store.json, { kind: "line", axis: "x", index: 1 }, 5400)!;
  assert.deepEqual(at(move.json, "plan:House", "grid").lines_x, [5400, 8000]);
  // The kitchen's cabinet and sink stand at its low end, the fridge at its high one.
  assert.equal(at(move.json, "plan:House", "room:Kitchen", "fridge").offset, 1900);
  assert.equal(at(move.json, "plan:House", "room:Kitchen", "cabinet").offset, 0);
  const left = moveLine(house(store), store.json, { kind: "line", axis: "x", index: 0 }, -1000)!;
  assert.deepEqual(at(left.json, "plan:House", "grid").lines_x, [6000, 9000]);
  assert.deepEqual(at(left.json, "plot:Plot", "building:House").at, [4000, 7000], "the house grows to the left");
});

test("a grid line stops where the furniture along its walls no longer fits", () => {
  const store = onPlot();
  const move = moveLine(house(store), store.json, { kind: "line", axis: "x", index: 1 }, 7600)!;
  const [line] = at(move.json, "plan:House", "grid").lines_x as number[];
  assert.ok(line! > 5000 && line! <= 5500, String(line));
});

test("furniture goes along its wall, into the room and to another wall", () => {
  const store = onPlot();
  const sofa = placed(store, "sofa");
  const from = centreOf(sofa.item);
  const go = (x: number, y: number): Json => at(moveTo(house(store), store.json, sofa.keys, { x, y })!.json, "plan:House", "room:Living", "sofa");
  assert.deepEqual(go(from.x, from.y + 520), { wall: "left", offset: 1300, width: 2200 });
  assert.equal(go(from.x + 1500, from.y).padding, 1500);
  assert.equal(go(2500, 3700).wall, "top");
  assert.equal(go(from.x, from.y + 5000).wall, "top", "pushed on into the corner");
});

test("what is set into a worktop moves with it", () => {
  const store = onPlot();
  const cabinet = placed(store, "cabinet");
  const from = centreOf(cabinet.item);
  const kitchen = at(moveTo(house(store), store.json, cabinet.keys, { x: from.x + 300, y: from.y })!.json, "plan:House", "room:Kitchen");
  assert.equal((kitchen.sink as Json).offset, (kitchen.cabinet as Json).offset as number + 600);
});

test("a door slides along the wall its rooms share, and a window to another outer wall, never to an inner one", () => {
  const store = onPlot();
  const door = placed(store, "door:Living-Kitchen");
  const moved = moveTo(house(store), store.json, door.keys, { x: 5000, y: 2600 })!;
  // On the wall of a room it is written in that room.
  assert.equal(at(moved.json, "plan:House")["door:Living-Kitchen"], undefined);
  const { offset, ...rest } = at(moved.json, "plan:House", "room:Kitchen", "door:Living-Kitchen");
  assert.deepEqual([typeof offset, rest], ["number", { width: 900, wall: "left" }]);
  assert.ok(Math.abs(centreOf(placedIn(houses(moved.plan, moved.json)[0]!, moved.json).find(({ keys }) => keys.at(-1) === "door:Living-Kitchen")!.item).y - 2600) <= 60);
  const middle = moveTo(house(store), store.json, door.keys, { x: 5000, y: 2030 })!;
  assert.deepEqual(at(middle.json, "plan:House", "door:Living-Kitchen"), { between: ["Living", "Kitchen"], width: 900, at: "center" });
  const window = placed(store, "window");
  assert.equal(at(moveTo(house(store), store.json, window.keys, { x: 100, y: 2000 })!.json, "plan:House", "room:Living", "window").wall, "left");
  const inner = moveTo(house(store), store.json, window.keys, { x: 4900, y: 2000 });
  assert.ok(!inner || at(inner.json, "plan:House", "room:Living", "window").wall === "bottom");
});

test("a door moved into a room by hand is found there by a patch written before", () => {
  const slid = (): PlanStore => {
    const store = onPlot();
    store.seen();
    store.move(moveTo(house(store), store.json, placed(store, "door:Living-Kitchen").keys, { x: 5000, y: 2600 })!, "door");
    return store;
  };
  const doorOf = (store: PlanStore): Json => at(store.json, "plan:House", "room:Kitchen")["door:Living-Kitchen"] as Json;
  const wider = slid();
  const { offset } = doorOf(wider);
  const result = wider.apply({ "plan:House": { "door:Living-Kitchen": { between: ["Living", "Kitchen"], at: "start", width: 800 } } });
  assert.deepEqual([result.errors, result.kept], [[], ["/plan:House/room:Kitchen/door:Living-Kitchen"]]);
  assert.deepEqual(doorOf(wider), { width: 800, wall: "left", offset });
  assert.equal(at(wider.json, "plan:House")["door:Living-Kitchen"], undefined, "there is one door");
  const without = slid();
  assert.deepEqual(without.apply({ "plan:House": { "door:Living-Kitchen": null, "opening:Living-Kitchen": { between: ["Living", "Kitchen"], width: 1200 } } }).errors, []);
  assert.equal(doorOf(without), undefined);
  const gone = slid();
  assert.deepEqual(gone.apply({ "plan:House": { "door:Living-Kitchen": null, "room:Kitchen": null } }).errors, []);
  assert.equal(at(gone.json, "plan:House")["room:Kitchen"], undefined);
});

test("a corner shower keeps to the corners of its room", () => {
  const store = onPlot({ "room:Kitchen": { ...(HOUSE["room:Kitchen"] as Json), fridge: null, shower: { wall: "bottom", offset: 0, width: 900, depth: 900, shape: "quadrant", corner: "start" } } });
  const moved = moveTo(house(store), store.json, placed(store, "shower").keys, { x: 7400, y: 600 })!;
  const shower = at(moved.json, "plan:House", "room:Kitchen", "shower");
  assert.deepEqual([shower.corner, shower.shape, shower.quadrant], ["end", "quadrant", undefined]);
  assert.ok((shower.offset as number) > 1500);
});

test("a turned and mirrored house is moved in as it is drawn", () => {
  for (const rotate of [90, 180, 270]) for (const mirror of [true, undefined]) {
    const store = onPlot();
    assert.deepEqual(store.apply({ "plot:Plot": { "building:House": { rotate, ...(mirror ? { mirror } : {}) } } }).errors, []);
    const one = house(store);
    const drawn = one.placement!.plan.furniture.map((item) => centreOf(item));
    one.plan.furniture.forEach((item, index) => {
      const point = one.out(centreOf(item));
      assert.ok(Math.hypot(point.x - drawn[index]!.x - one.placement!.offset.x, point.y - drawn[index]!.y - one.placement!.offset.y) < 2, `${rotate} ${mirror}`);
      const back = one.in(point);
      assert.ok(Math.hypot(back.x - centreOf(item).x, back.y - centreOf(item).y) < 2);
    });
    const move = moveLine(one, store.json, { kind: "line", axis: "x", index: 0 }, -1000)!;
    const far = { x: 8000, y: 4000 };
    const now = houses(move.plan, move.json)[0]!.out({ x: 9000, y: 4000 });
    assert.ok(Math.hypot(one.out(far).x - now.x, one.out(far).y - now.y) < 2, "the far wall stays");
  }
});

test("the land is made larger by its edges and corners, also to the left and downwards", () => {
  const store = onPlot({ tree: { at: [3000, 20000], width: 4000 } });
  const right = moveLand(store.plan!, store.json, 1, true, { x: 3000, y: 500 })!;
  assert.deepEqual(at(right.json, "plot:Plot").points, [[0, 0], [23000, 0], [23000, 24000], [0, 24000]]);
  const left = moveLand(store.plan!, store.json, 3, true, { x: -2000, y: 0 })!;
  assert.deepEqual(at(left.json, "plot:Plot").points, [[0, 0], [22000, 0], [22000, 24000], [0, 24000]]);
  assert.deepEqual(at(left.json, "plot:Plot", "tree").at, [5000, 20000]);
  assert.deepEqual(at(left.json, "plot:Plot", "building:House").at, [7000, 7000]);
  const narrow = moveLand(store.plan!, store.json, 1, true, { x: -15000, y: 0 })!;
  assert.ok(narrow.plan.plot!.bounds.maxX >= narrow.plan.sockets![0]!.bounds.maxX, "not through the house");
  assert.deepEqual((at(moveLand(store.plan!, store.json, 2, false, { x: -4000, y: -2000 })!.json, "plot:Plot").points as unknown[])[2], [16000, 22000]);
});

test("trees, buildings and gates go where they are put, and a plant keeps to its fence until it is pulled away", () => {
  const store = onPlot({ tree: { at: [3000, 20000], width: 4000 }, bush: { wall: "edge3", offset: 4000, padding: 500, width: 1000 } });
  const things = outdoors(store.plan!, store.json);
  const named = (kind: string) => things.find(({ keys }) => keys[1]!.startsWith(kind))!;
  const go = (kind: string, x: number, y: number): Json => {
    const from = middleOf(named(kind));
    return at(moveOutdoor(store.plan!, store.json, named(kind).keys, { x: from.x + x, y: from.y + y })!.json, ...named(kind).keys);
  };
  assert.deepEqual(go("tree", 1000, -2000).at, [4000, 18000]);
  assert.deepEqual(go("building", 1000, 2000).at, [6000, 9000]);
  assert.equal(go("gate", -3000, 0).offset, 6400);
  assert.equal(go("gate", 20000, 8000).edge, 2);
  const bush = go("bush", -1000, -300);
  assert.deepEqual([bush.wall, bush.offset, bush.padding], ["edge3", 5000, 800]);
  assert.ok(go("bush", 0, -8000).at);
});

test("a move by hand and a patch written before it go together, and the hand has the last word", () => {
  const store = onPlot({ tree: { at: [3000, 20000], width: 4000 } });
  store.beginStep("a bedroom on the right");
  store.seen();
  store.apply({ "room:Living": { armchair: { wall: "bottom", offset: 100, width: 850 } } });
  // Meanwhile: the wall, the sofa, the tree and the left fence.
  store.move(moveLine(house(store), store.json, { kind: "line", axis: "x", index: 1 }, 5400)!, "wall");
  store.move(moveTo(house(store), store.json, placed(store, "sofa").keys, { x: 500, y: 2400 })!, "sofa");
  store.move(moveLand(store.plan!, store.json, 3, true, { x: -2000, y: 0 })!, "fence");
  const sofa = at(store.json, "plan:House", "room:Living", "sofa").offset;
  assert.notEqual(sofa, 800);
  const result = store.apply({
    "plan:House": { grid: { lines_x: [5000, 8000, 11500] }, "room:Bedroom": { type: "bedroom", x: [2, 3], y: [0, 1] }, "room:Living": { sofa: { wall: "left", offset: 200 } } },
    "plot:Plot": { points: [[0, 0], [20000, 0], [20000, 26000], [0, 26000]], "tree:2": { at: [18000, 20000], width: 3000 } }
  });
  assert.deepEqual(result.errors, []);
  assert.deepEqual(at(store.json, "plan:House", "grid").lines_x, [5400, 8000, 11500]);
  assert.equal(at(store.json, "plan:House", "room:Living", "sofa").offset, sofa);
  assert.deepEqual(at(store.json, "plot:Plot").points, [[0, 0], [22000, 0], [22000, 26000], [0, 26000]]);
  assert.deepEqual(at(store.json, "plot:Plot", "tree:2").at, [20000, 20000]);
  assert.ok(result.kept.length >= 2);
  store.endStep();
  // Undone one at a time, the last first: the model's later changes, the fence, the sofa, the wall, its earlier ones.
  assert.deepEqual(store.undo(), ["a bedroom on the right"]);
  assert.deepEqual(store.undo(3), ["fence", "sofa", "wall"]);
  assert.ok(at(store.json, "plan:House", "room:Living").armchair);
  // Later words are meant for the plan as it is.
  store.move(moveTo(house(store), store.json, placed(store, "sofa").keys, { x: 500, y: 2400 })!, "sofa");
  store.seen();
  assert.ok(store.apply({ "room:Living": { sofa: { offset: 100 } } }).ok);
  assert.equal(at(store.json, "plan:House", "room:Living", "sofa").offset, 100);
});

const window = (store: PlanStore): Json => at(store.json, "plan:House", "room:Living", "window");
/** Drags an end of the living room's window by so many mm along its wall, as it is drawn. */
function pull(store: PlanStore, end: "low" | "high", by: number) {
  const one = house(store);
  const { keys, item } = placed(store, "window");
  const from = endsOf(item as Parameters<typeof endsOf>[0])[end];
  return resizeWindow(one, store.json, keys, end, { x: from.x + by, y: from.y - 700 });
}

test("a window is made wider and narrower by its ends, and the other end stays", () => {
  const store = onPlot();
  const after = (end: "low" | "high", by: number): Json => at(pull(store, end, by)!.json, "plan:House", "room:Living", "window");
  assert.deepEqual(after("high", 520), { wall: "bottom", offset: 1500, width: 2500 });
  assert.deepEqual(after("low", 520), { wall: "bottom", offset: 2000, width: 1500 });
  assert.deepEqual(after("low", -520), { wall: "bottom", offset: 1000, width: 2500 });
  assert.equal(after("high", -9000).width, 300, "no narrower than this");
  const { offset, width } = after("high", 1350);
  assert.equal((offset as number) + (width as number), 4800, "the usual distance from the corner");
  assert.ok(((after("high", 9000).offset as number) + (after("high", 9000).width as number)) <= 4900, "no further than its wall");
  assert.equal(pull(store, "high", 10), undefined);
});

test("a window stops at the next one, and keeps the door set into it", () => {
  const store = onPlot();
  assert.deepEqual(store.apply({ "room:Living": { window: { offset: 300, width: 1200 }, "window:2": { wall: "bottom", offset: 2500, width: 1200 } } }).errors, []);
  const wide = at(pull(store, "high", 2000)!.json, "plan:House", "room:Living", "window");
  assert.equal(wide.offset, 300);
  assert.ok((wide.width as number) > 1200 && (wide.width as number) <= 2200, String(wide.width));
  const glazed = onPlot();
  assert.deepEqual(glazed.apply({ "room:Living": { window: { tall: true }, door: { wall: "bottom", offset: 2000, width: 900, glass: true } } }).errors, []);
  assert.ok((at(pull(glazed, "high", -3000)!.json, "plan:House", "room:Living", "window").width as number) >= 1400);
  assert.equal(at(pull(glazed, "high", -3000)!.json, "plan:House", "room:Living", "door").offset, 2000);
});

test("a window of a turned and mirrored house is resized at the end that is held", () => {
  for (const [rotate, mirror] of [[90, false], [180, true], [270, true]] as const) {
    const store = onPlot();
    assert.deepEqual(store.apply({ "building:House": { rotate, mirror } }).errors, []);
    const one = house(store);
    const { keys, item } = placed(store, "window");
    const ends = endsOf(item as Parameters<typeof endsOf>[0]);
    const drawn = one.out({ x: ends.high.x + 500, y: ends.high.y });
    const move = resizeWindow(one, store.json, keys, "high", one.in(drawn))!;
    assert.deepEqual(at(move.json, "plan:House", "room:Living", "window"), { wall: "bottom", offset: 1500, width: 2500 });
  }
});

test("a patch written before a window was resized does not take its new width back", () => {
  const store = onPlot();
  store.beginStep("curtains");
  store.seen();
  store.move(pull(store, "high", 500)!, "window");
  const result = store.apply({ "room:Living": { window: { wall: "bottom", offset: 1500, width: 2000, curtains: true } } });
  assert.deepEqual(window(store), { wall: "bottom", offset: 1500, width: 2500, curtains: true });
  assert.deepEqual(result.kept, ["/plan:House/room:Living/window"]);
  store.seen();
  store.apply({ "room:Living": { window: { width: 1800 } } });
  assert.equal(window(store).width, 1800, "later words may");
  store.endStep();
});

test("each room is found by its keys, on its storey too", () => {
  assert.deepEqual(spacesIn(house(onPlot()), onPlot().json).map(({ keys }) => keys.join("/")), ["plan:House/room:Living", "plan:House/room:Kitchen"]);
});

test("a plan without a plot is moved in the same way", () => {
  const store = new PlanStore();
  assert.ok(store.open(CORE_EXAMPLE).ok);
  const one = house(store);
  assert.ok(placedIn(one, store.json).length > 5);
  const move = moveLine(one, store.json, { kind: "line", axis: "x", index: 0 }, -500)!;
  assert.deepEqual(move.shift, { x: 500, y: 0 });
});

test("the first room is told, and the land's own path and building are not", () => {
  const store = new PlanStore();
  store.begin();
  const before = store.json;
  store.apply({ "plan:House": { grid: { lines_x: [5000], lines_y: [4000] }, "room:Living": { type: "living", x: [0, 1], y: [0, 1] } } });
  assert.deepEqual(describeChanges(changesOf(before, store.json), before, store.json, store.plan), ["added living room, 4.9 by 3.9 metres"]);
});

test("a building's size is that of its outer walls, along the sides they are drawn on", () => {
  /** Its width and depth, mm, and how far its walls and its ground reach. */
  const sizeOf = (store: PlanStore, key = "building:House") => {
    const { sized, outline } = outdoors(store.plan!, store.json).find(({ keys }) => keys[1] === key)!;
    const xs = outline.map(({ x }) => x);
    return { size: [sized!.maxX - sized!.minX, sized!.maxY - sized!.minY], sized: sized!, ground: { minX: Math.min(...xs), maxX: Math.max(...xs) } };
  };
  const turn = (store: PlanStore, how: Json): void => assert.deepEqual(store.apply({ "plot:Plot": { "building:House": how } }).errors, []);
  const plain = onPlot();
  const wall = (sizeOf(plain).size[0]! - 8000) / 2;
  assert.ok(wall >= 200, "the walls stand outside the grid's outer lines");
  assert.deepEqual(sizeOf(plain).size, [8000 + 2 * wall, 4000 + 2 * wall]);
  assert.equal(sizeOf(plain).sized.minX, 5000, "from the outer face that stands at its place");
  turn(plain, { rotate: 90 });
  assert.deepEqual(sizeOf(plain).size, [4000 + 2 * wall, 8000 + 2 * wall], "turned a quarter, the two change places");
  turn(plain, { rotate: 180, mirror: true });
  assert.deepEqual(sizeOf(plain).size, [8000 + 2 * wall, 4000 + 2 * wall]);

  // An L: over all, as wide and as deep as its two wings reach.
  const stepped = onPlot({ grid: { lines_x: [5000, 8000], lines_y: [4000, 7000] }, "room:Bedroom": { type: "bedroom", x: [0, 1], y: [1, 2] }, "door:Living-Bedroom": { between: ["Living", "Bedroom"], width: 900 }, "door:outside-Living": { between: ["outside", "Living"], side: "left", width: 1000 } });
  assert.deepEqual(sizeOf(stepped).size, [8000 + 2 * wall, 7000 + 2 * wall]);

  // A terrace is ground the house takes up, and no part of its size, whichever way it is turned.
  const deck = onPlot({ grid: { lines_x: [5000, 8000, 11000], lines_y: [4000] }, "terrace:Deck": { x: [2, 3], y: [0, 1] } });
  assert.deepEqual(sizeOf(deck).size, [8000 + 2 * wall, 4000 + 2 * wall]);
  assert.ok(sizeOf(deck).ground.maxX - sizeOf(deck).sized.maxX > 2500, "the terrace is at its right");
  turn(deck, { mirror: true });
  assert.deepEqual(sizeOf(deck).size, [8000 + 2 * wall, 4000 + 2 * wall]);
  assert.ok(sizeOf(deck).sized.minX - sizeOf(deck).ground.minX > 2500, "and now at its left");
  turn(deck, { rotate: 90, mirror: false });
  assert.deepEqual(sizeOf(deck).size, [4000 + 2 * wall, 8000 + 2 * wall]);

  // A carport is as large as was asked, and a pool as its water, without the deck round it.
  const more = onPlot();
  assert.deepEqual(more.apply({ "plot:Plot": { "pool:Pool": { at: [1000, 15000], width: 6000, depth: 3000 }, "carport:Car": { at: [15000, 1000], width: 3000, depth: 5500 } } }).errors, []);
  assert.deepEqual(sizeOf(more, "pool:Pool").size, [6000, 3000]);
  assert.deepEqual(sizeOf(more, "carport:Car").size, [3000, 5500]);
});
