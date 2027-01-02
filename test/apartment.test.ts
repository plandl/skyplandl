import assert from "node:assert/strict";
import { test } from "node:test";
import type { PlanViewState, SunView } from "@plandl/viewer";
import { describeChanges } from "../src/engine/describe.ts";
import { Director } from "../src/engine/director.ts";
import type { SunStrip, Viewer } from "../src/engine/director.ts";
import type { Flight } from "../src/engine/flight.ts";
import { Places } from "../src/engine/places.ts";
import type { Spot } from "../src/engine/places.ts";
import { placeHouse } from "../src/engine/place.ts";
import type { Json } from "../src/engine/plan.ts";
import { PlanStore } from "../src/engine/plan.ts";
import { instructions } from "../src/engine/prompt.ts";
import { readWhen } from "../src/engine/season.ts";
import type { Asked } from "../src/engine/season.ts";

/** A flat along a corridor at the top, with its balcony at the bottom. */
const HOME: Json = {
  grid: { lines_x: [5000, 9000], lines_y: [1500, 6500, 8500] },
  "room:Living": { type: "living", x: [0, 1], y: [1, 2], sofa: { wall: "left", offset: 1000, width: 2200 }, window: { wall: "left", offset: 3500, width: 1000 } },
  "room:Bedroom": { type: "bedroom", x: [1, 2], y: [1, 2], bed: { wall: "right", offset: 1500, width: 1600 }, window: { wall: "bottom", offset: 1200, width: 1500 } },
  "room:Hall": { type: "circulation", x: [0, 2], y: [2, 3] },
  "terrace:Loggia": { x: [0, 1], y: [0, 1] },
  "door:outside-Hall": { between: ["outside", "Hall"], side: "top", width: 1000 },
  "door:Hall-Living": { between: ["Hall", "Living"], width: 900 },
  "door:Hall-Bedroom": { between: ["Hall", "Bedroom"], width: 900 },
  "door:Living-Loggia": { between: ["Living", "Loggia"], width: 1600, glass: true }
};
const { "terrace:Loggia": _loggia, "door:Living-Loggia": _door, ...INSIDE } = HOME;

/** A new plan, with a home on its land, and then whatever else is said. */
function said(...patches: Json[]): PlanStore {
  const store = new PlanStore();
  store.begin();
  for (const patch of patches) {
    store.beginStep("a home");
    const { ok, errors, leftOut } = store.apply(patch);
    assert.ok(ok, errors.join("\n"));
    assert.deepEqual(leftOut, []);
    store.endStep();
  }
  return store;
}
const flat = (home: Json = HOME): PlanStore => said({ "plan:House": { ...home, apartment: {} } });

test("a home made an apartment stands on no land, has no roof and no steps outside, and its file says so", () => {
  const store = said(
    { "plan:House": { ...HOME, roof: { type: "gable" }, "terrace:Loggia": { x: [0, 1], y: [0, 1], steps: { wall: "bottom" } } } },
    { "plan:House": { apartment: { level: 9 } } }
  );
  assert.deepEqual(Object.keys(store.json).sort(), ["plan:House", "version"]);
  assert.equal(store.json.version, "1.1");
  const home = store.json["plan:House"] as Json;
  assert.ok(!("roof" in home) && !("steps" in (home["terrace:Loggia"] as Json)));
  assert.equal(store.plan!.apartment!.level, 9);
  // One step back, it is the house on its land again.
  store.undo();
  assert.ok("plot:Plot" in store.json && "roof" in (store.json["plan:House"] as Json));
  assert.equal(store.json.version, "1.0");
});

test("an apartment drawn from nothing is one from its first room, and what is added later stays off the land", () => {
  const store = flat(INSIDE);
  assert.ok(!store.plan!.plot && store.plan!.apartment);
  const { ok, errors } = store.apply({ "terrace:Loggia": HOME["terrace:Loggia"], "door:Living-Loggia": HOME["door:Living-Loggia"] } as Json);
  assert.ok(ok, errors.join("\n"));
  assert.ok(!store.plan!.plot);
  // A roof over it is taken out again.
  store.apply({ "plan:House": { roof: { type: "hip" } } });
  assert.ok(!("roof" in (store.json["plan:House"] as Json)));
});

test("it is told that the home is an apartment, and how high", () => {
  const house = said({ "plan:House": INSIDE });
  const one = flat(INSIDE);
  const high = said({ "plan:House": { ...INSIDE, apartment: { level: 12 } } });
  const told = (a: PlanStore, b: PlanStore): string[] => describeChanges([], a.json, b.json, b.plan, a.plan);
  assert.deepEqual(told(house, one), ["made it an apartment in a building: no land and no roof"]);
  assert.deepEqual(told(one, house), ["made it a house"]);
  assert.deepEqual(told(one, high), ["the apartment is 12 storeys above the street"]);
  assert.deepEqual(told(one, one), []);
});

test("a house from the collection in the place of an apartment stands on land, and an apartment can be mirrored", () => {
  const { json, plan } = flat();
  const house = said({ "plan:House": INSIDE }).json["plan:House"] as Json;
  const placed = placeHouse(json, plan, {}, { version: "1.0", "plan:House": house });
  assert.ok(placed.ok, placed.ok ? "" : placed.why);
  assert.ok(placed.plan.plot && !placed.plan.apartment);
  const mirrored = placeHouse(json, plan, { mirror: true });
  assert.ok(mirrored.ok, mirrored.ok ? "" : mirrored.why);
  assert.ok(mirrored.plan.apartment && !mirrored.plan.plot);
});

/** What the viewer does of it, with the Sun strip. */
class FakeViewer implements Viewer {
  panel: SunView = { latitude: 51.5, longitude: 0, north: 0, dayOfYear: 172, minutes: 840 } as SunView;
  open = false;
  view: Partial<PlanViewState> = { mode: "2d" };
  readonly flights: Flight[] = [];
  readonly spots: Spot[] = [];
  state(): PlanViewState { return { ...this.view, ...(this.open ? { sun: this.panel } : {}) } as PlanViewState; }
  async apply(wanted: Partial<PlanViewState>): Promise<void> {
    const { sun, ...state } = wanted;
    if (sun) { this.panel = sun; this.open = true; } else if ("sun" in wanted) this.open = false;
    if (state.mode) delete this.view.walk;
    this.view = { ...this.view, ...state };
  }
  setSource(): void {}
  async walkIn(spot: Spot): Promise<void> { this.spots.push(spot); this.view = { ...this.view, mode: "3d", walk: { ...spot, pitch: 0 } }; }
  async glide(flight: Flight): Promise<"there"> {
    this.flights.push(flight);
    const { x, y, heading } = flight.at(flight.lasts);
    this.view = { ...this.view, walk: { storey: 0, x, y, heading: (heading * 180) / Math.PI, pitch: 0 } };
    return "there";
  }
  sunStrip(): SunStrip { return { shown: this.open, open: this.open, chosen: this.open }; }
  openSun(): SunView { this.open = true; return this.panel; }
  resetSun(): void {}
}
async function shown(store: PlanStore, options: { onRoom?: (words: string) => void; onTourEnd?: (words: string) => void } = {}): Promise<{ viewer: FakeViewer; director: Director }> {
  let at = 0;
  const viewer = new FakeViewer();
  const director = new Director(viewer, { ...options, now: () => at, sleep: async (ms) => { at += ms; } });
  await director.update(store.text, store.plan!);
  return { viewer, director };
}
const turn = (degrees: number): number => ((Math.round(degrees) % 360) + 360) % 360;
const read = (asked: Json): Asked => { const when = readWhen(asked); assert.ok(typeof when !== "string"); return when as Asked; };

test("from outside, an apartment is seen from its balcony, looking away from the building", async () => {
  const { viewer, director } = await shown(flat());
  const { said: words, done, ok } = director.show({ view: "outside" });
  await done;
  assert.ok(ok);
  assert.match(words, /balcony/);
  assert.equal(director.describe(), "walking in Loggia");
  assert.equal(turn(viewer.view.walk!.heading), 270);
  assert.notEqual(viewer.view.look, "outside");
  // From a room one goes there on foot, and looks out.
  await director.show({ view: "walk", room: "bedroom" }).done;
  assert.equal(director.describe(), "walking in Bedroom");
  const landed = viewer.spots.length;
  await director.show({ view: "outside" }).done;
  assert.equal(director.describe(), "walking in Loggia");
  assert.equal(turn(viewer.view.walk!.heading), 270);
  assert.equal(viewer.spots.length, landed, "on foot, not put down there");
  await director.show({ view: "walk", room: "hall" }).done;
  await director.show({ view: "walk", room: "the balcony" }).done;
  assert.equal(director.describe(), "walking in Loggia");
});

test("without a balcony one goes out into the corridor", async () => {
  const { viewer, director } = await shown(flat(INSIDE));
  const { said: words, done } = director.show({ view: "outside" });
  await done;
  assert.match(words, /corridor/);
  assert.equal(director.describe(), "walking in the building's corridor, at the front door");
  await director.show({ view: "walk", room: "living" }).done;
  const landed = viewer.spots.length;
  await director.show({ view: "outside" }).done;
  assert.match(director.describe(), /in the building's corridor/);
  assert.equal(viewer.spots.length, landed, "on foot, through the front door");
});

test("a season is seen from the balcony, or out of a window, and back to normal is the plan again", async () => {
  for (const [home, place] of [[HOME, "Loggia"], [INSIDE, "Living"]] as const) {
    const { viewer, director } = await shown(flat(home));
    const { done, note } = director.light(read({ season: "autumn" }));
    await done;
    assert.match(director.describe(), new RegExp(`^walking in ${place}; the sun and the season of`));
    assert.equal(note, undefined, "the city has trees to turn");
    await director.unlight().done;
    assert.equal(viewer.view.mode, "2d");
    assert.equal(director.describe(), "the plan, 2D");
    // Gone on to another room, one stays there.
    await director.light(read({ season: "winter" })).done;
    await director.show({ view: "walk", room: "bedroom" }).done;
    await director.unlight().done;
    assert.equal(director.describe(), "walking in Bedroom");
  }
});

test("a tour begins in the corridor, goes through every room, and says balcony and apartment", async () => {
  const rooms: string[] = [];
  let end = "";
  const { viewer, director } = await shown(flat(), { onRoom: (words) => rooms.push(words), onTourEnd: (words) => { end = words; } });
  const { said: words, done } = director.show({ view: "tour" });
  assert.equal(words, "starting a tour of the apartment");
  await done;
  const [first] = viewer.spots;
  assert.ok(new Places(flat().plan!).inCorridor(first!.x, first!.y));
  assert.equal(rooms.length, 3);
  assert.match(rooms[0]!, /^We come in through the hall/);
  assert.match(rooms.join(" "), /a door to the loggia/);
  assert.equal(end, "That was the whole of the apartment.");
});

test("the builder is told of apartments, and offers them no roof and no garden", () => {
  const { system, tools } = instructions();
  assert.match(system, /"apartment":\{\} in "plan:House"/);
  assert.match(system, /It has no garden, garage, basement or steps outside: offer none/);
  const spec = tools.find((tool) => tool.function.name === "read_spec")!;
  assert.match(JSON.stringify(spec), /"apartments"/);
});

test("none of the ready-made houses is an apartment", async () => {
  const { readFileSync } = await import("node:fs");
  const { plans } = JSON.parse(readFileSync(new URL("../src-tauri/houses.json", import.meta.url), "utf8")) as { plans: { id: string; plandl: Json }[] };
  assert.deepEqual(plans.filter(({ plandl }) => Object.values(plandl).some((plan) => typeof plan === "object" && plan !== null && "apartment" in plan)).map(({ id }) => id), []);
});
