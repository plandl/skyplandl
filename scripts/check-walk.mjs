// Walks and a tour in the app's window, with a stand-in for OpenRouter on this computer: no key, no cost. The camera is
// followed all the way: it stays indoors and at a person's height, goes on from where it is, stops when told, lets the
// person take over, and finds another way when the plan changes on the way. Out of an apartment it goes onto the balcony
// or into the corridor.
//   npm run build:drive && npm run check:walk

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { launch, sleep } from "./drive.mjs";
import { standIn } from "./stand-in.mjs";

const pictures = process.argv.find((argument) => argument.startsWith("--pictures="))?.split("=")[1];
if (pictures) mkdirSync(pictures, { recursive: true });
const server = await standIn([]);
process.env.SKYPLANDL_STAND_IN = server.url;
// A house whose kitchen and bedroom both have a door to the garden: by doors that is the shortest way, and it is not gone.
const HOUSE = {
  "plan:House": {
    grid: { lines_x: [5000, 9000, 12000], lines_y: [4500, 8000] },
    "room:Living": { type: "living", x: [0, 1], y: [0, 1], window: { wall: "bottom", offset: 1200, width: 2600, tall: true }, sofa: { wall: "left", offset: 900, width: 2200 }, tv_stand: { wall: "top", offset: 2200, width: 1400 } },
    "room:Hall": { type: "circulation", x: [1, 2], y: [0, 1] },
    "room:Kitchen": { type: "kitchen", x: [2, 3], y: [0, 1], window: { wall: "right", offset: 1000, width: 1600 }, sink: { wall: "top", offset: 300, width: 800 }, fridge: { wall: "top", offset: 1300, width: 600 } },
    "room:Bedroom": { type: "bedroom", x: [0, 1], y: [1, 2], bed: { wall: "top", offset: 1500, width: 1600 }, window: { wall: "top", offset: 3500, width: 1000 } },
    "room:Bath": { type: "bathroom", x: [1, 2], y: [1, 2], shower: { wall: "top", offset: 0, width: 900 }, sink: { wall: "right", offset: 1200, width: 600 } },
    "door:Living-Hall": { between: ["Living", "Hall"], width: 900 }, "door:Hall-Kitchen": { between: ["Hall", "Kitchen"], width: 900 }, "door:Hall-Bath": { between: ["Hall", "Bath"], width: 800 }, "door:Living-Bedroom": { between: ["Living", "Bedroom"], width: 800 },
    "door:outside-Bedroom": { between: ["outside", "Bedroom"], side: "left", width: 1600 }, "door:outside-Kitchen": { between: ["outside", "Kitchen"], side: "bottom", width: 1000 }, "door:outside-Hall": { between: ["outside", "Hall"], side: "bottom", width: 1000 }
  }
};
const { plans } = JSON.parse(readFileSync(new URL("../src-tauri/houses.json", import.meta.url), "utf8"));
const TWO_STOREYS = plans.find(({ id }) => id === "compact-two-storey-sauna-behind-the-shower-room").plandl;

async function begin(patch) {
  const app = await launch();
  const run = (code) => app.evaluate(`((() => { ${code} })(), true)`);
  const change = (piece) => run(`const { store } = skyplandl; store.beginStep("x"); store.seen(); const { errors } = store.apply(${JSON.stringify(piece)}); store.endStep(); if (errors.length) throw new Error(errors[0]);`);
  await change(patch);
  await run("window.eyes = []; const look = () => { const eye = skyplandl.model3d.eye(); if (eye && skyplandl.director.walking) eyes.push([performance.now(), eye.x, eye.y, eye.z]); requestAnimationFrame(look); }; look();");
  return {
    app, run, change,
    say: (words) => run(`eyes.length = 0; skyplandl.hear(${JSON.stringify(words)});`),
    where: () => app.evaluate("skyplandl.director.describe()"),
    until: (text, limit = 20_000) => app.until(`skyplandl.director.describe().includes(${JSON.stringify(text)})`, limit),
    still: async (limit = 15_000) => {
      await app.until("eyes.length > 40 && eyes.at(-1)[0] - eyes[0][0] > 700 && eyes.slice(-30).every((eye) => Math.hypot(eye[1] - eyes.at(-1)[1], eye[2] - eyes.at(-1)[2]) < 0.002)", limit);
    },
    /**
     * The highest the eyes were, how far they went, how much of it out of doors, and how fast at most, metres. What is seen in a frame may be the
     * place of the frame before it: the longer of the two is what the step took.
     */
    way: () => app.evaluate("(() => { let [high, far, out, fast] = [0, 0, 0, 0]; eyes.forEach((eye, index) => { high = Math.max(high, eye[3]); if (index < 2) return; const [last, before] = [eyes[index - 1], eyes[index - 2]]; const step = Math.hypot(eye[1] - last[1], eye[2] - last[2], eye[3] - last[3]); far += step; if (!skyplandl.director.places.indoors(eye[1] * 1000, eye[2] * 1000)) out += step; fast = Math.max(fast, step / Math.max(eye[0] - last[0], last[0] - before[0], 16) * 1000); }); return { high, far, out, fast, frames: eyes.length }; })()"),
    picture: async (name) => { if (pictures) writeFileSync(`${pictures}/${name}.png`, await app.picture()); }
  };
}

async function oneStorey() {
  const { app, run, change, say, where, until, still, way, picture } = await begin(HOUSE);
  try {
    await say("Go to the kitchen");
    await until("walking in Kitchen");
    await sleep(500);
    await picture("kitchen");
    // Indoors all the way, in one line.
    await say("Go to the bedroom");
    await sleep(2000);
    await picture("on-the-way");
    await until("walking in Bedroom");
    await still();
    let { high, far, out, fast } = await way();
    assert.ok(high < 1.7 && out === 0 && far > 7 && far < 16 && fast < 6, JSON.stringify(await way()));
    await picture("bedroom");

    // Another order on the way: on from there.
    await say("Go to the kitchen");
    await sleep(1800);
    await run("skyplandl.hear('Go to the bathroom')");
    await until("walking in Bath");
    await still();
    ({ high, out, fast } = await way());
    assert.ok(high < 1.7 && out === 0 && fast < 6, JSON.stringify(await way()));

    // A door is taken away on the way through the hall: there is another way, and nobody goes through the roof.
    await say("Go to the living room");
    await sleep(700);
    await change({ "plan:House": { "door:Living-Hall": null, "opening:Living-Hall": { between: ["Living", "Hall"], width: 1200, at: "start" } } });
    await until("walking in Living");
    await still();
    ({ high, out } = await way());
    assert.ok(high < 1.7 && out === 0, JSON.stringify(await way()));

    // The person takes hold: it is theirs from there.
    await say("Go to the kitchen");
    await sleep(1500);
    await run("document.querySelector('.plandl-3d-canvas').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))");
    await sleep(300);
    await run("document.querySelector('.plandl-3d-canvas').dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowLeft', bubbles: true })); eyes.length = 0;");
    await sleep(900);
    assert.ok((await way()).far < 0.05, "it stays where the person stopped it");
    assert.ok(!(await where()).includes("tour"));

    // A tour from the plan: in at the front door.
    await say("Back to the plan");
    await sleep(300);
    await say("Show me around the house");
    await until("walking in Hall, on a tour");
    await app.until("/We come in through the hall/.test(document.getElementById('told').textContent)", 6000);
    await until("walking in Living, on a tour");
    await app.until("/This is the living room/.test(document.getElementById('told').textContent)", 6000);
    await sleep(2500);
    await picture("tour-living");
    assert.ok((await way()).high < 1.7, JSON.stringify(await way()));
    // Stopped, it is at rest at once, and can go on.
    await run("eyes.length = 0; skyplandl.hear('Next room');");
    await sleep(1500);
    await run("skyplandl.hear('Stop')");
    await sleep(900);
    assert.match(await where(), /a tour stopped on the way/);
    await run("eyes.length = 0;");
    await sleep(700);
    assert.ok((await way()).far < 0.02, "at rest");
    await say("Go on");
    await until("on a tour");
    // Taken in hand, the tour waits, and goes on by itself when the person has been still for a while.
    await sleep(700);
    await run("document.querySelector('.plandl-3d-canvas').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))");
    await sleep(300);
    await run("document.querySelector('.plandl-3d-canvas').dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowLeft', bubbles: true })); eyes.length = 0;");
    await sleep(1500);
    assert.ok((await way()).far < 0.05 && (await where()).includes("on a tour"), `the tour waits: ${JSON.stringify(await way())}`);
    await app.until("eyes.some((eye) => Math.hypot(eye[1] - eyes[0][1], eye[2] - eyes[0][2]) > 0.5)", 8000);
    for (let rooms = 0; rooms < 8 && (await where()).includes("on a tour"); rooms += 1) { await sleep(1800); await run("if (skyplandl.director.touring) skyplandl.hear('Next room');"); }
    await app.until("!skyplandl.director.touring", 25_000);
    await app.until("/That was the whole of the house/.test(document.getElementById('told').textContent)", 4000);
    ({ high, out } = await way());
    assert.ok(high < 1.7 && out === 0, JSON.stringify(await way()));
    assert.equal(server.seen.requests, 0, JSON.stringify(server.seen).slice(-600));
    assert.deepEqual(await app.problems(), []);
  } finally {
    await app.close();
  }
}

async function twoStoreys() {
  const { app, run, say, until, still, way, picture } = await begin(TWO_STOREYS);
  try {
    const rooms = await app.evaluate("skyplandl.store.plan.plans[0].plan.rooms.map(({ name, storey, roomType }) => ({ name, storey, roomType }))");
    const up = rooms.find(({ storey, roomType }) => storey !== rooms[0].storey && roomType === "BEDROOM").name;
    const down = rooms.find(({ roomType }) => roomType === "LIVING").name;
    await say(`Go to the ${down}`);
    await until("walking in");
    await sleep(500);
    await run(`eyes.length = 0; void skyplandl.director.show({ view: "walk", room: ${JSON.stringify(up)} });`);
    await app.until("eyes.at(-1)?.[3] > 2.4 && eyes.at(-1)[3] < 4", 15_000);
    await picture("on-the-stairs");
    assert.ok(!(await app.evaluate("document.body.innerText")).includes("Outdoors"), "on the stairs is not out of doors");
    await until(`walking in ${up}`);
    await still();
    await picture("upstairs");
    const { high, out, fast } = await way();
    // On its own feet: an eye's height over the upper floor and no more, however many frames there were.
    assert.ok(high > 4 && high < 5.2 && out === 0 && fast < 7, JSON.stringify(await way()));
    assert.deepEqual(await app.problems(), []);
  } finally {
    await app.close();
  }
}

/** A home made an apartment: off its land, out onto the balcony and into the corridor, and a tour that begins there. */
async function apartment() {
  const { app, run, change, say, where, until, still, way, picture } = await begin(HOUSE);
  try {
    assert.ok(await app.evaluate("Boolean(skyplandl.store.plan.plot)"));
    await change({ "plan:House": { apartment: { level: 8 }, "door:outside-Bedroom": null, "door:outside-Kitchen": null } });
    assert.deepEqual(await app.evaluate("[Boolean(skyplandl.store.plan.plot), skyplandl.store.plan.apartment.level]"), [false, 8]);
    await sleep(1200);
    await picture("apartment-plan");
    await say("Show me in 3D");
    await until("the 3D model from above");
    await sleep(1500);
    await picture("apartment-model");
    assert.ok(!/\bOutside\b/.test(await app.evaluate("[...document.querySelectorAll('button')].filter((one) => one.offsetParent).map((one) => one.textContent).join(' | ')")), "no button goes round it");
    // No balcony yet: the corridor at its door.
    await say("From outside");
    await until("in the building's corridor");
    await sleep(600);
    await picture("apartment-corridor");
    await say("Go to the living room");
    await until("walking in Living");
    await still();
    assert.ok((await way()).high < 1.7, JSON.stringify(await way()));
    await change({ "plan:House": { grid: { lines_y: [1600, 6100, 9600] }, "terrace:Balcony": { x: [0, 1], y: [0, 1] }, "room:Living": { y: [1, 2], window: null }, "room:Hall": { y: [1, 2] }, "room:Kitchen": { y: [1, 2] }, "room:Bedroom": { y: [2, 3] }, "room:Bath": { y: [2, 3] }, "door:Living-Balcony": { between: ["Living", "Balcony"], width: 1600, glass: true } } });
    await sleep(1200);
    await say("From outside");
    await until("walking in Balcony");
    await still();
    await picture("apartment-balcony");
    assert.ok(Math.abs(await app.evaluate("Math.cos((skyplandl.viewer.state().walk.heading + 90) * Math.PI / 180)")) > 0.99, "it looks out over the city");
    assert.ok((await way()).high < 1.7, JSON.stringify(await way()));
    await say("Back to the plan");
    await sleep(300);
    await say("Show me how it looks in autumn");
    await until("walking in Balcony; the sun and the season of");
    await sleep(900);
    await picture("apartment-autumn");
    await say("Back to normal");
    await until("the plan, 2D");
    await say("Show me around the apartment");
    await app.until("skyplandl.director.describe().includes('corridor') || skyplandl.director.describe().includes('walking in Hall')", 8000);
    await app.until("/We come in through the hall/.test(document.getElementById('told').textContent)", 9000);
    for (let rooms = 0; rooms < 8 && (await where()).includes("on a tour"); rooms += 1) { await sleep(1800); await run("if (skyplandl.director.touring) skyplandl.hear('Next room');"); }
    await app.until("/That was the whole of the apartment/.test(document.getElementById('told').textContent)", 25_000);
    assert.deepEqual(await app.problems(), []);
  } finally {
    await app.close();
  }
}

const failed = (await Promise.allSettled([oneStorey(), twoStoreys(), apartment()])).filter(({ status }) => status === "rejected");
for (const { reason } of failed) console.error(reason);
if (failed.length === 0) console.log("Walks and the tour are as they should be.");
process.exit(failed.length === 0 ? 0 : 1);
