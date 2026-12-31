import assert from "node:assert/strict";
import { test } from "node:test";
import { PACE, waitFor } from "../src/engine/pace.ts";
import { interrupts, quickOrder } from "../src/engine/quick.ts";
import { Transcript } from "../src/engine/transcript.ts";
import { VoiceLink } from "../src/engine/voice-link.ts";

const pending = (text: string, since: number, at: number) => ({ text, words: text.split(" ").length, since, at, whole: false });

test("a clause is acted on soon, words that go on later, and long speech without waiting for quiet", () => {
  assert.equal(waitFor(pending("a kitchen on the right,", 0, 1000), 1000), PACE.afterClause);
  assert.equal(waitFor(pending("a kitchen on the right", 900, 1000), 1000), PACE.afterWords);
  assert.equal(waitFor(pending("a kitchen on the", 900, 1000), 1000), PACE.afterUnfinished);
  assert.equal(waitFor(pending("a kitchen on the right three metres wide", 0, 1550), 1550), PACE.longest - 1550);
  assert.equal(waitFor({ ...pending("", 0, 0), words: 0 }, 1000), undefined);
});

test("short orders are carried out without the model, and nothing else is taken for one", () => {
  const isRoom = (words: string): boolean => words === "kitchen";
  assert.deepEqual(quickOrder("Okay, show me in 3D.", isRoom), { do: "show", command: { view: "3d" } });
  assert.deepEqual(quickOrder("Back to the plan", isRoom), { do: "show", command: { view: "plan" } });
  assert.deepEqual(quickOrder("Walk me through the house, please.", isRoom), { do: "show", command: { view: "tour" } });
  assert.deepEqual(quickOrder("Can you fly me through the house?", isRoom), { do: "show", command: { view: "tour" } });
  assert.deepEqual(quickOrder("Next room", isRoom, false, true), { do: "show", command: { view: "go_on" } });
  assert.equal(quickOrder("Continue", isRoom), undefined);
  assert.deepEqual(quickOrder("Go to the kitchen", isRoom), { do: "show", command: { view: "walk", room: "kitchen" } });
  assert.equal(quickOrder("Go to the cellar", isRoom), undefined);
  assert.deepEqual(quickOrder("Undo that.", isRoom), { do: "undo" });
  assert.equal(quickOrder("Undo that and make the kitchen bigger", isRoom), undefined);
  assert.equal(quickOrder("Show me the kitchen with an island", isRoom), undefined);
  assert.ok(interrupts("No, wait, the other side"));
  assert.ok(!interrupts("A bus stop outside"));
});

test("fragments of overlapping speech make lines, and the person's new words are taken once", () => {
  const transcript = new Transcript();
  transcript.add("person", "A kit", 0);
  transcript.add("voice", "Mm-hmm", 100);
  transcript.add("person", "chen, please.", 200);
  assert.deepEqual(transcript.lines.map(({ text }) => text), ["A kitchen, please.", "Mm-hmm"]);
  assert.equal(transcript.take(), "A kitchen, please.");
  assert.equal(transcript.take(), "");
  transcript.add("person", "Bigger", 5000);
  assert.equal(transcript.pending.text, "Bigger");
  assert.equal(transcript.lines.length, 3);
});

test("an order is known however long the page stood still between its words, or whatever space they came with", () => {
  const isRoom = (words: string): boolean => words === "living room";
  const walk = { do: "show", command: { view: "walk", room: "living room" } };
  const transcript = new Transcript();
  // The first picture in 3D holds the page after "Go": the other words come more than a line's silence later.
  transcript.add("person", " Go", 0);
  for (const [index, word] of ["to", "the", "living", "room."].entries()) transcript.add("person", ` ${word}`, 2000 + index * 200);
  const said = transcript.take();
  assert.equal(said, "Go to the living room.");
  assert.deepEqual(quickOrder(said, isRoom), walk);
  assert.deepEqual(quickOrder("Go  to the\nliving room.", isRoom), walk);
});

test("the voice is given what was done once all is, and never while someone speaks", () => {
  const said: string[] = [];
  let settled = false;
  const link = new VoiceLink((text) => said.push(text), () => settled);
  const step = { heard: "", done: ["added kitchen"], failed: [], say: [], quick: false };
  link.person(true);
  link.report(step);
  link.person(false);
  assert.deepEqual(said, [], "more is being done");
  settled = true;
  link.report({ ...step, done: ["moved sofa in living room", "added hall"] });
  assert.deepEqual(said.splice(0), ["TELL: added kitchen; added hall"]);
  link.voice(true);
  link.report({ ...step, done: [], failed: ["the sofa does not fit"], say: ["Where should the sofa go?"] });
  assert.deepEqual(said, [], "it is still speaking");
  link.voice(false);
  assert.deepEqual(said.splice(0), ["SAY: Where should the sofa go?"]);
  link.person(true);
  link.person(false);
  assert.deepEqual(said.splice(0), ["SAY: Where should the sofa go?"], "the person spoke first: asked again");
  link.voice(true);
  link.voice(false);
  link.report({ ...step, done: ["showing the model in 3D"], quick: true });
  assert.deepEqual(said, []);
});
