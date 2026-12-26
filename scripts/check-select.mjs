// Selecting in the app's window, with a stand-in for OpenRouter on this computer: no key, no cost. A click selects a
// thing in 3D, from outside and on a walk; a drag, a step on a walk and a click on nothing do not; doors go on opening. What
// is selected stays so from view to view and through changes and undo, and the model is told of it with the words.
//   npm run build:drive && npm run check:select

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, sleep } from "./drive.mjs";
import { HAND } from "./hand.mjs";
import { standIn } from "./stand-in.mjs";

const pictures = process.argv.find((argument) => argument.startsWith("--pictures="))?.split("=")[1];
if (pictures) mkdirSync(pictures, { recursive: true });
const server = await standIn([]);
process.env.SKYPLANDL_STAND_IN = server.url;
const app = await launch();
const run = (code) => app.evaluate(`((() => { ${code} })(), true)`);
const picture = async (name) => { if (pictures) { await sleep(350); writeFileSync(`${pictures}/${name}.png`, await app.picture()); } };
const chip = "(document.getElementById('selected').hidden ? '' : document.getElementById('selected-name').textContent)";
const marked = "skyplandl.model3d.marked()";
const HOUSE = {
  grid: { lines_x: [5000, 8000], lines_y: [4000] },
  "room:Living": { type: "living", x: [0, 1], y: [0, 1], window: { wall: "bottom", offset: 1500, width: 2000 }, sofa: { wall: "left", offset: 800, width: 2200 }, tv_stand: { wall: "right", offset: 200, width: 1600 } },
  "room:Kitchen": { type: "kitchen", x: [1, 2], y: [0, 1], cabinet: { wall: "top", offset: 0, width: 1800 }, sink: { wall: "top", offset: 600, width: 800 }, fridge: { wall: "top", offset: 2300, width: 600 } },
  "door:Living-Kitchen": { between: ["Living", "Kitchen"], width: 900, at: "end" },
  "door:outside-Living": { between: ["outside", "Living"], side: "top", width: 1000 },
  "tree:1": { at: [16000, 20000], width: 4000 }
};

try {
  await app.evaluate(HAND);
  assert.deepEqual(await app.evaluate(`(skyplandl.store.seen(), skyplandl.store.apply(${JSON.stringify(HOUSE)}).errors)`), []);
  /** Where a solid whose name the pattern finds can be clicked now. */
  const spot = async (pattern, face) => {
    const found = await app.evaluate(`skyplandl.model3d.spot(${pattern}, ${JSON.stringify(face)})`);
    assert.ok(found, `${pattern} can be clicked`);
    return found;
  };
  const click = async (pattern, face) => { const { x, y } = await spot(pattern, face); await run(`hand.model(${x}, ${y});`); await sleep(60); return { x, y }; };
  const show = async (view) => { await run(`skyplandl.director.show(${JSON.stringify(view)});`); await app.until("document.querySelector('.plandl-3d canvas')"); await sleep(2600); await app.until("!skyplandl.model3d.moving()"); };
  const names = async (what) => assert.equal(await app.evaluate(chip), what);

  // Picked on the drawing, it is pointed out in the model as well.
  await sleep(1000);
  const { x, y } = await app.evaluate("hand.spot((one) => one.held.keys?.at(-1) === 'sofa')");
  await run(`hand.event('pointermove', ${x}, ${y}, 0); hand.event('pointerdown', ${x}, ${y}, 1); hand.event('pointerup', ${x}, ${y}, 0);`);
  await names("Sofa in the living room");
  await picture("2d");
  await show({ view: "3d" });
  await names("Sofa in the living room");
  assert.ok(await app.evaluate(marked) > 0, "drawn round in the model");
  await picture("3d-sofa");

  // From above.
  await click(/^House\/furniture@\d+$/, "top");
  assert.match(await app.evaluate(chip), / in the (living room|kitchen)$/);
  await click(/^House\/slab:0/);
  assert.match(await app.evaluate(chip), /^(Living room|Kitchen)$/);
  await picture("3d-room");
  await click(/^House\/wall/);
  assert.match(await app.evaluate(chip), /wall/i);
  await picture("3d-wall");
  const wall = await app.evaluate(chip);
  // All the way round, a wall's top is the wall's, and not the ceiling's that is taken off it.
  const tops = await app.evaluate(`(() => { const { clicked } = skyplandl.model3d; const found = {}; skyplandl.model3d.clicked = ({ solid, ground }) => { const kind = solid ? solid.kind : ground ? 'land' : 'nothing'; found[kind] = (found[kind] ?? 0) + 1; }; for (let x = 0; x < innerWidth; x += 7) for (let y = 60; y < innerHeight - 60; y += 7) if (document.elementFromPoint(x, y)?.tagName === 'CANVAS') hand.model(x, y); skyplandl.model3d.clicked = clicked; return found; })()`);
  assert.ok(tops.wall > 20 && !tops.roof && !tops.nothing, `seen from above: ${JSON.stringify(tops)}`);
  const sofa = await spot(/^House\/furniture@\d+$/);
  await run(`hand.model(${sofa.x}, ${sofa.y}, 60);`);
  await sleep(100);
  await names(wall);
  await click(/^plot:/);
  await names("");
  assert.equal(await app.evaluate(marked), 0);

  // From outside: the roof is the house, and a door opens and is selected.
  await show({ view: "outside" });
  await click(/^House\/roof/);
  await names("House");
  await picture("outside-house");
  // Selected here, it shows its size on the drawing, and only there.
  const sizes = "[...document.querySelectorAll('.marks .size text')].map((one) => one.textContent)";
  assert.deepEqual(await app.evaluate(sizes), []);
  await run("skyplandl.viewer.apply({ mode: '2d' });");
  await app.until(`${sizes}.join() === '8.7 m,4.7 m'`, 3000);
  await names("House");
  await show({ view: "outside" });
  assert.deepEqual(await app.evaluate(sizes), []);
  await click(/^furniture@/);
  await names("Tree");
  await picture("outside-tree");

  // On a walk.
  await show({ view: "walk", room: "living" });
  const standing = "(({ x, y }) => [Math.round(x), Math.round(y)].join(' '))(skyplandl.viewer.state().walk)";
  await names("Tree");
  const before = await app.evaluate(standing);
  await click(/^House\/(wall|window@)/);
  assert.match(await app.evaluate(chip), /wall|window/i);
  await sleep(500);
  assert.equal(await app.evaluate(standing), before, "selecting is not walking");
  await picture("walk-first");
  await click(/^House\/(slab:1|roof)/);
  assert.match(await app.evaluate(chip), /^(Living room|Kitchen)$/, "the ceiling is the room's");
  await picture("walk-room");
  // A door goes on opening and shutting by a click, and is selected by it.
  const swung = "JSON.stringify(skyplandl.viewer.state().doors ?? {})";
  const open = await app.evaluate(swung);
  await click(/^House\/door@\d+$/);
  assert.match(await app.evaluate(chip), /door/i);
  await app.until(`${swung} !== ${JSON.stringify(open)}`, 3000);
  await sleep(1200);
  assert.equal(await app.evaluate(standing), before);
  await picture("walk-door");
  await click(/^House\/furniture@/);
  assert.match(await app.evaluate(chip), / in the /);
  await sleep(300);
  assert.equal(await app.evaluate(standing), before);
  await picture("walk-furniture");
  const picked = await app.evaluate(chip);
  const turned = await spot(/^House\/wall/);
  await run(`hand.model(${turned.x}, ${turned.y}, 40);`);
  await sleep(100);
  await names(picked);
  await click(/^House\/slab:0/, "top");
  await names(picked);
  await app.until(`${standing} !== '${before}'`, 4000);
  await sleep(1500);
  // Told to the model on a walk too, and Esc lets go of it without ending the walk.
  server.expect({ says: "", answers: [{ heard: /./, calls: [["say", { text: "That is it." }]] }] });
  await run("skyplandl.hear('what is this');");
  await app.until("skyplandl.builder.settled", 10_000);
  const told = server.seen.asked.at(-1).last;
  assert.match(told, /ON SCREEN: walking/);
  assert.match(told, /^SELECTED: \/plan:House/m);
  const escape = (target) => run(`${target}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));`);
  await escape("document.querySelector('.plandl-3d canvas')");
  await names("");
  assert.equal(await app.evaluate("skyplandl.director.walking"), true);

  // Through changes, undo, and back on the drawing.
  await run("skyplandl.editor.select({ kind: 'placed', house: 'plan:House House', keys: ['plan:House', 'room:Living', 'sofa'] });");
  const change = (patch) => run(`skyplandl.store.beginStep('x'); skyplandl.store.seen(); const { errors } = skyplandl.store.apply(${JSON.stringify(patch)}); skyplandl.store.endStep(); if (errors.length) throw new Error(errors[0]);`);
  await change({ "room:Living": { sofa: { offset: 1300 } } });
  await names("Sofa in the living room");
  assert.ok(await app.evaluate(marked) > 0);
  await change({ "room:Living": { sofa: null } });
  await names("");
  assert.equal(await app.evaluate(marked), 0);
  await run("document.getElementById('undo').click();");
  await names("Sofa in the living room");
  assert.ok(await app.evaluate(marked) > 0);
  await show({ view: "plan" });
  assert.equal(await app.evaluate("skyplandl.director.walking"), false);
  await names("Sofa in the living room");
  assert.equal(await app.evaluate("document.querySelectorAll('.marks > .chosen').length"), 1);
  await escape("document.body");
  await names("");
  assert.deepEqual(await app.problems(), []);
  assert.deepEqual(server.seen.problems, []);
  console.log("A click selects in 2D, in 3D, from outside and on a walk; it stays selected from view to view, through changes and undo, and the model is told.");
} catch (error) {
  await picture("failed").catch(() => {});
  console.error(await app.evaluate(`JSON.stringify({ chip: ${chip}, marked: ${marked}, view: skyplandl.director.describe(), problems: window.problems })`).catch(String));
  throw error;
} finally {
  await app.close();
  server.close();
}
