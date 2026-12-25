import assert from "node:assert/strict";
import { availableParallelism } from "node:os";
import { test } from "node:test";
import { Worker } from "node:worker_threads";

test("each of the hundred houses is right as it comes, turned, and with an option switched", async () => {
  const of = Math.max(1, Math.min(8, availableParallelism() - 1));
  const parts = await Promise.all(Array.from({ length: of }, (_, part) => new Promise<{ checked: number; problems: string[] }>((done, fail) => {
    new Worker(new URL("./ready.ts", import.meta.url), { workerData: { part, of } }).once("message", done).once("error", fail);
  })));
  assert.deepEqual(parts.flatMap(({ problems }) => problems), []);
  assert.equal(parts.reduce((sum, { checked }) => sum + checked, 0), 100);
});
