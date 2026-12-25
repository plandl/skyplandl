// Seasons and hours in the app's window, with a stand-in for OpenRouter on this computer: no key, no cost. From the plan
// the view goes outside, on a walk it stays; the Sun panel shows the day that was asked for and keeps the person's place
// and north; "back to normal" is the view there was; and the plan and what can be undone stay as they are.
//   npm run build:drive && npm run check:seasons

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, sleep } from "./drive.mjs";
import { standIn } from "./stand-in.mjs";

const pictures = process.argv.find((argument) => argument.startsWith("--pictures="))?.split("=")[1];
if (pictures) mkdirSync(pictures, { recursive: true });
const server = await standIn([]);
process.env.SKYPLANDL_STAND_IN = server.url;
const app = await launch();
const run = (code) => app.evaluate(`((() => { ${code} })(), true)`);
const picture = async (name) => { if (pictures) { await sleep(600); writeFileSync(`${pictures}/${name}.png`, await app.picture()); } };
const HOUSE = {
  "plan:House": {
    grid: { lines_x: [5000, 9000], lines_y: [4500] },
    "room:Living": { type: "living", x: [0, 1], y: [0, 1], window: { wall: "bottom", offset: 1200, width: 2600, tall: true }, "window:2": { wall: "left", offset: 1500, width: 1600 }, sofa: { wall: "right", offset: 300, width: 2200 }, tv_stand: { wall: "left", offset: 200, width: 1200 } },
    "room:Kitchen": { type: "kitchen", x: [1, 2], y: [0, 1], window: { wall: "bottom", offset: 1000, width: 1600 }, cabinet: { wall: "top", offset: 0, width: 1800 }, sink: { wall: "top", offset: 600, width: 800 }, fridge: { wall: "top", offset: 3300, width: 600 } },
    "door:Living-Kitchen": { between: ["Living", "Kitchen"], width: 900 },
    "door:outside-Kitchen": { between: ["outside", "Kitchen"], side: "right", width: 1000 }
  }
};
const GARDEN = {
  "plot:Plot": {
    "tree:1": { at: [3500, 19000], width: 5000 }, "tree:2": { at: [10500, 20500], width: 4000, type: "birch" }, "tree:3": { at: [17000, 18000], width: 3500, type: "fruit" }, "tree:4": { at: [17500, 3500], width: 4000 }, "tree:5": { at: [2500, 3000], width: 3000, type: "conifer" },
    "bush:1": { at: [6500, 5300], width: 1200 }, "bush:2": { at: [8500, 5300], width: 1200, type: "flowering" }
  }
};
const change = (patch, words) => run(`const { store } = skyplandl; store.beginStep(${JSON.stringify(words)}); store.seen(); const { errors } = store.apply(${JSON.stringify(patch)}); store.endStep(); if (errors.length) throw new Error(errors[0]);`);
const hear = async (words) => { await run(`skyplandl.hear(${JSON.stringify(words)});`); await app.until("skyplandl.builder.settled", 10_000); await app.until("document.querySelector('.plandl-3d-status')?.textContent !== 'Loading the 3D view…'", 20_000); };
/** Said, with the model's answer to it. */
const answered = async (words, args) => { server.expect({ says: "", answers: [{ heard: /./, calls: [["show_when", args]] }] }); await hear(words); };
const view = () => app.evaluate("(({ mode, look, sun, walk }) => ({ mode, look, sun, walk: walk && [Math.round(walk.x), Math.round(walk.y)].join(' ') }))(skyplandl.viewer.state())");
const strip = "[...document.querySelectorAll('.plandl-sun-chip, .plandl-sun-picks button')].map((one) => one.textContent).join(' | ')";
const plan = "JSON.stringify([skyplandl.store.text, skyplandl.store.canUndo, skyplandl.store.canRedo, skyplandl.store.unsaved])";

try {
  await change(HOUSE, "a house");
  // Without a tree there is little to see of it, and that is said.
  await hear("Show me how it looks in autumn.");
  assert.deepEqual([(await view()).mode, (await view()).look], ["3d", "outside"]);
  await app.until("/There are no trees yet to turn/.test(document.getElementById('told').textContent)", 3000);
  await sleep(1500);
  await picture("autumn-no-trees");
  await hear("Back to normal");
  assert.deepEqual([(await view()).mode, (await view()).sun ?? null], ["2d", null]);
  await change(GARDEN, "a garden");
  const text = await app.evaluate(plan);

  // The place and north are the person's.
  await run("document.querySelector('.plandl-sun-toggle').click();");
  await run("const city = document.querySelector('.plandl-sun-place select'); city.value = 'Berlin'; city.dispatchEvent(new Event('change', { bubbles: true })); const north = document.querySelector('.plandl-sun-degrees'); north.value = '200'; north.dispatchEvent(new Event('input', { bubbles: true }));");
  const own = (await view()).sun;
  assert.deepEqual([own.latitude, own.north], [52.52, 200]);
  await picture("plan-with-the-sun");
  await run("document.querySelector('.plandl-sun-toggle').click();");
  assert.equal((await view()).sun ?? null, null);
  await picture("plan");

  // Word by word, as speech comes, and without the model.
  await run("'Show me how it looks in autumn'.split(' ').forEach((word, index) => setTimeout(() => skyplandl.transcript.add('person', ` ${word}`, performance.now()), index * 340));");
  await app.until("skyplandl.director.lit && skyplandl.builder.settled", 10_000);
  await app.until("document.querySelector('.plandl-3d canvas')", 20_000);
  assert.equal(server.seen.requests, 0);
  const autumn = await view();
  assert.deepEqual([autumn.mode, autumn.look, autumn.sun.latitude, autumn.sun.north], ["3d", "outside", 52.52, 200]);
  assert.match(await app.evaluate(strip), /(Oct|Nov).*Autumn.*14:00.*Berlin/, "the panel shows it");
  await sleep(1500);
  await picture("outside-autumn");
  for (const [name, words, args, shows] of [
    ["outside-winter", "а зимой", { season: "winter" }, /Jan|Feb.*Winter/],
    ["outside-spring", "und im Frühling", { season: "spring" }, /(Apr|May).*Spring/],
    ["outside-summer", "in summer then", { season: "summer" }, /Jul.*Summer/],
    ["outside-sunset", "at sunset in autumn", { season: "autumn", time: "sunset" }, /Autumn/],
    ["outside-evening", "how about the evening light", { time: "evening" }, /Autumn.*night/],
    ["outside-night", "und nachts", { time: "night" }, /Autumn.*night/],
    ["outside-sunrise", "what about at sunrise", undefined, /Autumn/],
    ["outside-christmas", "on christmas evening", { date: "12-25", time: "evening" }, /25 Dec/]
  ]) {
    await (args ? answered(words, args) : hear(words));
    assert.match(await app.evaluate(strip), shows, name);
    const now = await view();
    assert.deepEqual([now.mode, now.look, now.sun.latitude, now.sun.north], ["3d", "outside", 52.52, 200], name);
    await picture(name);
  }
  assert.match(server.seen.asked.at(-1).last, /ON SCREEN: the 3D model from outside; the sun and the season of \d+ (October|November), \d+:\d\d, autumn/);
  await answered("as it was before", { season: "normal" });
  assert.deepEqual([(await view()).mode, (await view()).sun ?? null], ["2d", null], "the plan as it was");
  await picture("plan-back");
  // Opened again, the panel has what the person left in it.
  await run("document.querySelector('.plandl-sun-toggle').click();");
  assert.deepEqual((await view()).sun, own);
  await run("document.querySelector('.plandl-sun-toggle').click();");

  // On a walk.
  await run("skyplandl.director.show({ view: 'walk', room: 'living' });");
  await app.until("skyplandl.director.walking", 20_000);
  await sleep(2600);
  const { walk } = await view();
  await picture("walk");
  for (const [name, words] of [["walk-autumn", "Show me how it looks in autumn"], ["walk-sunset", "Show me at sunset"], ["walk-night", "Show it in winter at night"]]) {
    await hear(words);
    assert.equal((await view()).walk, walk, `${name}: one stands where one stood`);
    await picture(name);
  }
  await hear("Back to normal");
  assert.equal((await view()).walk, walk);
  assert.equal((await view()).sun ?? null, null);
  await picture("walk-back");
  // A tour that is just setting off goes on.
  await run("skyplandl.director.show({ view: 'plan' });");
  await sleep(300);
  await run("skyplandl.director.show({ view: 'tour' }); skyplandl.hear('Show me in winter');");
  await app.until("skyplandl.builder.settled && skyplandl.director.walking", 10_000);
  assert.equal(await app.evaluate("skyplandl.director.touring"), true);
  await sleep(1500);
  assert.equal(await app.evaluate("skyplandl.director.walking"), true);
  await run("skyplandl.director.stop();");

  // The slider is still the person's, and what follows goes on from it.
  await run("const time = document.querySelector('.plandl-sun-time'); time.value = '600'; time.dispatchEvent(new Event('input', { bubbles: true }));");
  await hear("Show me in spring");
  assert.equal((await view()).sun.minutes, 600);
  assert.equal(await app.evaluate(plan), text, "the plan and its history are as they were");
  // How long the window stands still for it.
  const took = await app.evaluate("(() => { const at = performance.now(); skyplandl.director.light({ season: 'autumn' }); return Math.round(performance.now() - at); })()");
  // An empty plan begins without it, and without the last one's north.
  await run("skyplandl.store.saved(); document.getElementById('new').click();");
  await app.until("skyplandl.rooms().length === 0", 5000);
  assert.deepEqual([(await view()).mode, (await view()).sun ?? null], ["2d", null]);
  await run("document.querySelector('.plandl-sun-toggle').click();");
  assert.deepEqual([(await view()).sun.latitude, (await view()).sun.north], [52.52, 0]);
  assert.deepEqual(await app.problems(), []);
  assert.deepEqual(server.seen.problems, []);
  console.log(`Seasons and hours are shown outside and on a walk, with the person's place and north, and go back to what there was; the plan is untouched. One takes ${took} ms.`);
} catch (error) {
  await picture("failed").catch(() => {});
  console.error(await app.evaluate(`JSON.stringify({ strip: ${strip}, view: skyplandl.director.describe(), told: document.getElementById('told').textContent, calls: skyplandl.calls.slice(-3), problems: window.problems })`).catch(String));
  throw error;
} finally {
  await app.close();
  server.close();
}
