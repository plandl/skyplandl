// A tour of every one of the hundred houses, without a window: each room is come to on foot, out of doors only where
// there is no way indoors, and one storey after another. Prints what is not so, and how long the looking took.
//   npm run check:tours

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { formatPlan, resolveSource } from "@plandl/core";
import { Places } from "../src/engine/places.ts";

const { plans } = JSON.parse(readFileSync(new URL("../src-tauri/houses.json", import.meta.url), "utf8"));

function tour({ id, plandl }) {
  const places = new Places(resolveSource(formatPlan(plandl)).plan);
  const found = { ways: 0, told: [], took: [] };
  const seen = new Set();
  let at = places.outside() ?? places.viewOf(places.stops()[0]);
  for (;;) {
    const began = performance.now();
    const room = places.next(at, seen);
    if (!room) return found;
    const first = seen.size === 0;
    seen.add(places.keyOf(room));
    const { path, straight } = places.arrive(at, room);
    found.took.push(performance.now() - began);
    found.ways += 1;
    if (straight) found.told.push(`${id}: no way on foot to ${room.name}`);
    const out = path.filter(({ x, y }) => !places.indoors(x, y)).length;
    if (out > 5 && !first) found.told.push(`${id}: ${out / 10} m out of doors to ${room.name}`);
    for (const one of places.along(path)) if (one.roomType === "CIRCULATION") seen.add(places.keyOf(one));
    at = { ...path.at(-1), storey: places.storeyOf(room), heading: 0 };
  }
}

if (isMainThread) {
  const of = Math.min(4, availableParallelism());
  const all = (await Promise.all(Array.from({ length: of }, (_, part) => new Promise((done, fail) => new Worker(new URL(import.meta.url), { workerData: { part, of } }).once("message", done).once("error", fail))))).flat();
  const took = all.flatMap((one) => one.took).sort((a, b) => a - b);
  const told = all.flatMap((one) => one.told);
  const ways = all.reduce((sum, one) => sum + one.ways, 0);
  console.log(told.join("\n"));
  console.log(`${plans.length} houses, ${ways} ways; found in ${Math.round(took[took.length >> 1])} ms, at most ${Math.round(took.at(-1))} ms`);
  assert.ok(told.filter((one) => /no way/.test(one)).length <= ways / 200, "too many rooms that cannot be walked to");
} else {
  parentPort.postMessage(plans.filter((_, index) => index % workerData.of === workerData.part).map(tour));
}
