// A file of house plans in the app itself, with a stand-in for OpenRouter on this computer: no key, no cost. Without a
// file the app has its own houses; a damaged one is told of, and the app goes on without; with one, a house is searched,
// placed, turned, mirrored, and has an option switched, each one step to undo.
//   npm run build:drive && npm run check:houses
// Another file, and pictures of what it gives: --plans=<file> --ids=<id>,<id> --pictures=<folder>

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FILE } from "../test/houses.ts";
import { launch, sleep } from "./drive.mjs";
import { standIn } from "./stand-in.mjs";

const option = (name) => process.argv.find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
const pictures = option("pictures");
if (pictures) mkdirSync(pictures, { recursive: true });
const text = option("plans") ? readFileSync(option("plans"), "utf8") : JSON.stringify(FILE);
const { plans } = JSON.parse(text);
const OWN = JSON.parse(readFileSync("src-tauri/houses.json", "utf8")).plans;
const ids = option("ids")?.split(",") ?? [plans[0].id];
const server = await standIn([]);
process.env.SKYPLANDL_STAND_IN = server.url;
delete process.env.SKYPLANDL_PLANS;
const data = mkdtempSync(join(tmpdir(), "skyplandl-"));
let app;

/** Types words the stand-in answers with these calls, and after a search with those. Gives what was done and how long it took. */
const say = async (words, calls, then) => {
  server.expect({ says: words, answers: [{ heard: /./, calls, ...(then ? { repair: then } : {}) }] });
  const before = await app.evaluate("(window.told = skyplandl.deeds.length, skyplandl.calls.length)");
  const asked = server.seen.requests;
  await app.evaluate(`(document.getElementById('text').value = ${JSON.stringify(words)}, document.getElementById('send').click(), true)`);
  for (let waited = 0; server.seen.requests === asked && waited < 8000; waited += 50) await sleep(50);
  await app.until("skyplandl.transcript.pending.words === 0 && skyplandl.builder.settled", 30_000);
  const told = await app.evaluate("skyplandl.deeds.slice(window.told).map(({ text, failed }) => (failed ? 'FAILED ' : '') + text)");
  return { told, results: await app.evaluate(`skyplandl.calls.slice(${before}).map(({ result }) => result)`) };
};
const shown = () => app.evaluate("({ text: skyplandl.store.text, rooms: skyplandl.rooms(), wrong: skyplandl.store.plan.diagnostics.filter(({ severity }) => severity === 'error').length })");
const picture = async (name) => {
  if (!pictures) return;
  await sleep(500);
  writeFileSync(join(pictures, `${name}.png`), await app.picture());
};
const start = async (file) => {
  if (file !== undefined) writeFileSync(join(data, "plans.json"), file);
  app = await launch([], { data });
  return Number(await app.until("document.documentElement.dataset.houses", 10_000));
};

try {
  assert.equal(await start(), OWN.length, "the houses that come with the app");
  await app.evaluate("(skyplandl.store.begin(), true)");
  const own = await say("a house of yours", [["find_houses", {}]], [["place_house", { id: OWN[0].id }]]);
  assert.match(own.results[0], new RegExp(`^${OWN.length} of ${OWN.length} houses match`));
  assert.match(own.told[0], /^(placed|replaced)/);
  assert.equal((await shown()).wrong, 0);
  await app.close();

  assert.equal(await start("{"), 0);
  assert.match(await app.evaluate("document.querySelector('#status.problem').textContent"), /damaged/);
  await say("a hall", [["change_plan", { patch: { grid: { lines_x: [4000], lines_y: [3000] }, "room:Hall": { type: "circulation", x: [0, 1], y: [0, 1] } } }]]);
  assert.deepEqual((await shown()).rooms, ["Hall"], "the app goes on without it");
  await app.close();

  // A file that is named goes before the one in the app's folder, which is still the damaged one.
  process.env.SKYPLANDL_PLANS = join(data, "named.json");
  assert.equal(await start(), 0);
  assert.match(await app.evaluate("document.querySelector('#status.problem').textContent"), /cannot be read/);
  await app.close();
  writeFileSync(process.env.SKYPLANDL_PLANS, text);
  assert.equal(await start(), plans.length);
  for (const id of ids) {
    await app.evaluate("(skyplandl.store.begin(), true)");
    const { told, results } = await say("a whole house please", [["find_houses", {}]], [["place_house", { id }]]);
    assert.match(results[0], new RegExp(`^${plans.length} of ${plans.length} houses match`));
    assert.match(told[0], /^(placed|replaced)/);
    assert.ok(server.seen.asked.at(-1).tools.includes("place_house"));
    const states = [await shown()];
    assert.ok(states[0].rooms.length > 0 && states[0].wrong === 0);
    await picture(`${id}-1-placed`);
    const [first] = await app.evaluate("skyplandl.store.plan.plans[0].plan.options?.picked ?? []");
    const steps = [["turned", { turn: 90 }], ["mirrored", { mirror: true }], ...(first ? [["option", { options: { [first]: false } }]] : [])];
    for (const [index, [name, args]] of steps.entries()) {
      const done = await say(`change it ${name}`, [["place_house", args]]);
      assert.ok(done.told.length > 0 && !done.told.some((one) => one.startsWith("FAILED")), `${name}: ${done.told}`);
      told.push(...done.told);
      states.push(await shown());
      assert.equal(states.at(-1).wrong, 0);
      assert.notEqual(states.at(-1).text, states.at(-2).text, name);
      await picture(`${id}-${index + 2}-${name}`);
    }
    if (pictures) {
      await app.evaluate("(skyplandl.director.show({ view: '3d' }), true)");
      await sleep(2500);
      await picture(`${id}-9-3d`);
      await app.evaluate("(skyplandl.director.show({ view: 'plan' }), true)");
    }
    for (const { text: was } of states.slice(0, -1).reverse()) {
      await app.evaluate("(document.getElementById('undo').click(), true)");
      assert.equal((await shown()).text, was, "one step to undo");
    }
    if (!option("plans")) console.log(told.map((one) => `  ${one}`).join("\n"));
  }
  assert.deepEqual(await app.problems(), []);
  assert.deepEqual(server.seen.problems, []);
  console.log("A file of house plans works in the app: searched, placed, turned, mirrored and an option switched, each undone in one step.");
} finally {
  await app?.close();
  server.close();
  rmSync(data, { recursive: true, force: true });
}
