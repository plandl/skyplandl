import assert from "node:assert/strict";
import { test } from "node:test";
import { PACE, waitFor } from "../src/engine/pace.ts";
import { interrupts, quickOrder } from "../src/engine/quick.ts";
import { Transcript } from "../src/engine/transcript.ts";
import { VoiceLink } from "../src/engine/voice-link.ts";

const pending = (text: string, since: number, at: number) => ({ text, words: text.split(" ").length, since, at, typed: false });

test("a clause is acted on soon, words that go on later, and long speech without waiting for quiet", () => {
  assert.equal(waitFor(pending("a kitchen on the right,", 0, 1000), 1000), PACE.afterClause);
  assert.equal(waitFor(pending("a kitchen on the right", 900, 1000), 1000), PACE.afterWords);
  assert.equal(waitFor(pending("a kitchen on the", 900, 1000), 1000), PACE.afterUnfinished);
  assert.equal(waitFor(pending("a kitchen on the right three metres wide", 0, 1550), 1550), PACE.longest - 1550);
  assert.equal(waitFor(pending("a kitchen on the", 900, 1000), 1000, true), 0);
  assert.equal(waitFor({ ...pending("", 0, 0), words: 0 }, 1000), undefined);
});

test("short orders are carried out without the model, and nothing else is taken for one", () => {
  const isRoom = (words: string): boolean => words === "kitchen";
  assert.deepEqual(quickOrder("Okay, show me in 3D.", isRoom), { do: "show", command: { view: "3d" } });
  assert.deepEqual(quickOrder("Back to the plan", isRoom), { do: "show", command: { view: "plan" } });
  assert.deepEqual(quickOrder("Walk me through the house, please.", isRoom), { do: "show", command: { view: "tour" } });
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

test("the voice is told aloud when it waits for an answer, and silently when it does not", () => {
  const said: string[] = [];
  let settled = true;
  const link = new VoiceLink({ aloud: (text, id) => said.push(`aloud ${id}: ${text}`), silent: (text, id) => said.push(`silent ${id}: ${text}`) }, () => settled);
  const step = { heard: "", done: ["added kitchen"], failed: [], say: [], quick: false };
  link.report(step);
  assert.match(said[0]!, /^silent null: Done: added kitchen\./);
  settled = false;
  link.delegated("d1");
  link.report({ ...step, done: ["added hall"] });
  assert.deepEqual(said.slice(1), ["silent d1: "]);
  settled = true;
  link.flush();
  assert.equal(said.at(-1), "aloud d1: Done: added kitchen. Done: added hall.");
  link.report({ ...step, done: [], failed: ["the sofa does not fit"] });
  assert.equal(said.at(-1), "aloud null: Could not do it: the sofa does not fit.");
});
