import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { formatPlan, resolveSource } from "@plandl/core";
import { Builder } from "../src/engine/builder.ts";
import type { StepReport } from "../src/engine/builder.ts";
import { roomsOf } from "../src/engine/house.ts";
import { readHouses } from "../src/engine/houses.ts";
import type { Houses } from "../src/engine/houses.ts";
import { placeHouse } from "../src/engine/place.ts";
import type { Wishes } from "../src/engine/place.ts";
import { PlanStore } from "../src/engine/plan.ts";
import type { Json } from "../src/engine/plan.ts";
import { instructions, SYSTEM_PROMPT, TOOLS } from "../src/engine/prompt.ts";
import { Transcript } from "../src/engine/transcript.ts";
import type { ModelRequest } from "../src/shared/model.ts";
import { switchOption, turnPlan } from "../src/engine/turn.ts";
import { entry, FILE } from "./houses.ts";

const read = (): Houses => readHouses(JSON.stringify(FILE)).houses!;

function setup(replies: [string, Json][][], houses: Houses | undefined = read()) {
  const store = new PlanStore();
  store.begin();
  const transcript = new Transcript();
  const requests: ModelRequest[] = [];
  const reports: StepReport[] = [];
  const builder = new Builder(store, transcript, {
    async ask(request, onEvent) {
      requests.push(structuredClone(request));
      for (const [index, [name, args]] of (replies.shift() ?? []).entries()) onEvent({ type: "call", call: { id: `c${requests.length}-${index}`, name, args: JSON.stringify(args) } });
    }
  }, { show: () => ({ ok: true, said: "" }), light: () => ({ ok: true, said: "showing it" }), lit: () => false, tours: () => false, isRoom: () => false, view: () => "the plan", file: async () => "", onState: () => {}, onReport: (report) => reports.push(report), onCost: () => {}, onError: assert.fail }, { houses: () => houses });
  const say = async (words: string): Promise<void> => {
    transcript.enter(words, performance.now());
    do await new Promise((done) => setTimeout(done, 5)); while (!builder.settled);
    await new Promise((done) => setTimeout(done, 5));
  };
  return { store, requests, reports, say };
}
const errors = (store: PlanStore) => store.plan!.diagnostics.filter(({ severity }) => severity === "error");
const plan = (store: PlanStore): Json => store.json["plan:House"] as Json;

test("a broken, foreign or newer file is told in words, and a plan that cannot be used is left out", () => {
  assert.match(readHouses("{").problem!, /damaged/);
  assert.match(readHouses("[]").problem!, /not one/);
  assert.match(readHouses(JSON.stringify({ ...FILE, version: 2 })).problem!, /newer SkyPlanDL/);
  const some = readHouses(JSON.stringify({ version: 1, plans: [...FILE.plans, { id: "x" }] }));
  assert.equal(some.houses!.plans.length, 3);
  assert.match(some.problem!, /1 of the 4/);
});

test("the search counts each value with the other wishes kept, and turns houses to fit", () => {
  const houses = read();
  const found = houses.search({ bedrooms: [3, 3] });
  assert.match(found, /^2 of 3 houses match/);
  assert.match(found, /bedrooms: 1: 1, 3: 2/);
  assert.match(found, /storeys: 1: 1, 2: 1/);
  assert.doesNotMatch(found, /lines_x/);
  assert.match(houses.search({ fits: [5, 10] }), /^2 of 3/);
  assert.match(houses.search({ fits: [5000, 10_000] }), /^2 of 3/, "millimetres are understood");
  assert.match(houses.search({ bedrooms: [1, 1], features: ["sauna"] }), /^0 of 3[\s\S]*without bedrooms 1/);
});

test("what the builder is told to write on the land is right in the language as it is", () => {
  const land = SYSTEM_PROMPT.slice(SYSTEM_PROMPT.indexOf("\nTHE LAND\n"), SYSTEM_PROMPT.indexOf("\nWHAT THE PERSON SELECTS"));
  const objects = [...land.matchAll(/"[a-z]+:[A-Z0-9]\w*":\{[^{}]*\}/g)].map(([text]) => text);
  assert.ok(objects.length >= 7, String(objects.length));
  const store = new PlanStore();
  store.begin();
  const { "plan:House": house } = entry("a", 8000, {}).plandl as Json;
  const plot = { ...(JSON.parse(`{${objects.join(",")}}`) as Json), "path:ToHouse": { from: "Front", to: "House", width: 1200 } };
  assert.deepEqual(store.apply({ "plan:House": house, "plot:Plot": plot } as Json).errors, []);
});

test("without houses the prompt and the tools are as they were", () => {
  assert.equal(instructions().system, SYSTEM_PROMPT);
  assert.equal(instructions().tools, TOOLS);
  assert.ok(instructions(read()).system.startsWith(SYSTEM_PROMPT));
});

test("a house is found, placed, turned and switched, each one step to undo", async () => {
  const { store, requests, reports, say } = setup([
    [["find_houses", { bedrooms: [3, 3] }]], [["place_house", { id: "b" }]],
    [["place_house", { turn: 90 }], ["change_plan", { patch: { "plan:House": { "room:Living": { label: "Den" } } } }]], [],
    [["place_house", { options: { yard: true, porch: false } }]]
  ]);
  await say("three bedrooms");
  assert.equal(requests.length, 2);
  assert.deepEqual(reports[0]!.done, ["placed House b, one storey, 3 bedrooms, 30 square metres"]);
  assert.equal(roomsOf(store.plan).length, 2);
  const first = store.text;
  await say("turn it");
  assert.match(reports[1]!.done[0]!, /^turned the house a quarter clockwise$/);
  assert.equal((plan(store)["room:Living"] as Json).label, undefined, "written for the plan before");
  assert.match(requests[3]!.messages.at(-1)!.content!, /The house was placed\. PLAN NOW/);
  await say("the yard");
  assert.deepEqual(reports[2]!.done, ["switched on yard", "switched off porch"]);
  assert.deepEqual((plan(store)["group:Outside"] as Json).default, ["Yard"]);
  assert.deepEqual(errors(store), []);
  store.undo(2);
  assert.equal(store.text, first);
  store.undo();
  assert.equal(roomsOf(store.plan).length, 0);
});

test("a path to a terrace turns with its house, and goes to the front door of one that has no such terrace", () => {
  const { "plan:House": house } = entry("a", 8000, {}).plandl as Json;
  const other = entry("b", 9000, {}).plandl as Json;
  const deck = { x: [0, 1], y: [1, 2], steps: { wall: "top" } };
  const grid = (house as Json).grid as { lines_x: number[]; lines_y: number[] };
  const withDeck = { ...(house as Json), grid: { ...grid, lines_y: [...grid.lines_y, grid.lines_y.at(-1)! + 3000] }, "terrace:Deck": deck };
  const paths = { "path:ToHouse": { from: "Front", to: "House" }, "path:Garden": { from: "Side", to: "House.Deck.top" }, "path:Back": { from: "Front", to: "House.Deck" } };
  const land = { points: [[0, 0], [40_000, 0], [40_000, 40_000], [0, 40_000]], "fence:1": { edge: 1, type: "open", beyond: "road" }, "gate:Front": { edge: 1, offset: 15_000, width: 1200 }, "gate:Side": { edge: 2, offset: 30_000, width: 1200 }, "building:House": { plan: "House", at: [12_000, 12_000] }, ...paths };
  const json = { version: "1.0", "plot:Plot": land, "plan:House": withDeck } as Json;
  const { plan } = resolveSource(formatPlan(json));
  assert.deepEqual(plan.diagnostics.filter(({ severity }) => severity === "error"), []);
  const placed = (wishes: Wishes, found?: Json): Json => {
    const result = placeHouse(json, plan, wishes, found);
    assert.ok(result.ok, result.ok ? "" : result.why);
    assert.deepEqual(resolveSource(result.text).plan.diagnostics.filter(({ severity }) => severity === "error"), []);
    return result.json["plot:Plot"] as Json;
  };
  assert.equal((placed({ quarters: 1 })["path:Garden"] as Json).to, "House.Deck.right");
  assert.equal((placed({ quarters: 2 })["path:Garden"] as Json).to, "House.Deck.bottom");
  const next = placed({}, other);
  assert.equal((next["path:Garden"] as Json).to, "House", "the side gate still has a path");
  assert.equal(next["path:Back"], undefined, "one from the front gate goes there already");
});

test("the model is not given the warnings a finished house came with, but those of later changes", async () => {
  const wardrobe = { "plan:House": { "room:Living": { wardrobe: { wall: "left", offset: 200, width: 900, depth: 300 } } } };
  const { store, requests, say } = setup([[["place_house", { id: "a" }]], [], [["place_house", { turn: 90 }]], [], [["change_plan", { patch: wardrobe }]], [], [], []]);
  const warned = (): string => /CHECKER'S WARNINGS[\s\S]*?\n\n/.exec(JSON.stringify(requests.at(-1)!.messages.at(-1)!.content).replaceAll("\\n", "\n"))?.[0] ?? "";
  await say("that one");
  assert.ok(store.plan!.diagnostics.some(({ severity }) => severity === "warning"), "it has some");
  await say("hello");
  assert.equal(warned(), "");
  await say("turn it");
  await say("hello");
  assert.equal(warned(), "", "turned");
  await say("a wardrobe");
  await say("hello");
  assert.match(warned(), /wardrobe/);
});

test("the suggested land grows for a house, and the person's own does not", async () => {
  const wide = readHouses(JSON.stringify({ version: 1, plans: [entry("w", 26000, {})] })).houses!;
  const suggested = setup([[["place_house", { id: "w" }]]], wide);
  await suggested.say("that one");
  assert.match(suggested.reports[0]!.done.at(-1)!, /^made the land \d+ by \d+ metres/);
  assert.deepEqual(errors(suggested.store), []);
  const own = setup([[["change_plan", { patch: { "plot:Plot": { points: [[0, 0], [18000, 0], [18000, 20000], [0, 20000]], "gate:Front": { offset: 8000 } } } }]], [["place_house", { id: "w" }]]], wide);
  await own.say("the plot is 18 by 20");
  await own.say("that one");
  assert.match(own.reports[1]!.failed[0]!, /the land is 18 x 20 m\. It does not fit/);
});

test("a house stands clear of a tree and inside a slanted fence", async () => {
  const { store, say } = setup([[["change_plan", { patch: { "plot:Plot": { points: [[0, 0], [20000, 0], [14000, 24000], [0, 24000]], "tree:1": { at: [7000, 8000], width: 4000, type: "deciduous" } } } }]], [["place_house", { id: "a" }]]]);
  await say("a slanted plot with a tree");
  await say("that one");
  assert.equal(roomsOf(store.plan).length, 2);
  assert.deepEqual(errors(store), []);
});

test("what is there only with an option not picked is turned right too", async () => {
  const { store, say } = setup([[["place_house", { id: "a", turn: 90, mirror: true }]], [["place_house", { options: { Yard: true } }]]]);
  await say("that one");
  await say("the yard");
  assert.deepEqual(errors(store), []);
  assert.ok(store.plan!.plans![0]!.plan.furniture.some(({ type }) => type === "FRIDGE"));
});

test("what stands on a terrace stays there when the terrace merged with it goes", () => {
  const { plandl } = entry("m", 8000, {}) as { plandl: Json };
  Object.assign(plandl["plan:House"] as Json, {
    grid: { lines_x: [5000, 8000], lines_y: [2000, 6000] },
    "room:Living": { type: "living", x: [0, 1], y: [1, 2] },
    "room:Kitchen": { type: "kitchen", x: [1, 2], y: [1, 2] },
    "terrace:Side:Outside:Porch": { x: [0, 1], y: [0, 1], merge: ["Deck"] },
    "terrace:Deck": { x: [1, 2], y: [0, 1], bench: { wall: "bottom", offset: 800, width: 1200, depth: 400 } },
    "door:outside-Living": { between: ["outside", "Living"], side: "left", width: 1000 }
  });
  const bench = (json: Json): number[] => {
    const { plan } = resolveSource(formatPlan(json));
    assert.deepEqual(plan.diagnostics.filter(({ severity }) => severity === "error"), []);
    return plan.furniture.find(({ type }) => type === "BENCH")!.footprint.flatMap(({ x, y }) => [Math.round(x), Math.round(y)]);
  };
  for (const mirror of [false, true]) for (const quarters of [0, 1, 2, 3]) {
    const { json } = turnPlan(plandl, { quarters, mirror })!;
    const off = switchOption(json, "Porch", false);
    assert.deepEqual(off.lost, []);
    assert.deepEqual(bench(off.json), bench(json), `${quarters} ${mirror}`);
    assert.deepEqual(bench(switchOption(off.json, "Porch", true).json), bench(json), `${quarters} ${mirror}, back`);
  }
});

test("an option is switched where its group stands in a storey", () => {
  const plandl: Json = { version: "1.0", "plan:House": {
    grid: { lines_x: [5000, 9000], lines_y: [4000, 6000] },
    "storey:Ground": { level: 0, height: 2700, "group:Outside": { pick: "any", default: ["Porch"] }, "room:Living": { type: "living", x: [0, 1], y: [0, 1] }, "terrace:Deck:Outside:Porch": { x: [0, 1], y: [1, 2] }, "terrace:Side:Outside:Yard": { x: [1, 2], y: [0, 1] } },
    "storey:Upper": { level: 1, height: 2700, "room:Bed": { type: "bedroom", x: [0, 1], y: [0, 1] } }
  } };
  const { json } = switchOption(switchOption(plandl, "Porch", false).json, "Yard", true);
  assert.deepEqual(resolveSource(formatPlan(json)).plan.terraces.map(({ name }) => name), ["Side"]);
  assert.equal((json["plan:House"] as Json)["group:Outside"], undefined);
});

/** Where these things stand in a plan: how far from its middle, and what the checker finds wrong. */
function standing(json: Json, ends: RegExp): { boxes: number[][]; wrong: string[] } {
  const { plan, document } = resolveSource(formatPlan(json));
  const outer = [...plan.rooms, ...plan.terraces, ...plan.stairs].flatMap(({ bounds: { minX, maxX, minY, maxY } }) => [{ x: minX, y: minY }, { x: maxX, y: maxY }]);
  const middle = (points: readonly { x: number; y: number }[], axis: "x" | "y"): number => (Math.min(...points.map((one) => one[axis])) + Math.max(...points.map((one) => one[axis]))) / 2;
  const things = [...plan.openings.filter(({ inferred }) => !inferred).map(({ location, start, end }) => ({ location, points: [start, end] })), ...(plan.railings ?? []).map(({ location, start, end }) => ({ location, points: [start, end] })), ...(plan.partitions ?? []).map(({ location, footprint }) => ({ location, points: footprint }))]
    .filter(({ location }) => ends.test(document.json!.pointers[location.line - 1]!));
  // A post parts a railing, and its parts come one by one.
  const whole = things.length > 0 ? [{ points: things.flatMap(({ points }) => points) }] : [];
  return {
    boxes: whole.map(({ points }) => [middle(points, "x") - middle(outer, "x"), middle(points, "y") - middle(outer, "y")]),
    wrong: plan.diagnostics.filter(({ severity }) => severity === "error").map(({ message }) => message)
  };
}

function staysWhenTurned(plandl: Json, ends: RegExp): void {
  const was = standing(plandl, ends);
  assert.deepEqual(was.wrong, []);
  assert.equal(was.boxes.length, 1);
  for (const mirror of [false, true]) for (const quarters of [0, 1, 2, 3]) {
    const turned = turnPlan(plandl, { quarters, mirror })!;
    const now = standing(turned.json, ends);
    assert.deepEqual([now.wrong, turned.lost], [[], []], `${quarters} ${mirror}`);
    let [x, y] = was.boxes[0] as [number, number];
    if (mirror) x = -x;
    for (let done = 0; done < quarters; done += 1) [x, y] = [y, -x];
    assert.ok(Math.hypot(now.boxes[0]![0]! - x, now.boxes[0]![1]! - y) < 5, `${quarters} ${mirror}: ${now.boxes[0]} for ${[x, y]}`);
  }
}

test("the opening from a room at the foot of a stair stays on its side when the house is turned", () => {
  const nook = (opening: Json): Json => ({ version: "1.0", "plan:House": {
    grid: { lines_x: [2000, 3000, 4000, 7000], lines_y: [1500, 4000] },
    "storey:Ground": { level: 0,
      height: 2700,
      "room:Hall": { type: "circulation", x: [0, 1], y: [0, 2] }, "room:Living": { type: "living", x: [3, 4], y: [0, 2] },
      "stair:Stair": { x: [1, 3], y: [0, 2], up: "top", shape: "u", turn: "left", first: 1500 },
      "room:Nook": { type: "circulation", x: [2, 3], y: [0, 1] },
      "opening:Nook-Stair": { between: ["Nook", "Stair"], width: 900, clearance: 0, ...opening }
    },
    "storey:Upper": { level: 1, height: 2500, "room:Loft": { type: "living", x: [0, 1], y: [0, 2] }, "room:Bed": { type: "bedroom", x: [3, 4], y: [0, 2] } }
  } });
  staysWhenTurned(nook({ side: "bottom" }), /opening:Nook-Stair$/);
  staysWhenTurned(nook({ side: "bottom", at: "start" }), /opening:Nook-Stair$/);
});

test("the opening to a stair stays on its stretch of the stair's wall when the house is turned", () => {
  const space = (type: string, x: Json[string], y: Json[string]): Json => ({ type, x, y });
  staysWhenTurned({ version: "1.0", "plan:House": {
    grid: { lines_x: [2000, 2900, 3900, 4800, 7000], lines_y: [4000, 4600, 6000] },
    "storey:Ground": { level: 0, height: 2700, "room:Hall": space("circulation", [0, 5], [1, 3]), "room:Living": space("living", [0, 1], [0, 1]), "room:Study": space("living", [4, 5], [0, 1]), "stair:Stair": { x: [1, 4], y: [0, 1], up: "top", shape: "u", turn: "left" } },
    "storey:Upper": { level: 1,
      height: 2500,
      "room:Loft": { ...space("circulation", [0, 5], [2, 3]), merge: ["West", "East"] }, "room:West": space("circulation", [0, 2], [1, 2]), "room:East": space("circulation", [3, 5], [1, 2]),
      // Between two ways to the stair.
      "room:Closet": space("storage", [2, 3], [1, 2]),
      "room:Bed": space("bedroom", [0, 1], [0, 1]), "room:Nursery": space("bedroom", [4, 5], [0, 1]),
      "opening:Loft-Stair": { between: ["Loft", "Stair"], side: "top", width: 800, at: "start" }
    }
  } }, /opening:Loft-Stair$/);
});

test("a railing parted by the posts of a roof stays where it is when the house is turned", () => {
  staysWhenTurned({ version: "1.0", "plan:House": {
    grid: { lines_x: [3000, 9000], lines_y: [10_500] },
    "room:Living": { type: "living", x: [1, 2], y: [0, 1] }, "roof:Deck": { over: "Deck" },
    "terrace:Deck": { x: [0, 1], y: [0, 1], "railing:1": { wall: "left", offset: 0, width: 3600 }, "railing:2": { wall: "left", offset: 6900, width: 3600 }, "railing:3": { wall: "top" }, "railing:4": { wall: "bottom" } }
  } }, /railing:2$/);
});

test("a partition across a step in its wall stays where it is when the house is turned", () => {
  staysWhenTurned({ version: "1.0", "plan:House": {
    grid: { lines_x: [3000, 5000, 9000], lines_y: [3000, 6000] },
    "room:Living": { type: "living", x: [0, 3], y: [1, 2], merge: ["Left", "Right"], partition: { wall: "bottom", offset: 4830, width: 120, depth: 900 } },
    "room:Left": { type: "living", x: [0, 1], y: [0, 1] }, "room:Right": { type: "living", x: [2, 3], y: [0, 1] }
  } }, /partition$/);
});

test("a house stands so that its outside steps are on the land too", async () => {
  const { plandl } = entry("s", 8000, {}) as { plandl: Json };
  Object.assign(plandl["plan:House"] as Json, { "terrace:Deck": { x: [1, 2], y: [1, 2], steps: { wall: "right", treads: 5 } }, grid: { lines_x: [5000, 8000], lines_y: [4000, 6000] } });
  const houses = readHouses(JSON.stringify({ version: 1, plans: [{ ...entry("s", 8000, {}), plandl }] })).houses!;
  // The house takes 10.2 m with its steps: in the middle of the land by its walls alone, they would be outside.
  const land = { "plot:Plot": { points: [[0, 0], [10_400, 0], [10_400, 24_000], [0, 24_000]], "gate:Front": { edge: 1, offset: 4000, width: 1200 } } };
  const { store, reports, say } = setup([[["change_plan", { patch: land }]], [["place_house", { id: "s", turn: 0, front: "bottom", mirror: false }]]], houses);
  await say("a narrow plot");
  await say("that one");
  assert.deepEqual([reports.at(-1)!.failed, errors(store)], [[], []]);
  assert.equal(store.plan!.sockets![0]!.steps!.length, 1);
  assert.equal(store.plan!.sockets![0]!.entrance.side, "BOTTOM", "it is not turned away from the street for them");
});

test("a house is placed in every orientation, and one that is unknown is not", async () => {
  for (const mirror of [false, true]) for (const turn of [0, 90, 180, 270]) {
    const { store, say } = setup([[["place_house", { id: "a", turn, mirror }]]]);
    await say("that one");
    assert.equal(roomsOf(store.plan).length, 2, `${turn} ${mirror}`);
    assert.deepEqual(errors(store), []);
  }
  const { store, reports, say } = setup([[["place_house", { id: "z" }]]]);
  await say("that one");
  assert.match(reports[0]!.failed[0]!, /There is no house z/, "told, though the model has let it be");
  assert.equal(roomsOf(store.plan).length, 0);
});

test("every house that comes with the app can be used, and PlanDL finds no error in it", () => {
  const { houses, problem } = readHouses(readFileSync(new URL("../src-tauri/houses.json", import.meta.url), "utf8"));
  assert.equal(problem, undefined);
  assert.equal(houses!.plans.length, 100);
  for (const { id, plandl } of houses!.plans) assert.deepEqual(resolveSource(formatPlan(plandl)).plan.diagnostics.filter(({ severity }) => severity === "error"), [], id);
});
