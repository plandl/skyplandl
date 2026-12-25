import assert from "node:assert/strict";
import { test } from "node:test";
import { Captions, readable, SAID } from "../src/window/captions.ts";

test("the person's words stay while they are carried out, and a moment after the last of them", () => {
  const captions = new Captions();
  const line = {};
  captions.person(line, " a kitchen", 0);
  captions.person(line, " a kitchen, three metres wide", 1000);
  assert.equal(captions.now(1000 + SAID - 1, false).said, "a kitchen, three metres wide");
  assert.equal(captions.now(1000 + SAID, false).said, undefined);
  assert.equal(captions.now(20_000, true).said, "a kitchen, three metres wide");
});

test("what was done is told in short, and what failed goes before it", () => {
  const captions = new Captions();
  captions.report(["added kitchen", "added door", "moved sofa", "hall is larger"], [], 0);
  assert.deepEqual(captions.now(0, false).told, { kind: "done", text: "Added kitchen · Added door · and 2 more" });
  captions.report(["added sofa"], ["there is no room for the bath"], 100);
  assert.deepEqual(captions.now(100, false).told, { kind: "failed", text: "There is no room for the bath" });
  captions.report([], [], 200);
  assert.equal(captions.now(200, false).told?.kind, "failed", "nothing done tells nothing");
});

test("an answer goes once it could be read, or soon after the person says something new", () => {
  const captions = new Captions();
  const first = {};
  captions.person(first, "a kitchen", 0);
  const answer = "The kitchen is in.";
  captions.voice(answer, 1000);
  captions.person(first, "a kitchen please", 1100);
  assert.equal(captions.now(1000 + readable(answer) - 1, false).told?.text, answer, "more of the same line leaves it");
  assert.equal(captions.now(1000 + readable(answer), false).told, undefined);
  captions.voice(answer, 10_000);
  captions.person({}, "and", 10_100);
  assert.equal(captions.now(10_200, false).told?.text, answer);
  assert.equal(captions.now(10_700, false).told, undefined);
});

test("a question waits for the person", () => {
  const captions = new Captions();
  captions.voice("How wide should it be?", 0);
  assert.equal(captions.now(30_000, false).told?.kind, "voice");
  captions.person({}, "three metres", 30_000);
  assert.equal(captions.now(30_600, false).told, undefined);
});

test("a new plan begins with nothing over it", () => {
  const captions = new Captions();
  captions.person({}, "a hall", 0);
  captions.voice("Here it is.", 0);
  captions.clear();
  assert.deepEqual(captions.now(1, true), { said: undefined, told: undefined });
});

test("a hint stands while there is nothing else to tell", () => {
  const captions = new Captions();
  captions.hint = "Allow the microphone";
  captions.report(["added hall"], [], 0);
  assert.equal(captions.now(0, false).told?.text, "Added hall");
  assert.equal(captions.now(60_000, false).told?.text, "Allow the microphone");
  captions.hint = undefined;
  assert.equal(captions.now(60_000, false).told, undefined);
});
