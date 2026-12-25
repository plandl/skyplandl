// Checks some of the hundred houses, for ready.test.ts: every `of`-th, from the `part`-th on. Gives what is wrong.

import { readFileSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { formatPlan, resolveSource } from "@plandl/core";
import { optionsOf, pickedIn } from "../src/engine/options.ts";
import type { Json } from "../src/engine/plan.ts";
import { switchOption, turnPlan } from "../src/engine/turn.ts";

const { part, of } = workerData as { part: number; of: number };
const { plans } = JSON.parse(readFileSync(new URL("../src-tauri/houses.json", import.meta.url), "utf8")) as { plans: { id: string; plandl: Json }[] };
const problems: string[] = [];
let checked = 0;
const check = (json: Json, lost: string[], what: string): void => {
  const errors = resolveSource(formatPlan(json)).plan.diagnostics.filter(({ severity }) => severity === "error").map(({ message }) => message);
  problems.push(...[...errors, ...lost.map((one) => `lost ${one}`)].map((one) => `${what}: ${one}`));
};
plans.forEach(({ id, plandl }, index) => {
  if (index % of !== part) return;
  checked += 1;
  check(plandl, [], id);
  // The houses go round the seven ways to turn one: all of them for each take minutes.
  const turn = { quarters: ((index % 7) + 1) % 4, mirror: index % 7 > 2 };
  const how = `${id}, ${turn.quarters} quarters${turn.mirror ? ", mirrored" : ""}`;
  const turned = turnPlan(plandl, turn);
  if (!turned) return problems.push(`${how}: not turned`);
  check(turned.json, turned.lost, how);
  const setup = optionsOf(turned.json);
  const option = setup.options[index % Math.max(1, setup.options.length)];
  if (option === undefined) return;
  const other = switchOption(turned.json, option, !pickedIn(setup).includes(option));
  check(other.json, other.lost, `${how}, ${option} switched`);
});
parentPort!.postMessage({ checked, problems });
