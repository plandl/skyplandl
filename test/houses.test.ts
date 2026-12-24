import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { formatPlan, resolveSource } from "@plandl/core";
import { Builder } from "../src/engine/builder.ts";
import type { StepReport } from "../src/engine/builder.ts";
import { roomsOf } from "../src/engine/house.ts";
import { readHouses } from "../src/engine/houses.ts";
import type { Houses } from "../src/engine/houses.ts";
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
  }, { show: () => ({ ok: true, said: "" }), isRoom: () => false, view: () => "the plan", file: async () => "", onState: () => {}, onReport: (report) => reports.push(report), onCost: () => {}, onError: assert.fail }, { houses: () => houses });
  const say = async (words: string): Promise<void> => {
    transcript.type(words, performance.now());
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
