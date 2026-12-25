import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildScene } from "@plandl/3d";
import type { Scene3D, Solid } from "@plandl/3d";
import { houses, moveTo } from "../src/engine/hand.ts";
import { PlanStore } from "../src/engine/plan.ts";
import type { Json } from "../src/engine/plan.ts";
import { heldAt, marksOf, Selection } from "../src/engine/select.ts";
import type { Held, Mark } from "../src/engine/select.ts";

const HOUSE: Json = {
  grid: { lines_x: [5000, 8000], lines_y: [4000] },
  "room:Living": { type: "living", x: [0, 1], y: [0, 1], window: { wall: "bottom", offset: 1500, width: 2000 }, sofa: { wall: "left", offset: 800, width: 2200 }, table: { wall: "top", offset: 2600, width: 1400, depth: 800 } },
  "room:Kitchen": { type: "kitchen", x: [1, 2], y: [0, 1], cabinet: { wall: "top", offset: 0, width: 1800 }, sink: { wall: "top", offset: 600, width: 800 } },
  "door:Living-Kitchen": { between: ["Living", "Kitchen"], width: 900 },
  "door:outside-Living": { between: ["outside", "Living"], side: "top", width: 1000 }
};

function setup(...patches: Json[]): PlanStore {
  const store = new PlanStore();
  store.begin();
  for (const patch of [{ "plan:House": HOUSE, "plot:Plot": { "tree:1": { at: [16000, 20000], width: 3000 } } }, ...patches]) assert.deepEqual(store.apply(patch).errors, []);
  return store;
}
const sceneOf = (store: PlanStore): Scene3D => buildScene(store.plan!);
const middle = ({ footprint }: Pick<Solid, "footprint">) => ({ x: footprint.reduce((sum, { x }) => sum + x, 0) / footprint.length, y: footprint.reduce((sum, { y }) => sum + y, 0) / footprint.length });
const UP = { x: 0, y: 0, z: 1 };
const click = (store: PlanStore, solid: Solid, facing = UP, at = middle(solid)): Held | undefined => heldAt({ solid, at: { ...at, z: facing.z < 0 ? solid.bottom : solid.top }, facing }, store.plan!, store.json);
const nameOf = (held: Held | undefined): string => (!held ? "nothing" : "keys" in held ? held.keys.slice(1).join("/") : `${held.kind} ${"axis" in held ? held.axis : ""}${held.index}`);

test("a click on a solid selects what it is of, however the house is turned", () => {
  for (const turn of [{}, { rotate: 90 }, { rotate: 180, mirror: true }, { rotate: 270 }]) {
    const store = setup({ "plot:Plot": { "building:House": turn } });
    assert.equal(store.plan!.plans![0]!.rotate, (turn as { rotate?: number }).rotate ?? 0);
    const { solids } = sceneOf(store);
    const found = new Set(solids.filter(({ id }) => /(furniture|window|door|gate)@/.test(id)).map((solid) => nameOf(click(store, solid))));
    assert.deepEqual([...found].sort(), ["door:Living-Kitchen", "door:outside-Living", "gate:Front", "room:Kitchen/cabinet", "room:Kitchen/sink", "room:Living/sofa", "room:Living/table", "room:Living/window", "tree:1"], JSON.stringify(turn));
    // Each is marked where it was clicked.
    for (const solid of solids.filter(({ id }) => /(furniture|window)@\d+$/.test(id))) {
      const [mark] = marksOf(click(store, solid)!, { solids } as Scene3D, store.plan!, store.json);
      const [a, b] = [middle(solid), middle(mark!)];
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 400, `${solid.id} ${JSON.stringify(turn)}`);
    }
  }
});

test("walls are the grid's lines, floors and ceilings the rooms, the roof the house", () => {
  const store = setup();
  const scene = sceneOf(store);
  const own = scene.solids.filter(({ id }) => id.startsWith("House/"));
  const walls = new Set(own.filter(({ kind }) => kind === "wall").map((solid) => nameOf(click(store, solid, { x: 1, y: 0, z: 0 }))));
  assert.deepEqual([...walls].sort(), ["line x0", "line x1", "line x2", "line y0", "line y1"]);
  const wall = click(store, own.find((solid) => solid.kind === "wall" && nameOf(click(store, solid)) === "line x1")!)!;
  const marks = marksOf(wall, scene, store.plan!, store.json);
  assert.equal(marks.length, 1, "one block over its door");
  assert.ok(marks[0]!.top - marks[0]!.bottom > 2000);
  const floor = own.find(({ id }) => id.startsWith("House/slab:0"))!;
  const place = store.plan!.plans![0]!.offset;
  const kitchen = { x: place.x + 6500, y: place.y + 1500 };
  assert.equal(nameOf(click(store, floor, UP, kitchen)), "room:Kitchen");
  assert.equal(nameOf(click(store, own.find(({ kind }) => kind === "roof")!, { x: 0, y: 0, z: -1 }, kitchen)), "room:Kitchen");
  assert.equal(nameOf(click(store, own.find(({ kind }) => kind === "roof")!, UP, kitchen)), "building:House");
  const fence = scene.solids.find(({ id }) => id.startsWith("fence:") && !id.includes("post"))!;
  assert.equal(nameOf(click(store, fence)), "edge 0");
  assert.equal(click(store, scene.solids.find(({ id }) => id.startsWith("plot:"))!), undefined, "the lawn is nothing");
  assert.equal(heldAt({ solid: undefined, at: { x: 0, y: 0, z: 0 }, facing: UP }, store.plan!, store.json), undefined);
});

test("every wall, piece of furniture, door and window of the ready-made houses can be selected and is marked where it is", () => {
  const { plans } = JSON.parse(readFileSync(new URL("../src-tauri/houses.json", import.meta.url), "utf8")) as { plans: { id: string; plandl: Json }[] };
  // The largest: two storeys, wings, terraces, balconies and stairs. All of them would take a minute.
  for (const one of [...plans].sort((a, b) => JSON.stringify(b.plandl).length - JSON.stringify(a.plandl).length).slice(0, 3)) {
    const { version, ...house } = one.plandl;
    const store = new PlanStore();
    store.begin();
    assert.deepEqual(store.apply({ ...house, "plot:Plot": { points: [[0, 0], [70_000, 0], [70_000, 70_000], [0, 70_000]], "building:House": { at: [15_000, 15_000], rotate: 90 } } }).errors, []);
    const scene = sceneOf(store);
    const marks = new Map<string, ReturnType<typeof marksOf>>();
    let count = 0;
    for (const solid of scene.solids.filter(({ id }) => /^House\/(wall:[^:]*:\d|furniture@|window@|door@)/.test(id))) {
      const held = click(store, solid);
      assert.ok(held, `${one.id}: ${solid.id}`);
      const key = JSON.stringify(held);
      if (!marks.has(key)) marks.set(key, marksOf(held, scene, store.plan!, store.json));
      const { x, y } = middle(solid);
      // Chairs stand round their table, which is marked without them.
      const [xs, ys, by] = [(mark: Mark) => mark.footprint.map((point) => point.x), (mark: Mark) => mark.footprint.map((point) => point.y), 700];
      assert.ok(marks.get(key)!.some((mark) => x > Math.min(...xs(mark)) - by && x < Math.max(...xs(mark)) + by && y > Math.min(...ys(mark)) - by && y < Math.max(...ys(mark)) + by), `${one.id}: ${solid.id} is ${key}`);
      count += 1;
    }
    assert.ok(count > 100);
  }
});

test("in a house of two storeys the room is the one on that storey", () => {
  const room = (name: string): Json => ({ [`room:${name}`]: { type: "bedroom", x: [0, 1], y: [0, 1] } });
  const store = new PlanStore();
  store.begin();
  assert.deepEqual(store.apply({ "plan:House": { grid: { lines_x: [7000], lines_y: [6000] }, "storey:Ground": { level: 0, height: 2700, ...room("Low") }, "storey:Upper": { level: 1, height: 2700, ...room("High") } } }).errors, []);
  const scene = sceneOf(store);
  const floors = scene.solids.filter(({ id }) => /^House\/slab:\d+:\d+$/.test(id));
  const [low, high] = [floors.find(({ id }) => id.includes("slab:0"))!, floors.find(({ id }) => id.includes("slab:1"))!];
  assert.match(nameOf(click(store, low)), /room:Low$/);
  assert.match(nameOf(click(store, high)), /room:High$/);
  assert.match(nameOf(click(store, high, { x: 0, y: 0, z: -1 })), /room:Low$/, "its underside is the ceiling of the room below");
  assert.equal(marksOf(click(store, high)!, scene, store.plan!, store.json)[0]!.bottom, high.top);
});

test("a selection stays with its thing, goes with it, and comes back when that is undone", () => {
  const store = setup();
  const sofa: Held = { kind: "placed", house: "plan:House House", keys: ["plan:House", "room:Living", "sofa"] };
  const selection = new Selection();
  const there = (held: Held): boolean => !("keys" in held) || held.keys.reduce<unknown>((at, key) => (at as Json | undefined)?.[key], store.json) !== undefined;
  store.onChange((cause) => selection.follow(store.plan, store.json, there, cause === "history"));
  const change = (patch: Json): void => { store.beginStep("x"); assert.deepEqual(store.apply(patch).errors, []); store.endStep(); };
  selection.choose(sofa, store.plan, store.json);
  change({ "plan:House": { "room:Living": { sofa: { offset: 1000 } } } });
  assert.deepEqual(selection.held, sofa);
  change({ "plan:House": { "room:Living": { sofa: null } } });
  assert.equal(selection.held, undefined);
  store.undo();
  assert.deepEqual(selection.held, sofa, "undone, it is selected again");
  store.redo();
  assert.equal(selection.held, undefined);
  change({ "plan:House": { "room:Living": { window: { width: 1800 } } } });
  store.undo(2);
  assert.equal(selection.held, undefined, "not after something else was done");

  // A door slid along its wall is written in a room, and comes back out when that is undone.
  const door: Held = { kind: "placed", house: "plan:House House", keys: ["plan:House", "door:Living-Kitchen"] };
  selection.choose(door, store.plan, store.json);
  store.move(moveTo(houses(store.plan!, store.json)[0]!, store.json, door.keys, { x: 5000, y: 2600 })!, "door");
  assert.deepEqual(selection.held, { ...door, keys: ["plan:House", "room:Kitchen", "door:Living-Kitchen"] });
  store.undo();
  assert.deepEqual(selection.held, door);

  // A wall is known by its place: a line more to its left makes it the next one.
  selection.choose({ kind: "line", house: "plan:House House", axis: "x", index: 1 }, store.plan, store.json);
  change({ "plan:House": { grid: { lines_x: [2500, 5000, 8000] }, "room:Living": { x: [0, 2] }, "room:Kitchen": { x: [2, 3] } } });
  assert.deepEqual(selection.held, { kind: "line", house: "plan:House House", axis: "x", index: 2 });
  store.undo();
  assert.deepEqual(selection.held, { kind: "line", house: "plan:House House", axis: "x", index: 1 });
  change({ "plan:House": { grid: { lines_x: [5400, 8000] } } });
  assert.deepEqual(selection.held, { kind: "line", house: "plan:House House", axis: "x", index: 1 }, "moved, it is the same wall");
});
