import assert from "node:assert/strict";
import { test } from "node:test";
import { SYSTEM_PROMPT } from "../src/engine/prompt.ts";
import { PlanStore } from "../src/engine/plan.ts";

test("what the builder is told can lie past a fence is what the language has", () => {
  const [, list] = /what lies past it: ([a-z,\s]+)\./.exec(SYSTEM_PROMPT)!;
  const words = list!.split(/,\s*|\s+or\s+/).map((word) => word.trim());
  assert.ok(words.includes("road") && words.includes("beach"), words.join(" "));
  for (const beyond of words) {
    const store = new PlanStore();
    store.begin();
    assert.deepEqual(store.apply({ "plot:Plot": { "fence:1": { edge: 1, type: "open", beyond } } }).errors, [], beyond);
  }
});
