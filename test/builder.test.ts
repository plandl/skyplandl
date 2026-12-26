import assert from "node:assert/strict";
import { test } from "node:test";
import { Builder } from "../src/engine/builder.ts";
import type { StepReport } from "../src/engine/builder.ts";
import { houses, moveLine } from "../src/engine/hand.ts";
import { PlanStore } from "../src/engine/plan.ts";
import type { Json } from "../src/engine/plan.ts";
import { Transcript } from "../src/engine/transcript.ts";
import type { ModelClient, ModelRequest } from "../src/shared/model.ts";

type Calls = [name: string, args: Json][];
/** A function is run once the model is asked: something happens while it works. */
type Reply = Calls | Error | "hang" | (() => Calls);

/** A builder whose model gives the replies in turn. */
function setup(replies: Reply[], picked?: () => string | undefined) {
  const store = new PlanStore();
  const transcript = new Transcript();
  const requests: ModelRequest[] = [];
  const reports: StepReport[] = [];
  const errors: string[] = [];
  let ids = 0;
  const model: ModelClient = {
    async ask(request, onEvent, signal) {
      requests.push(structuredClone(request));
      const next = replies.shift() ?? [];
      const reply = typeof next === "function" ? next() : next;
      if (reply instanceof Error) throw reply;
      if (reply === "hang") return new Promise((_, stop) => signal.addEventListener("abort", () => stop(new Error("Stopped"))));
      for (const [name, args] of reply) onEvent({ type: "call", call: { id: `c${++ids}`, name, args: JSON.stringify(args) } });
    }
  };
  const builder = new Builder(store, transcript, model, {
    show: ({ view }) => ({ ok: true, said: `showing ${view}` }),
    light: () => ({ ok: true, said: "showing it" }),
    lit: () => false, tours: () => false,
    isRoom: () => false,
    view: () => "the plan, 2D",
    ...(picked ? { picked: () => { const now = picked(); return now === undefined ? undefined : { id: now, now: () => now }; } } : {}),
    file: async (action) => `did ${action}`,
    onState: () => {},
    onReport: (report) => reports.push(report),
    onCost: () => {},
    onError: (message) => errors.push(message)
  });
  const settle = async (): Promise<void> => {
    do await new Promise((done) => setTimeout(done, 5)); while (!builder.settled);
    await new Promise((done) => setTimeout(done, 5));
  };
  const say = (text: string): void => transcript.enter(text, performance.now());
  return { store, transcript, builder, requests, reports, errors, settle, say };
}

const LIVING: Json = { "plan:House": { grid: { lines_x: [5000], lines_y: [4000] }, "room:Living": { type: "living", x: [0, 1], y: [0, 1] } } };
const sofa = (offset: number): Json => ({ "plan:House": { "room:Living": { sofa: { wall: "left", offset, width: 2200 } } } });

test("errors go back to the model, which repairs them in the same step", async () => {
  const { store, requests, reports, settle, say } = setup([[["change_plan", { patch: LIVING }], ["change_plan", { patch: sofa(3000) }]], [["change_plan", { patch: sofa(500) }]]]);
  say("a living room with a sofa");
  await settle();
  assert.equal(requests.length, 2);
  const sent = requests[1]!.messages.filter(({ role }) => role === "tool");
  assert.match(sent[0]!.content!, /^Changed: added/);
  assert.match(sent[1]!.content!, /^Nothing was changed[\s\S]*sofa/);
  assert.deepEqual(reports.map(({ done, failed }) => ({ done, failed })), [{ done: ["added living room, 4.9 by 3.9 metres with sofa"], failed: [] }]);
  store.undo();
  assert.equal(store.plan, undefined, "one step to undo");
});

test("what cannot be repaired is given up, said, and never shown", async () => {
  const wrong: Reply = [["change_plan", { patch: sofa(3000) }]];
  const { store, requests, reports, settle, say } = setup([[["change_plan", { patch: LIVING }]], wrong, wrong, wrong, wrong, wrong]);
  say("a living room");
  await settle();
  const shown = store.text;
  say("a sofa in the corner");
  await settle();
  assert.equal(requests.length, 5);
  assert.equal(store.text, shown);
  assert.equal(reports[1]!.failed.length, 1);
});

test("the model sees the plan, what was done and only the new words as new", async () => {
  const { requests, settle, say } = setup([[["change_plan", { patch: LIVING }]], []]);
  say("a living room");
  await settle();
  say("lovely");
  await settle();
  const [system, user] = requests[1]!.messages;
  assert.equal(system!.content, requests[0]!.messages[0]!.content, "the cached part never changes");
  assert.match(user!.content!, /"room:Living"/);
  assert.match(user!.content!, /\[step 1\] "a living room" -> added living room/);
  assert.match(user!.content!, /NEW WORDS\n"lovely"$/);
});

test("the person stops a step, and the next words are heard", async () => {
  const { transcript, builder, requests, reports, errors, settle, say } = setup(["hang", [["change_plan", { patch: LIVING }]]]);
  say("a castle");
  await new Promise((done) => setTimeout(done, 10));
  assert.ok(builder.busy);
  transcript.enter("wait, just a living room", performance.now());
  await settle();
  assert.equal(requests.length, 2);
  assert.equal(reports.length, 2);
  assert.deepEqual(errors, []);
});

test("a network problem is told, and the plan and the loop go on", async () => {
  const { store, reports, errors, settle, say } = setup([new Error("OpenRouter cannot be reached."), [["change_plan", { patch: LIVING }]]]);
  say("a living room");
  await settle();
  assert.deepEqual(errors, ["OpenRouter cannot be reached."]);
  assert.deepEqual(reports[0]!.failed, ["OpenRouter cannot be reached."]);
  say("a living room please");
  await settle();
  assert.equal(store.plan!.rooms.length, 1);
});

test("after a pause, what was asked at length is compared with the plan, and what was forgotten is added", async () => {
  const { store, requests, reports, settle, say } = setup([[["change_plan", { patch: LIVING }]], [["change_plan", { patch: { "plan:House": { "room:Living": { sofa: { wall: "top", offset: 500, width: 2000 } } } } }]], []]);
  say("a living room, five and a half metres by four, with a sofa");
  await settle();
  await new Promise((done) => setTimeout(done, 500));
  await settle();
  assert.equal(requests.length, 2);
  assert.match(JSON.stringify(requests[1]!.messages.at(-1)), /CHECK.*five and a half metres by four, with a sofa/);
  assert.match(store.text, /sofa/);
  assert.equal(reports.length, 2);
  store.undo();
  assert.equal(store.plan, undefined, "undone together");
  store.redo();
  say("bigger");
  await settle();
  await new Promise((done) => setTimeout(done, 500));
  assert.equal(requests.length, 3, "short words are not looked at twice");
});

test("what is moved by hand while the model writes stays, and the model is told", async () => {
  const { store, requests, settle, say } = setup([[["change_plan", { patch: LIVING }]], [["change_plan", { patch: sofa(500) }], ["change_plan", { patch: { "plan:House": { "room:Living": { sofa: { offset: 9000 } } } } }]], [["change_plan", { patch: { "plan:House": { "room:Living": { label: "Lounge" } } } }]]]);
  say("a living room");
  await settle();
  let moved = false;
  store.onChange(() => {
    const plan = (store.json["plan:House"] as Json)["room:Living"] as Json;
    if (moved || !plan.sofa) return;
    moved = true;
    queueMicrotask(() => {
      const house = houses(store.plan!, store.json)[0]!;
      store.move(moveLine(house, store.json, { kind: "line", axis: "x", index: 1 }, 6000)!, "wall");
    });
  });
  say("a sofa");
  await settle();
  const again = requests[2]!.messages.map(({ content }) => content ?? "").join("\n");
  assert.match(again, /Meanwhile the person moved things by hand/);
  assert.deepEqual(((store.json["plan:House"] as Json).grid as Json).lines_x, [6000]);
  assert.deepEqual(store.undo(), ["a sofa"]);
  assert.deepEqual(store.undo(), ["wall"]);
  assert.deepEqual(store.undo(), ["a sofa"]);
});

test("the model is told what is selected, also when it changes while it works, and what \"this\" was when it was said", async () => {
  let selected: string | undefined = "/plan:House/room:Living (the living room)";
  const { requests, settle, say } = setup([
    () => {
      // Then they click the sofa and go on talking.
      selected = "/plan:House/room:Living/sofa (the sofa)";
      say("and turn this one round to the window please");
      return [["change_plan", { patch: LIVING }], ["change_plan", { patch: sofa(3000) }]];
    },
    [["change_plan", { patch: sofa(500) }]], []
  ], () => selected);
  say("put a sofa in this one");
  // Selected after it was said, and before the model is asked: not what was meant.
  selected = "/plan:House/room:Bath (the bathroom)";
  await settle();
  const asked = (index: number): string => requests[index]!.messages.findLast(({ role }) => role === "user")!.content!;
  assert.match(asked(0), /^SELECTED: \/plan:House\/room:Living \(the living room\)$/m);
  assert.match(asked(1), /gone on\. SELECTED: .*sofa/);
  selected = undefined;
  say("thanks");
  await settle();
  const last = asked(requests.length - 1);
  assert.doesNotMatch(last, /^SELECTED/m);
  assert.match(last, /\(selected: \/plan:House\/room:Living\) ->/);
});

test("two things clicked while the words come are each told with their words, and one clicked just after them counts", async () => {
  let selected: string | undefined;
  const { transcript, requests, settle } = setup([[], []], () => selected);
  const now = (): number => performance.now();
  transcript.add("person", "make this", now());
  selected = "/plan:House/room:Living/window (the window)";
  transcript.add("person", " wider", now());
  selected = "/plan:House/room:Living/sofa (the sofa)";
  transcript.add("person", " and remove this", now());
  await settle();
  const asked = (): string => requests.at(-1)!.messages.at(-1)!.content!;
  assert.match(asked(), /^SELECTED while they said "wider": .*\(the window\)\nSELECTED while they said "and remove this": .*\(the sofa\)$/m);
  selected = undefined;
  transcript.add("person", " now remove this", now());
  selected = "/plan:House/room:Living/tv_stand (the TV stand)";
  await settle();
  assert.match(asked(), /^SELECTED: .*\(the TV stand\)$/m);
});

test("a home that is half described is not said to lack a bathroom or a place to eat, whichever room the open kitchen is written in", async () => {
  const bedroom = (x: number): Json => ({ type: "bedroom", x: [x, x + 1], y: [2, 3], window: { wall: "top", offset: 1200, width: 1400 } });
  for (const merged of ["Living", "Kitchen"]) {
    const joins = (name: string): Json => (name === merged ? { merge: [name === "Living" ? "Kitchen" : "Living"] } : {});
    const home: Json = {
      "plan:House": {
        grid: { lines_x: [5000, 8500, 12000], lines_y: [4500, 6000, 10000] },
        "room:Living": { type: "living", x: [0, 1], y: [0, 1], ...joins("Living"), sofa: { wall: "left", offset: 1000, width: 2000 } },
        "room:Kitchen": { type: "kitchen", x: [1, 2], y: [0, 1], ...joins("Kitchen"), sink: { wall: "right", offset: 600, width: 800 } },
        "room:Hall": { type: "circulation", x: [0, 3], y: [1, 2] },
        "room:Bed1": bedroom(0),
        "room:Bed2": bedroom(1),
        "room:Bed3": bedroom(2)
      }
    };
    const { store, requests, settle, say } = setup([[["change_plan", { patch: home }]]]);
    say("three bedrooms");
    await settle();
    const codes = store.plan!.diagnostics.map(({ code }) => code);
    assert.ok(codes.includes("FEW_BATHROOMS") && codes.includes("NO_DINING_PLACE"), `the checker says so: ${codes.join(" ")}`);
    say("and");
    await settle();
    const told = requests.at(-1)!.messages.at(-1)!.content!;
    assert.match(told, /CHECKER'S WARNINGS[\s\S]*Bed1 has no bed/, "what a room lacks is told");
    assert.doesNotMatch(told, /no bathroom|nowhere indoors to eat/);
  }
});
