// Chooses the model that draws in the app's settings, and looks at what a stand-in for OpenRouter on this computer is
// asked: no key, no cost. The choice holds from the next request, over a restart, and only for models that are offered.
//   npm run build:drive && npm run check:models

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEMO } from "../src/demo/script.ts";
import { launch, sleep } from "./drive.mjs";
import { standIn } from "./stand-in.mjs";

const pictures = process.argv.find((argument) => argument.startsWith("--pictures="))?.split("=")[1];
if (pictures) mkdirSync(pictures, { recursive: true });
const data = mkdtempSync(join(tmpdir(), "skyplandl-"));
const settings = join(data, "settings.json");
const server = await standIn(DEMO);
process.env.SKYPLANDL_STAND_IN = server.url;
let app;
/** The default. */
const terra = ({ model, service_tier: tier, reasoning }) => model === "openai/gpt-6.1-terra" && tier === "fast" && reasoning.effort === "none";

const chosen = async () => {
  await app.evaluate("(window.skyChoices = undefined, window.__TAURI_INTERNALS__.invoke('models_state').then((one) => { window.skyChoices = one; }), true)");
  return app.until("window.skyChoices");
};
const say = async (words) => {
  const before = server.seen.requests;
  await app.evaluate(`(document.getElementById('text').value = ${JSON.stringify(words)}, document.getElementById('send').click(), true)`);
  for (let waited = 0; server.seen.requests === before && waited < 8000; waited += 50) await sleep(50);
  await app.until("skyplandl.transcript.pending.words === 0 && skyplandl.builder.settled", 15_000);
  const asked = server.seen.asked.slice(before);
  assert.ok(asked.length > 0, "the model was asked");
  return asked;
};
const openSettings = async () => {
  // As the menu does it.
  await app.evaluate("(skyplandl.settings(), true)");
  await app.until("document.getElementById('key').open");
  // Until it has come in, for the pictures.
  if (pictures) await sleep(400);
};

try {
  app = await launch([], { data });
  const { models, chosen: standard } = await chosen();
  assert.equal(standard, models[0].key);
  assert.ok((await say("a hall")).every(terra));

  await openSettings();
  assert.deepEqual(await app.evaluate("[...document.querySelectorAll('#models b')].map(({ textContent }) => textContent)"), models.map(({ name }) => name));
  assert.equal(await app.evaluate("document.querySelector('#models input:checked').value"), standard);
  if (pictures) writeFileSync(join(pictures, "settings.png"), await app.picture());

  // Each in turn, from the next request on and without a restart.
  const ways = new Set();
  for (const { key, maker } of [...models.slice(1), models[0], models.at(-1)]) {
    if (!(await app.evaluate("document.getElementById('key').open"))) await openSettings();
    await app.evaluate(`(document.querySelector('#models input[value="${key}"]').click(), true)`);
    await app.until(`document.querySelector('#models input:checked').value === ${JSON.stringify(key)} && document.getElementById('maker').textContent === ${JSON.stringify(maker)}`);
    assert.equal((await chosen()).chosen, key);
    assert.equal(await app.evaluate("document.getElementById('key-save').textContent"), "Done");
    if (pictures) writeFileSync(join(pictures, `settings-${key}.png`), await app.picture());
    await app.evaluate("(document.getElementById('key-save').click(), true)");
    const asked = await say("a hall");
    assert.ok(asked.every(({ model }) => model.startsWith(`${maker.toLowerCase()}/`)), `${key}: ${JSON.stringify(asked)}`);
    ways.add(`${asked[0].model} ${asked[0].service_tier}`);
    assert.equal(asked[0].marked, maker === "Anthropic", "Anthropic's cache has to be asked for");
    assert.ok(asked[0].reasoning.effort && asked[0].service_tier && asked[0].max_tokens > 0);
  }

  assert.equal(ways.size, models.length, "each is asked in a way of its own");

  // The window cannot bring a model of its own.
  await app.evaluate("(window.refused = undefined, window.__TAURI_INTERNALS__.invoke('models_choose', { key: 'openai/gpt-6.3-astra-pro' }).then(() => { window.refused = 'taken'; }, (error) => { window.refused = String(error); }), true)");
  assert.match(await app.until("window.refused"), /not one of the choices/);
  assert.equal((await chosen()).chosen, models.at(-1).key);
  assert.deepEqual(JSON.parse(readFileSync(settings, "utf8")), { builder: models.at(-1).key });
  assert.deepEqual(await app.problems(), []);
  await app.close();

  app = await launch([], { data });
  assert.equal((await chosen()).chosen, models.at(-1).key, "remembered");
  await app.close();

  writeFileSync(settings, JSON.stringify({ builder: "gone" }));
  app = await launch([], { data });
  assert.equal((await chosen()).chosen, standard, "one that is gone gives way to the default");
  assert.ok((await say("a hall")).every(terra));
  assert.deepEqual(server.seen.problems, []);
  console.log(`The model that draws is chosen in the settings, holds at once and is remembered: ${models.map(({ name }) => name).join("; ")}.`);
} finally {
  await app?.close();
  server.close();
  rmSync(data, { recursive: true, force: true });
}
