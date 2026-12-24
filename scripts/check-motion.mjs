// Changes in motion in the app's window: whatever comes while one is still moving, the drawing and the model end exactly
// as they are drawn without motion, the plan itself never waits, and what a person moves follows the hand.
//   npm run build:drive && npm run check:motion

import assert from "node:assert/strict";
import { launch, sleep } from "./drive.mjs";
import { standIn } from "./stand-in.mjs";

// Nothing is asked of it; with it the settings open without the computer's keychain.
const server = await standIn([]);
process.env.SKYPLANDL_STAND_IN = server.url;
const app = await launch();
const run = (code) => app.evaluate(`((() => { ${code} })(), true)`);
const HOUSE = {
  grid: { lines_x: [5000, 8000], lines_y: [4000] },
  "room:Living": { type: "living", x: [0, 1], y: [0, 1], window: { wall: "bottom", offset: 1500, width: 2000 }, sofa: { wall: "left", offset: 800, width: 2200 }, tv_stand: { wall: "right", offset: 1200, width: 1600 } },
  "room:Kitchen": { type: "kitchen", x: [1, 2], y: [0, 1], cabinet: { wall: "top", offset: 0, width: 1800 }, sink: { wall: "top", offset: 600, width: 800 }, fridge: { wall: "top", offset: 2300, width: 600 } },
  "door:Living-Kitchen": { between: ["Living", "Kitchen"], width: 900 },
  "door:outside-Living": { between: ["outside", "Living"], side: "top", width: 1000 }
};
/** One after another, as they come from the model: a house, its parts moved, stretched, added and taken away, on the land too. */
const CHANGES = [
  HOUSE,
  { "room:Living": { sofa: { offset: 1300 } }, "tree:1": { at: [3000, 20000], width: 4000 } },
  { grid: { lines_x: [5600, 9000] } },
  { "room:Kitchen": { fridge: null, table: { wall: "bottom", offset: 900, width: 1200, depth: 800 } } },
  { "room:Bedroom": { type: "bedroom", x: [2, 3], y: [0, 1], bed: { wall: "right", offset: 1000, width: 1600 } }, grid: { lines_x: [5600, 9000, 13000] }, "door:Kitchen-Bedroom": { between: ["Kitchen", "Bedroom"], width: 800 } },
  { "tree:1": { at: [6000, 21000] }, "room:Living": { sofa: null } }
];

try {
  await run(`
    window.probe = {
      changes: ${JSON.stringify(CHANGES)},
      ask(index) {
        const { store } = skyplandl;
        store.seen();
        const { errors } = store.apply(this.changes[index]);
        if (errors.length > 0) throw new Error(JSON.stringify(errors));
      },
      svg: () => document.querySelector('.plandl-drawing > svg').outerHTML,
      moving: () => skyplandl.motion.moving || skyplandl.model3d.moving(),
      clean: () => document.querySelectorAll('[data-going]').length === 0 && document.querySelector('.plandl-drawing').getAnimations({ subtree: true }).length === 0
    };`);
  /** The plan as it is now, drawn again without any motion. */
  const plain = (what) => app.evaluate(`(() => { const { viewer, store } = skyplandl; viewer.setSource(' ' + store.text); viewer.setSource(store.text); return ${what}; })()`);
  const start = async () => { await run("skyplandl.store.begin();"); await sleep(150); };
  const rest = () => app.until("!probe.moving()", 5000);
  const ends = async (name, what) => {
    await rest();
    const seen = await app.evaluate(what);
    assert.ok(seen.length > 0, name);
    assert.ok(await app.evaluate("probe.clean()"), `${name}: nothing is left of the motion`);
    assert.ok(seen === (await plain(what)), `${name}: it ends as it is drawn without motion`);
  };

  const through = async (name, what, ready) => {
    // Each let run to its end, and undone and done again.
    await start();
    for (let index = 0; index < CHANGES.length; index += 1) {
      const moved = await app.evaluate(`(probe.ask(${index}), probe.moving())`);
      assert.ok(moved, `${name}: change ${index} moves`);
      if (ready) await app.until(ready, 20_000);
      await ends(`${name}, change ${index}`, what);
    }
    assert.ok(await app.evaluate("(skyplandl.store.undo(), probe.moving())"), `${name}: undo moves`);
    await ends(`${name}, undone`, what);
    // Each while the last is still on its way, from within a frame of it to near its end.
    for (const gap of [0, 40, 130, 420]) {
      await start();
      for (let index = 0; index < CHANGES.length; index += 1) {
        // The plan's text and drawing are there at once, whatever moves.
        const there = await app.evaluate(`(() => { probe.ask(${index}); return document.querySelector('.plandl-drawing > svg') !== null && skyplandl.viewer !== undefined && probe.moving(); })()`);
        assert.ok(there, `${name}, ${gap} ms apart: change ${index}`);
        if (gap > 0) await sleep(gap);
      }
      await run("skyplandl.store.undo(); skyplandl.store.undo(); skyplandl.store.redo();");
      await ends(`${name}, ${gap} ms apart`, what);
    }
  };

  await through("2D", "probe.svg()");

  // A press takes hold of the drawing at rest, and what the hand moves does not glide after it.
  await start();
  await run("probe.ask(0); probe.ask(1);");
  assert.ok(await app.evaluate("probe.moving()"));
  assert.equal(await app.evaluate("(document.querySelector('.plandl-drawing > svg').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 2 })), probe.moving() || !probe.clean())"), false, "a press ends all motion");
  assert.equal(await app.evaluate("(() => { const { store } = skyplandl; const { text, json, plan } = store; probe.ask(2); skyplandl.motion.finish(); store.move({ text, json, plan, edits: [] }, 'By hand'); return probe.moving() || !probe.clean(); })()"), false, "a move by hand is drawn at once");

  // The switch in the settings, which is kept.
  await run("skyplandl.settings();");
  await app.until("document.getElementById('key').open");
  assert.deepEqual(await app.evaluate("[document.getElementById('moves').checked, document.getElementById('moves').disabled]"), [true, false]);
  await run("document.getElementById('moves').click(); document.getElementById('key').close();");
  assert.equal(await app.evaluate("(probe.ask(3), probe.moving())"), false, "switched off");
  assert.equal(await app.evaluate("localStorage.getItem('still')"), "yes");
  await run("skyplandl.settings();");
  await app.until("document.getElementById('key').open");
  assert.equal(await app.evaluate("document.getElementById('moves').checked"), false);
  await run("document.getElementById('moves').click(); document.getElementById('key').close();");
  assert.equal(await app.evaluate("localStorage.getItem('still')"), null);

  // The system's wish for less motion goes before it.
  await run("Object.defineProperty(skyplandl.wish, 'forbidden', { configurable: true, get: () => true }); skyplandl.settings();");
  await app.until("document.getElementById('key').open");
  assert.deepEqual(await app.evaluate("[document.getElementById('moves').checked, document.getElementById('moves').disabled]"), [false, true]);
  await run("document.getElementById('key').close(); skyplandl.store.undo();");
  assert.equal(await app.evaluate("probe.moving()"), false, "less motion");
  await run("delete skyplandl.wish.forbidden;");

  await start();
  await run("probe.ask(0); skyplandl.director.show({ view: '3d' });");
  await app.until("document.querySelector('.plandl-3d canvas') && skyplandl.model3d.drawn().length > 3", 20_000);
  await sleep(1200);
  await through("3D", "skyplandl.model3d.drawn()");

  assert.deepEqual(await app.problems(), []);
  console.log("Changes move in 2D and 3D and end exactly as the plan is drawn, one by one, on top of one another and undone; a hand, the switch and the system's setting stop them.");
} finally {
  await app.close();
  server.close();
}
