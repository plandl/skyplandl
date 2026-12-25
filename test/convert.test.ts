import assert from "node:assert/strict";
import { test } from "node:test";
import { formatPlan } from "@plandl/core";
import { convertPlan } from "../src/engine/convert-plan.ts";
import { placeAsAsked } from "../src/engine/house-tools.ts";
import { readHouses } from "../src/engine/houses.ts";
import { PlanStore } from "../src/engine/plan.ts";
import type { Json } from "../src/engine/plan.ts";
import { entry } from "./houses.ts";

/** As SkyPlanDL saved one, without errors, with PlanDL 0.13.1: storeys in order, a pool's size, a round shower, and a door slid along its wall by hand. */
const OLD: Json = {
  version: "1.0",
  "plan:House": {
    grid: { lines_x: [5000, 8000], lines_y: [4000] },
    "storey:Cellar": { basement: true, height: 2400, "room:Store": { type: "storage", x: [0, 1], y: [0, 1] } },
    "storey:Ground": {
      height: 2700,
      "room:main": { type: "living", x: [0, 1], y: [0, 1], window: { wall: "bottom", offset: 1500, width: 2000 } },
      "room:Bath": { type: "bathroom", x: [1, 2], y: [0, 1], shower: { wall: "top", offset: 0, width: 900, depth: 900, quadrant: "start" } },
      "door:Main-Bath": { width: 800, wall: "Bath.left", offset: 2150 },
      "door:outside-Main": { between: ["outside", "main"], side: "left", width: 1000 }
    }
  },
  "plot:Plot": { points: [[0, 0], [20000, 0], [20000, 24000], [0, 24000]], "building:House": { plan: "House", at: [5000, 7000] }, "pool:Pool": { size: [8000, 4000], at: [9000, 17000] } }
};
const at = (json: Json, ...keys: string[]): Json => keys.reduce<Json>((object, key) => object[key] as Json, json);

test("a plan saved before the language was final opens, says so, and goes on like any other", () => {
  const store = new PlanStore();
  const text = formatPlan(OLD);
  assert.deepEqual(store.open(text), { ok: true, converted: true });
  assert.equal(store.unsaved, false, "nothing was done to it yet");
  const house = at(store.json, "plan:House");
  assert.deepEqual([at(house, "storey:Cellar").level, at(house, "storey:Ground").level], [-1, 0]);
  assert.equal(at(house, "storey:Ground", "room:Main").label, "main");
  assert.deepEqual(at(house, "storey:Ground", "room:Bath", "door:Main-Bath"), { width: 800, wall: "left", offset: 2150 });
  assert.deepEqual(at(house, "storey:Ground", "room:Bath", "shower"), { wall: "top", offset: 0, width: 900, depth: 900, shape: "quadrant", corner: "start" });
  assert.deepEqual(at(store.json, "plot:Plot", "pool:Pool"), { width: 8000, depth: 4000, at: [9000, 17000] });
  assert.deepEqual(store.apply({ "plan:House": { "storey:Ground": { "room:Main": { sofa: { wall: "top", offset: 500, width: 2000 } } } } }).errors, []);
  // Saved, it is a plan in the language as it is.
  assert.deepEqual(new PlanStore().open(store.text), { ok: true, converted: false });
});

test("a plan in the language as it is keeps its text, and one with other mistakes says what they are", () => {
  const store = new PlanStore();
  store.open(formatPlan(OLD));
  const { text } = store;
  assert.equal(convertPlan(text), undefined);
  const spaced = `${text}\n`;
  store.open(spaced);
  assert.equal(store.text, spaced);
  const broken = structuredClone(OLD);
  at(broken, "plan:House", "storey:Ground", "room:Bath").type = "swimming";
  const result = store.open(formatPlan(broken));
  assert.ok(!result.ok && /room:Bath: .*"type" must be one of/.test(result.message));
  assert.equal(store.text, spaced);
});

test("a house from a person's own file of the old form can be placed", () => {
  const { plandl, ...about } = entry("old", 8000, {});
  const plan = at(plandl as Json, "plan:House");
  const { grid, ...rooms } = plan;
  const { houses } = readHouses(JSON.stringify({ version: 1, plans: [{ ...about, plandl: { version: "1.0", "plan:House": { grid, "group:Outside": rooms["group:Outside"], "storey:Ground": { height: 2700, ...Object.fromEntries(Object.entries(rooms).filter(([key]) => !key.startsWith("group:"))) } } } }] }));
  const store = new PlanStore();
  store.begin();
  store.beginStep("that one");
  const placed = placeAsAsked({ id: "old" }, houses!, store);
  assert.ok(placed.ok, placed.text);
  assert.deepEqual(store.plan!.diagnostics.filter(({ severity }) => severity === "error"), []);
  assert.equal(at(store.json, "plan:House", "storey:Ground").level, 0);
});
