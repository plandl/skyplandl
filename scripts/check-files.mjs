// Opens a plan saved before PlanDL 0.15 in the app itself, from its first screen: it is drawn there and opens, the app
// says that it is an older one, its file stays as it was, and saving asks for a new one. The dialog that asks is the
// system's and is not opened here.
//   npm run build:drive && npm run check:files

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatPlan } from "@plandl/core";
import { OLD } from "../test/old.ts";
import { launch, sleep } from "./drive.mjs";
import { standIn } from "./stand-in.mjs";

const pictures = process.argv.find((argument) => argument.startsWith("--pictures="))?.split("=")[1];
if (pictures) mkdirSync(pictures, { recursive: true });
const data = mkdtempSync(join(tmpdir(), "skyplandl-"));
const [file, damaged] = [join(data, "Summer house.plandl.json"), join(data, "Damaged.plandl.json")];
const text = formatPlan(OLD);
writeFileSync(file, text);
writeFileSync(damaged, "{");
writeFileSync(join(data, "recent.json"), JSON.stringify([damaged, file]));
// Nothing is asked of it.
const server = await standIn([]);
process.env.SKYPLANDL_STAND_IN = server.url;
const app = await launch([], { data });
const picture = async (name) => { if (pictures) { await sleep(500); writeFileSync(join(pictures, `${name}.png`), await app.picture()); } };
const told = "document.querySelector('#told[data-on]')?.textContent.trim() ?? ''";
try {
  await app.until("document.querySelectorAll('#plans button img').length === 1 && document.querySelector('#plans img').naturalWidth > 0");
  assert.match(await app.evaluate("document.getElementById('plans').textContent"), /Summer house/);
  await picture("recent");
  await app.evaluate("(document.querySelector('#plans button').click(), true)");
  await app.until("skyplandl.rooms().length === 3");
  assert.match(await app.until(told), /older PlanDL: the file stays as it is/);
  assert.equal(await app.evaluate("document.getElementById('name').textContent"), "Summer house");
  assert.equal(await app.evaluate("skyplandl.store.unsaved"), false);
  await picture("opened");
  // Changed and saved, it goes to a file of its own.
  await app.evaluate("(window.saves = [], skyplandl.sky.files.save = (text, path, name) => { saves.push({ text, path: path ?? null, name }); return Promise.resolve({ path: '/new/Summer house.plandl.json' }); }, true)");
  await app.evaluate("(skyplandl.store.beginStep('a sofa'), skyplandl.store.apply({ 'plan:House': { 'storey:Ground': { 'room:Main': { sofa: { wall: 'top', offset: 500, width: 2000 } } } } }), skyplandl.store.endStep(), true)");
  await app.until("!document.getElementById('save').disabled");
  await app.evaluate("(document.getElementById('save').click(), true)");
  const [first] = await app.until("saves.length === 1 && saves");
  assert.deepEqual([first.path, first.name], [null, "Summer house (updated)"], "the old file is not written over");
  assert.match(first.text, /"level": ?0/);
  await app.until("!skyplandl.store.unsaved");
  await app.evaluate("(skyplandl.store.undo(), true)");
  await app.until("!document.getElementById('save').disabled");
  await app.evaluate("(document.getElementById('save').click(), true)");
  assert.equal((await app.until("saves.length === 2 && saves"))[1].path, "/new/Summer house.plandl.json", "the new one is");
  assert.equal(readFileSync(file, "utf8"), text);
  assert.deepEqual(await app.problems(), []);
  console.log("A plan of the older form opens in the app: its file stays as it was, and it is saved as a new one.");
} finally {
  await app.close();
  server.close();
  rmSync(data, { recursive: true, force: true });
}
