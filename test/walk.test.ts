import assert from "node:assert/strict";
import { test } from "node:test";
import type { PlanViewState } from "@plandl/viewer";
import { readFileSync } from "node:fs";
import { formatPlan, resolveSource } from "@plandl/core";
import { CORE_EXAMPLE } from "@plandl/core/spec";
import { Director } from "../src/engine/director.ts";
import type { Viewer } from "../src/engine/director.ts";
import { Places } from "../src/engine/places.ts";
import type { Spot } from "../src/engine/places.ts";
import { along, takingOver, turnBetween } from "../src/engine/flight.ts";
import type { Flight } from "../src/engine/flight.ts";
import type { Json } from "../src/engine/plan.ts";
import { PlanStore } from "../src/engine/plan.ts";

function example(): PlanStore {
  const store = new PlanStore();
  assert.ok(store.open(CORE_EXAMPLE).ok);
  return store;
}

class FakeViewer implements Viewer {
  /** The clock goes on while the camera flies. */
  passes: (ms: number) => void = () => {};
  readonly flights: Flight[] = [];
  async glide(flight: Flight): Promise<"there"> {
    this.flights.push(flight);
    this.passes(flight.lasts);
    const { x, y, heading } = flight.at(flight.lasts);
    this.view = { mode: "3d", walk: { storey: 0, x: Math.round(x), y: Math.round(y), heading: Math.round((heading * 180) / Math.PI), pitch: 0 } };
    return "there";
  }
  view: Partial<PlanViewState> = { mode: "2d" };
  readonly spots: Spot[] = [];
  sources = 0;
  state(): PlanViewState { return this.view as PlanViewState; }
  async apply(state: Partial<PlanViewState>): Promise<void> { this.view = { ...state }; }
  setSource(): void { this.sources += 1; }
  sunStrip(): never { throw new Error("not asked for here"); }
  openSun(): never { throw new Error("not asked for here"); }
  resetSun(): never { throw new Error("not asked for here"); }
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

test("the way to a room leads through the doors, and one can stand all along it", () => {
  const places = new Places(example().plan!);
  const { path, straight } = places.arrive(places.viewOf(places.find("bedroom")!)!, places.find("kitchen")!)!;
  assert.equal(straight, false);
  const rooms = [...new Set(path.map(({ x, y }) => places.at(x, y, 0)?.name))];
  assert.deepEqual(rooms, ["Bedroom", "Hall", "Living", "Kitchen"]);
  assert.ok(places.allows(path));
});

test("from room to room the way stays indoors, where two doors to the garden would be fewer", () => {
  const store = new PlanStore();
  store.begin();
  const house: Json = {
    grid: { lines_x: [5000, 9000, 12000], lines_y: [4500, 8000] },
    "room:Living": { type: "living", x: [0, 1], y: [0, 1] }, "room:Hall": { type: "circulation", x: [1, 2], y: [0, 1] }, "room:Kitchen": { type: "kitchen", x: [2, 3], y: [0, 1] }, "room:Bedroom": { type: "bedroom", x: [0, 1], y: [1, 2] },
    "door:Living-Hall": { between: ["Living", "Hall"], width: 900 }, "door:Hall-Kitchen": { between: ["Hall", "Kitchen"], width: 900 }, "door:Living-Bedroom": { between: ["Living", "Bedroom"], width: 800 },
    "door:outside-Bedroom": { between: ["outside", "Bedroom"], side: "left", width: 1600 }, "door:outside-Kitchen": { between: ["outside", "Kitchen"], side: "bottom", width: 1000 }
  };
  store.beginStep("a house");
  assert.deepEqual(store.apply({ "plan:House": house }).errors, []);
  const places = new Places(store.plan!);
  const { path } = places.arrive(places.viewOf(places.find("kitchen")!)!, places.find("bedroom")!)!;
  assert.deepEqual([...new Set(path.map(({ x, y }) => places.at(x, y, 0)?.name))], ["Kitchen", "Hall", "Living", "Bedroom"]);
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
  assert.equal(viewer.view.walk!.x, Math.round(before.x + 1000));
  assert.equal(viewer.view.walk!.y, Math.round(before.y));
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
  const director = new Director(viewer, { ...clock(), onRoom: (words) => rooms.push(words), onTourEnd: () => { ended = true; } });
  assert.equal(director.show({ view: "3d" }).ok, false);
  await director.update(store.text, store.plan!);
  assert.match(director.show({ view: "walk", room: "sauna" }).said, /no sauna/);
  await director.show({ view: "tour" }).done;
  assert.equal(rooms.length, 5);
  assert.match(rooms[0]!, /^We come in through the hall/);
  assert.match(rooms[1]!, /^This is the living room, 5\.3 by 2\.9 metres, open to the kitchen\. It has a sofa and a wide window\./);
  assert.ok(ended);
  rooms.length = 0;
  const { done } = director.show({ view: "tour" });
  director.stop();
  await done;
  assert.deepEqual(rooms, []);
  // Stopped, it goes on with the rooms not seen yet.
  await director.show({ view: "go_on" }).done;
  assert.ok(rooms.length >= 4);
  assert.equal(director.show({ view: "go_on" }).ok, false);
});

test("a walk takes as long as it should where a sleep lasts a second at least", async () => {
  const took: number[] = [];
  for (const slow of [0, 1000]) {
    const store = example();
    const viewer = new FakeViewer();
    const time = clock(slow);
    viewer.passes = (ms) => void time.sleep(ms);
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

test("a flight sets off and lands at rest, never goes sideways fast, and turns no faster than one can follow", () => {
  const places = new Places(example().plan!);
  const { path, looks } = places.arrive(places.viewOf(places.find("bedroom")!)!, places.find("kitchen")!)!;
  const flight = along(path, { heading: 0, pitch: 0 }, looks[0]!, 2600);
  const speed = (ms: number): number => { const [a, b] = [flight.at(ms), flight.at(ms + 20)]; return Math.hypot(b.x - a.x, b.y - a.y) / 0.02; };
  assert.ok(speed(0) < 200 && speed(flight.lasts - 20) < 50);
  for (let ms = 0; ms < flight.lasts; ms += 20) {
    assert.ok(speed(ms) < 2700);
    assert.ok(Math.abs(turnBetween(flight.at(ms).heading, flight.at(ms + 20).heading)) < 1.8 * 0.02 + 1e-6);
  }
  const end = flight.at(flight.lasts);
  assert.deepEqual([end.x, end.y], [path.at(-1)!.x, path.at(-1)!.y]);
  assert.ok(Math.abs(turnBetween(end.heading, looks[0]!)) < 1e-9);
  // One that is cut short is taken over where it had got to.
  const [cut, next] = [flight.at(1500), along(path.toReversed(), flight.at(1500), 0, 2600)];
  const joined = takingOver(flight, 1500, next);
  assert.ok(Math.hypot(joined.at(0).x - cut.x, joined.at(0).y - cut.y) < 1);
  assert.deepEqual(joined.at(next.lasts), next.at(next.lasts));
});

test("a stair is walked up, and a tour sees one storey before the other", () => {
  const { plans } = JSON.parse(readFileSync(new URL("../src-tauri/houses.json", import.meta.url), "utf8")) as { plans: { plandl: Json }[] };
  const places = new Places(plans.map(({ plandl }) => resolveSource(formatPlan(plandl)).plan).find((plan) => plan.storeys?.length === 2)!);
  const seen = new Set<string>();
  const storeys: number[] = [];
  let at = places.outside()!;
  for (let room = places.next(at, seen); room; room = places.next(at, seen)) {
    seen.add(places.keyOf(room));
    const { path, straight } = places.arrive(at, room)!;
    assert.equal(straight, false, room.name);
    // Evenly up: no jump from step to step.
    for (let index = 1; index < path.length; index += 1) assert.ok(Math.abs(path[index]!.z - path[index - 1]!.z) < 140);
    storeys.push(places.storeyOf(room));
    at = { ...path.at(-1)!, storey: places.storeyOf(room), heading: 0 };
  }
  assert.deepEqual(storeys, [...storeys].sort());
  assert.equal(new Set(storeys).size, 2);
});
