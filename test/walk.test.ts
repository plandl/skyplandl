import assert from "node:assert/strict";
import { test } from "node:test";
import type { PlanViewState } from "@plandl/viewer";
import { CORE_EXAMPLE } from "@plandl/core/spec";
import { Director } from "../src/engine/director.ts";
import type { Viewer } from "../src/engine/director.ts";
import { Places } from "../src/engine/places.ts";
import type { Spot } from "../src/engine/places.ts";
import { PlanStore } from "../src/engine/plan.ts";

function example(): PlanStore {
  const store = new PlanStore();
  assert.ok(store.open(CORE_EXAMPLE).ok);
  return store;
}

class FakeViewer implements Viewer {
  view: Partial<PlanViewState> = { mode: "2d" };
  readonly spots: Spot[] = [];
  sources = 0;
  state(): PlanViewState { return this.view as PlanViewState; }
  async apply(state: Partial<PlanViewState>): Promise<void> { this.view = { ...state }; }
  setSource(): void { this.sources += 1; }
  openSun(): never { throw new Error("not asked for here"); }
  async walkIn(spot: Spot): Promise<void> { this.spots.push(spot); this.view = { mode: "3d", walk: { ...spot, pitch: 0 } }; }
}

/** Sleeps that take no time but the clock's; `slow` is the least a sleep lasts, as when the system saves power. */
function clock(slow = 0): { now: () => number; sleep: (ms: number) => Promise<void> } {
  let at = 0;
  return { now: () => at, sleep: async (ms) => { at += Math.max(ms, slow); } };
}

test("a room is found by its name, its type or a part of it", () => {
  const places = new Places(example().plan!);
  assert.equal(places.find("the living room")?.name, "Living");
  assert.equal(places.find("Bathroom")?.name, "Bath");
  assert.equal(places.find("the hall")?.name, "Hall");
  assert.equal(places.find("the garage"), undefined);
});

test("the way to a room leads through the doors", () => {
  const places = new Places(example().plan!);
  const from = places.spotIn(places.find("bedroom")!)!;
  const route = places.route(from, places.find("kitchen")!);
  const rooms = route.map(({ x, y, storey }) => places.at(x, y, storey)?.name);
  assert.deepEqual([...new Set(rooms)].filter((name) => name !== "Bedroom"), ["Hall", "Living", "Kitchen"]);
  assert.ok(route.every(({ x, y, storey }) => places.clear(x, y, storey)), "every stop can be stood on");
  assert.equal(places.tour()[0]?.name, "Hall");
  assert.equal(places.tour().length, 5);
});

test("a walk goes on in the same place of the same room when the plan changes round it", async () => {
  const store = example();
  const viewer = new FakeViewer();
  const director = new Director(viewer, clock());
  await director.update(store.text, store.plan!);
  await director.show({ view: "walk", room: "kitchen" }).done;
  const before = viewer.view.walk!;
  assert.equal(director.describe(), "walking in Kitchen");
  // The bedroom grows by a metre, which moves the kitchen.
  assert.ok(store.apply({ "plan:House": { grid: { lines_x: [5100, 6400, 8200] } } }).ok);
  await director.update(store.text, store.plan!);
  assert.equal(viewer.view.walk!.x, before.x + 1000);
  assert.equal(viewer.view.walk!.y, before.y);
  assert.equal(director.describe(), "walking in Kitchen");
  // A table put where one stands: a step aside, in the same room.
  const places = new Places(store.plan!);
  const { minX } = places.find("kitchen")!.bounds;
  viewer.view.walk = { ...viewer.view.walk!, x: minX + 500, y: 4500 };
  assert.ok(store.apply({ "plan:House": { "room:Kitchen": { table: { wall: "left", offset: 1300, width: 900, depth: 700 } } } }).ok);
  await director.update(store.text, store.plan!);
  const after = viewer.view.walk!;
  assert.ok(new Places(store.plan!).clear(after.x, after.y, 0));
  assert.equal(director.describe(), "walking in Kitchen");
});

test("a tour goes through every room, stops when told, and says what cannot be shown", async () => {
  const store = example();
  const viewer = new FakeViewer();
  const rooms: string[] = [];
  let ended = false;
  const director = new Director(viewer, { ...clock(), onRoom: (name) => rooms.push(name), onTourEnd: () => { ended = true; } });
  assert.equal(director.show({ view: "3d" }).ok, false);
  await director.update(store.text, store.plan!);
  assert.match(director.show({ view: "walk", room: "sauna" }).said, /no sauna/);
  await director.show({ view: "tour" }).done;
  assert.deepEqual([...rooms].sort(), ["Bath", "Bedroom", "Hall", "Kitchen", "Living"]);
  assert.ok(ended);
  rooms.length = 0;
  const { done } = director.show({ view: "tour" });
  director.stop();
  await done;
  assert.deepEqual(rooms, []);
});

test("a walk takes as long as it should where a sleep lasts a second at least", async () => {
  const took: number[] = [];
  for (const slow of [0, 1000]) {
    const store = example();
    const viewer = new FakeViewer();
    const time = clock(slow);
    const director = new Director(viewer, time);
    await director.update(store.text, store.plan!);
    await director.show({ view: "walk", room: "bedroom" }).done;
    const from = time.now();
    await director.show({ view: "walk", room: "kitchen" }).done;
    assert.equal(director.describe(), "walking in Kitchen");
    took.push(time.now() - from);
  }
  assert.ok(took[0]! > 0);
  assert.equal(took[1], took[0]);
});
