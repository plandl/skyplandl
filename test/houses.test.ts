import assert from "node:assert/strict";
import { test } from "node:test";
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

/** Invented for these tests: a hall and living room with a kitchen beside them, as wide as asked. */
function entry(id: string, width: number, about: Json): Json {
  const plan: Json = {
    grid: { lines_x: [5000, width], lines_y: [4000] },
    "group:Outside": { pick: "any", default: ["Porch"] },
    "room:Living": { type: "living", x: [0, 1], y: [0, 1], window: { wall: "top", offset: 1500, width: 2000 }, sofa: { wall: "left", offset: 800, width: 2200 } },
    "room:Kitchen": { type: "kitchen", x: [1, 2], y: [0, 1], sink: { wall: "top", offset: 600, width: 800 }, "table:1:Outside:Porch": { wall: "right", offset: 1000, width: 900 }, "fridge:1:Outside:Yard": { wall: "bottom", offset: 100, width: 600 } },
    "door:Living-Kitchen": { between: ["Living", "Kitchen"], width: 900 },
    "door:outside-Living": { between: ["outside", "Living"], side: "bottom", width: 1000 }
  };
  return { id, name: `House ${id}`, description: "Invented.", style: "modern", properties: { storeys: 1, bedrooms: 1, bathrooms: 1, area: 30, shape: "rectangle", orientation: { living: ["back"] }, features: [], ...about }, plandl: { version: "1.0", "plan:House": plan } };
}
const FILE = { version: 1, plans: [entry("a", 8000, {}), entry("b", 9000, { bedrooms: 3, features: ["sauna"] }), entry("c", 17000, { bedrooms: 3, storeys: 2 })] };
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

test("a house is placed in every orientation, and one that is unknown is not", async () => {
  for (const mirror of [false, true]) for (const turn of [0, 90, 180, 270]) {
    const { store, say } = setup([[["place_house", { id: "a", turn, mirror }]]]);
    await say("that one");
    assert.equal(roomsOf(store.plan).length, 2, `${turn} ${mirror}`);
    assert.deepEqual(errors(store), []);
  }
  const { store, say } = setup([[["place_house", { id: "z" }]]]);
  await say("that one");
  assert.equal(roomsOf(store.plan).length, 0);
});
