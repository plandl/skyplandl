import assert from "node:assert/strict";
import { test } from "node:test";
import { changesOf } from "@plandl/core";
import { describeChanges, spoken } from "../src/engine/describe.ts";
import { PlanStore } from "../src/engine/plan.ts";
import type { Json } from "../src/engine/plan.ts";

const home = (plan: Json): Json => ({ "plan:House": plan });
const LIVING = { grid: { lines_x: [5000], lines_y: [4000] }, "room:Living": { type: "living", x: [0, 1], y: [0, 1] } };

function living(): PlanStore {
  const store = new PlanStore();
  assert.ok(store.apply(home(LIVING)).ok);
  return store;
}

test("a patch with an error in a room or the grid changes nothing", () => {
  const store = living();
  const before = store.text;
  const result = store.apply(home({ "room:Kitchen": { type: "kitchen", x: [0, 1], y: [0, 1] } }));
  assert.equal(result.ok, false);
  assert.ok(result.errors.length > 0);
  assert.equal(store.text, before);
  assert.equal(store.apply(home({ grid: { lines_x: [5000, 4000] } })).ok, false);
  assert.equal(store.text, before);
});

test("a piece that does not fit is left out, and the rest of the patch is drawn", () => {
  const store = living();
  const result = store.apply(home({ grid: { lines_x: [5000, 8000] }, "room:Office": { type: "office", x: [1, 2], y: [0, 1], desk: { wall: "right", offset: 3500, width: 1400 }, window: { wall: "right", offset: 500, width: 1000 } } }));
  assert.equal(result.ok, true);
  assert.deepEqual(result.leftOut, ["/plan:House/room:Office/desk"]);
  assert.match(result.errors[0]!, /desk/);
  const office = (store.json["plan:House"] as Json)["room:Office"] as Json;
  assert.ok(office.window);
  assert.equal(office.desk, undefined);
});

test("a piece moved to a place it does not fit stays where it was", () => {
  const store = living();
  assert.ok(store.apply(home({ "room:Living": { sofa: { wall: "left", offset: 500, width: 2200 } } })).ok);
  const before = store.text;
  const result = store.apply(home({ "room:Living": { sofa: { offset: 3000 } } }));
  assert.equal(result.ok, false);
  assert.equal(store.text, before);
});

test("a patch may leave out the plan's own key", () => {
  const store = living();
  assert.ok(store.apply({ "room:Living": { label: "Lounge" } }).ok);
  assert.equal(((store.json["plan:House"] as Json)["room:Living"] as Json).label, "Lounge");
});

test("a step is undone and redone as a whole", () => {
  const store = new PlanStore();
  store.beginStep("a living room with a sofa");
  store.apply(home(LIVING));
  store.apply(home({ "room:Living": { sofa: { wall: "left", offset: 500, width: 2200 } } }));
  store.endStep();
  const both = store.text;
  store.beginStep("and a chair");
  store.apply(home({ "room:Living": { armchair: { wall: "right", offset: 500, width: 800 } } }));
  store.endStep();
  assert.deepEqual(store.undo(), ["and a chair"]);
  assert.equal(store.text, both);
  assert.deepEqual(store.undo(5), ["a living room with a sofa"]);
  assert.equal(store.plan, undefined);
  assert.equal(store.redo(2).length, 2);
  assert.match(store.text, /armchair/);
  assert.deepEqual(store.redo(), []);
});

test("a file with errors is not opened, and the plan stays", () => {
  const store = living();
  const before = store.text;
  assert.equal(store.open("not json").ok, false);
  assert.equal(store.open('{"version":"1.0","plan:House":{}}').ok, false);
  assert.equal(store.text, before);
  assert.ok(store.open(before).ok);
  assert.equal(store.unsaved, false);
});

test("changes are told in plain words", () => {
  const store = living();
  const before = store.json;
  const planBefore = store.plan;
  store.apply(home({ grid: { lines_x: [6000] }, "room:Living": { tv_stand: { wall: "right", offset: 500, width: 1400 } } }));
  assert.deepEqual(describeChanges(changesOf(before, store.json), before, store.json, store.plan, planBefore), [
    "added TV stand in living room",
    "living room is larger, now 5.9 by 3.9 metres"
  ]);
  assert.equal(spoken("MainBedroom2"), "main bedroom 2");
});
