import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveSource } from "@plandl/core";
import { Builder } from "../src/engine/builder.ts";
import type { StepReport } from "../src/engine/builder.ts";
import { roomsOf } from "../src/engine/house.ts";
import { PlanStore } from "../src/engine/plan.ts";
import { Transcript } from "../src/engine/transcript.ts";
import { DEMO } from "../src/demo/script.ts";
import { play } from "../src/demo/player.ts";
import { SimulatedModel } from "../src/demo/simulated.ts";

test("the demo builds a house while the words come, repairs one change, and every plan shown has no errors", async () => {
  const store = new PlanStore();
  const transcript = new Transcript();
  const model = new SimulatedModel({ first: 15, each: 5 });
  const reports: StepReport[] = [];
  const shown: { rooms: string[]; turn: number }[] = [];
  const views: string[] = [];
  let turn = 0;
  let speaking = true;
  let whileSpeaking = 0;
  const clock = (): number => performance.now() * 20;
  const builder = new Builder(store, transcript, model, {
    show: (command) => { views.push(`${command.view} ${command.room ?? ""}`.trim()); return { ok: true, said: "shown" }; },
    light: () => ({ ok: true, said: "showing it" }),
    lit: () => false, tours: () => false,
    isRoom: (words) => ["living room", "kitchen"].includes(words),
    view: () => "the plan, 2D",
    file: async () => "saved",
    onState: () => {},
    onReport: (report) => reports.push(report),
    onCost: () => {},
    onError: (message) => assert.fail(message)
  }, { now: clock });
  store.onChange(() => {
    if (speaking) whileSpeaking += 1;
    if (!store.text) return;
    assert.deepEqual(resolveSource(store.text).plan.diagnostics.filter(({ severity }) => severity === "error"), []);
    shown.push({ rooms: roomsOf(store.plan).map(({ name }) => name), turn });
  });
  store.begin();
  shown.length = 0;
  await play(DEMO, { transcript, model, settled: () => { speaking = false; return builder.settled; }, now: clock, onTurn: (_, index) => { turn = index; speaking = true; } }, new AbortController().signal, 20);

  assert.deepEqual(shown[0], { rooms: ["Living"], turn: 0 });
  assert.ok(whileSpeaking >= 3, `the plan grew ${whileSpeaking} times while words were coming`);
  assert.deepEqual(roomsOf(store.plan).map(({ name }) => name).sort(), ["Bathroom", "Bedroom", "Hall", "Kitchen", "Living"]);
  assert.deepEqual(views, ["3d", "walk living room", "walk kitchen", "plan"]);
  assert.ok(model.requests.some(({ messages }) => messages.at(-1)!.role === "tool"), "the checker sent a change back");
  assert.deepEqual(reports.flatMap(({ failed }) => failed), []);
  assert.equal(JSON.stringify(store.json).includes("armchair"), false, "undone");
  assert.deepEqual(store.plan!.diagnostics.map(({ code, message }) => `${code}: ${message}`), []);
});
