import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModelEvent } from "../src/shared/model.ts";
import { RemoteModel } from "../src/window/model.ts";

test("the last events of an answer count, though they come after its end was told", async () => {
  let tell = (_id: number, _event: ModelEvent): void => {};
  const model = new RemoteModel({
    ask: async (id) => {
      setTimeout(() => {
        tell(id, { type: "call", call: { id: "a", name: "change_plan", args: "{}" } });
        tell(id, { type: "usage", cost: 0.01, input: 1, cached: 0, output: 1 });
        tell(id, { type: "end" });
      }, 10);
    },
    stop: () => {},
    onEvent: (listener) => { tell = listener; }
  });
  const events: string[] = [];
  await model.ask({ messages: [], tools: [] }, ({ type }) => events.push(type), new AbortController().signal);
  assert.deepEqual(events, ["call", "usage"]);
});
