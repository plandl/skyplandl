// Runs the app's demo in its window, from the first room to the last undo, and checks what it shows: the plan
// growing, 3D, a walk that goes on while the plan changes, and that nothing went wrong on the way.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, sleep } from "./drive.mjs";

const folder = process.argv.find((argument) => argument.startsWith("--pictures="))?.split("=")[1];
if (folder) mkdirSync(folder, { recursive: true });
const app = await launch(["--demo=1.6"]);
const picture = async (name) => { if (folder) writeFileSync(`${folder}/${name}.png`, await app.picture()); };
const rooms = "skyplandl.rooms().length";
try {
  await app.until(`${rooms} === 1`);
  assert.equal(await app.evaluate("document.documentElement.dataset.stage"), 'plan');
  await app.until(`${rooms} === 3`);
  await picture("growing");
  await app.until(`${rooms} === 5 && skyplandl.store.text.includes('chairs')`);
  await app.until("skyplandl.director.describe().startsWith('the 3D model')", 40_000);
  await sleep(1300);
  await picture("model");
  await app.until("skyplandl.director.describe() === 'walking in Living'");
  await app.until("skyplandl.store.text.includes('armchair')");
  assert.equal(await app.evaluate("skyplandl.director.describe()"), "walking in Living", "the walk goes on");
  await sleep(500);
  await picture("walk");
  await app.until("skyplandl.director.describe() === 'walking in Kitchen'");
  await app.until("document.documentElement.dataset.demo === 'ended'");
  const end = await app.evaluate("({ mode: skyplandl.viewer.state().mode, armchair: skyplandl.store.text.includes('armchair'), failed: skyplandl.deeds.filter(({ failed }) => failed), error: document.querySelector('.plandl-view-error')?.textContent })");
  await picture("plan");
  assert.deepEqual(end, { mode: "2d", armchair: false, failed: [] });
  assert.deepEqual(await app.problems(), []);
  console.log("The demo runs in the app: a house built in steps, 3D, a walk with a change during it, and an undo.");
  console.log(`The window ${await app.evaluate("Boolean(navigator.mediaDevices?.getUserMedia)") ? "can" : "cannot"} ask for a microphone, and ${await app.evaluate("Boolean(document.createElement('canvas').getContext('webgl2'))") ? "has" : "has no"} WebGL.`);
} catch (error) {
  console.error(await app.evaluate("JSON.stringify({ view: skyplandl.director.describe(), state: skyplandl.viewer.state(), lines: skyplandl.transcript.lines.slice(-6), deeds: skyplandl.deeds.slice(-6), problems: window.problems }, null, 1)").catch(String));
  throw error;
} finally {
  await app.close();
}
