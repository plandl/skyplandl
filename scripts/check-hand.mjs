// Moving things by hand in the app's window: the land's fence, a wall, a sofa, a door, a tree and the house are
// dragged on the drawing with the pointer's own events, also while the model changes the plan, and each is undone.
//   npm run build:drive && npm run check:hand

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, sleep } from "./drive.mjs";
import { HAND } from "./hand.mjs";

const folder = process.argv.find((argument) => argument.startsWith("--pictures="))?.split("=")[1];
if (folder) mkdirSync(folder, { recursive: true });
const app = await launch();
const picture = async (name) => { if (folder) writeFileSync(`${folder}/${name}.png`, await app.picture()); };
const json = (path) => app.evaluate(`${path.split(" ").reduce((at, key) => `${at}[${JSON.stringify(key)}]`, "skyplandl.store.json")}`);

try {
  await app.evaluate(HAND);
  const find = (what) => app.evaluate(`window.hand.spot((one) => ${what})`);
  const pixels = (mm) => app.evaluate(`window.hand.pixels(${mm})`);
  /** Drags in steps, a frame or more apart; `during` runs with the thing still held. */
  const drag = async (what, dx, dy, during) => {
    const { x, y } = await find(what);
    const [px, py] = [await pixels(dx), -(await pixels(dy))];
    await app.evaluate(`(hand.event('pointermove', ${x}, ${y}, 0), hand.event('pointerdown', ${x}, ${y}, 1), true)`);
    for (let step = 1; step <= 6; step += 1) {
      await app.evaluate(`(hand.event('pointermove', ${x + (px * step) / 6}, ${y + (py * step) / 6}, 1), true)`);
      await sleep(30);
    }
    if (during) await during({ x: x + px, y: y + py });
    await app.evaluate(`(hand.event('pointerup', ${x + px}, ${y + py}, 0), true)`);
    await sleep(60);
  };
  const keys = (end) => `one.held.kind !== 'end' && one.held.keys?.at(-1) === '${end}'`;

  await picture("plot");
  assert.equal(await app.evaluate("skyplandl.store.unsaved"), false);
  await drag("one.held.kind === 'edge' && one.held.index === 1", 3000, 0);
  assert.deepEqual((await json("plot:Plot points"))[1], [23000, 0]);
  await drag("one.held.kind === 'edge' && one.held.index === 3", -1000, 0, () => picture("fence"));
  assert.deepEqual((await json("plot:Plot points"))[1], [24000, 0]);

  const house = {
    grid: { lines_x: [5000, 8000], lines_y: [4000] },
    "room:Living": { type: "living", x: [0, 1], y: [0, 1], window: { wall: "bottom", offset: 1500, width: 2000 }, sofa: { wall: "left", offset: 800, width: 2200 }, tv_stand: { wall: "right", offset: 1200, width: 1600 } },
    "room:Kitchen": { type: "kitchen", x: [1, 2], y: [0, 1], cabinet: { wall: "top", offset: 0, width: 1800 }, sink: { wall: "top", offset: 600, width: 800 }, fridge: { wall: "top", offset: 2300, width: 600 } },
    "door:Living-Kitchen": { between: ["Living", "Kitchen"], width: 900 },
    "door:outside-Living": { between: ["outside", "Living"], side: "top", width: 1000 },
    "tree:1": { at: [3000, 20000], width: 4000 }
  };
  assert.deepEqual(await app.evaluate(`(skyplandl.store.seen(), skyplandl.store.apply(${JSON.stringify(house)}).errors)`), []);
  await sleep(100);
  await picture("house");

  await drag(keys("sofa"), 0, 500, () => picture("sofa"));
  assert.equal((await json("plan:House room:Living sofa")).offset, 1300);
  await drag(keys("door:Living-Kitchen"), 0, 1200);
  assert.equal((await json("plan:House room:Kitchen door:Living-Kitchen")).wall, "left");
  await drag(keys("window"), 600, 0);
  assert.equal((await json("plan:House room:Living window")).offset, 2100);

  // An end of the window makes it wider, and a press alone selects: the window, a room, a wall, or nothing.
  const end = (which) => `one.held.kind === 'end' && one.held.end === '${which}'`;
  await drag(end("low"), -500, 0, () => picture("window"));
  assert.deepEqual([(await json("plan:House room:Living window")).offset, (await json("plan:House room:Living window")).width], [1600, 2500]);
  const chip = "document.getElementById('selected').hidden ? '' : document.getElementById('selected-name').textContent";
  const press = async ({ x, y }) => { await app.evaluate(`(hand.event('pointermove', ${x}, ${y}, 0), hand.event('pointerdown', ${x}, ${y}, 1), hand.event('pointerup', ${x}, ${y}, 0), true)`); await sleep(40); };
  assert.equal(await app.evaluate(chip), "Window in the living room", "what was resized is selected");
  await press(await find(end("high")));
  assert.match(await app.evaluate("skyplandl.editor.picked()?.now()"), /^\/plan:House\/room:Living\/window \(the window in the living room\), now \{.*"width":2500/);
  await picture("window-selected");
  await press(await find("one.held.kind === 'room' && one.held.keys.at(-1) === 'room:Kitchen'"));
  assert.equal(await app.evaluate(chip), "Kitchen");
  assert.match(await app.evaluate("skyplandl.editor.picked()?.now()"), /^\/plan:House\/room:Kitchen \(the kitchen, 2\.9 by 3\.9 metres\)$/);
  await picture("room-selected");
  await press(await find("one.held.kind === 'line' && one.held.axis === 'x' && one.held.index === 1"));
  assert.equal(await app.evaluate(chip), "Wall between the living room and the kitchen");
  await app.evaluate("(document.getElementById('unselect').click(), true)");
  assert.equal(await app.evaluate(chip), "");
  assert.equal(await app.evaluate("skyplandl.editor.picked()?.now()"), undefined);

  await drag(keys("tree:1"), 1000, -1000);
  assert.deepEqual((await json("plot:Plot tree:1")).at, [4000, 19000]);
  // The house taken by its handle shows how wide and deep it is, outside its walls, until something else is selected.
  const sizes = "[...document.querySelectorAll('.marks .size text')].map((one) => one.textContent)";
  assert.deepEqual(await app.evaluate(sizes), [], "a tree has no such size");
  const outer = await app.evaluate("(({ outerDimensions: [width, depth] }) => [width, depth].map((one) => `${one / 1000} m`))(skyplandl.store.plan.plans[0].plan.grid)");
  assert.deepEqual(outer, ["8.7 m", "4.7 m"]);
  const clear = `(() => { const boxes = (what) => [...document.querySelectorAll(what)].map((one) => one.getBoundingClientRect()); const texts = boxes('.marks .size text'); const others = [...boxes('.grip circle'), ...boxes('.plandl-drawing > svg > text'), ...boxes('.plandl-dimensions text')]; return texts.length === 2 && texts.every((a) => a.height > 8 && others.every((b) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top)); })()`;
  await press(await find(keys("building:House")));
  assert.deepEqual(await app.evaluate(sizes), outer);
  assert.ok(await app.evaluate(clear), "clear of the handle, the house's name and the land's size");
  await picture("house-selected");
  await press(await find("one.held.kind === 'room' && one.held.keys.at(-1) === 'room:Kitchen'"));
  assert.deepEqual(await app.evaluate(sizes), [], "a room is selected instead");
  await press(await find(keys("building:House")));
  assert.deepEqual(await app.evaluate(sizes), outer);
  await app.evaluate("(document.getElementById('unselect').click(), true)");
  assert.deepEqual(await app.evaluate(sizes), []);
  await drag(keys("building:House"), 2000, 1000, async () => {
    assert.deepEqual(await app.evaluate(sizes), outer, "while it is dragged");
    assert.ok(await app.evaluate(clear));
    await picture("house-dragged");
  });
  assert.deepEqual(await app.evaluate(sizes), outer, "and once it is let go of");
  assert.deepEqual((await json("plot:Plot building:House")).at, [7000, 8000]);
  await drag(keys("gate:Front"), -2000, 0);

  // The model widens the kitchen and names the old place of the wall while the wall is held.
  await app.evaluate("(skyplandl.store.beginStep('a wider kitchen'), skyplandl.store.seen(), true)");
  await drag("one.held.kind === 'line' && one.held.axis === 'x' && one.held.index === 1", 300, 0, async () => {
    await picture("wall");
    assert.equal(await app.evaluate("skyplandl.editor.dragging"), true);
    assert.deepEqual(await app.evaluate("skyplandl.store.apply({ grid: { lines_x: [5000, 9000] } }).errors"), []);
    await sleep(60);
    assert.deepEqual(await json("plan:House grid lines_x"), [5000, 9000], "not let go of yet");
    assert.match(await app.evaluate("skyplandl.editor.picked()?.now()"), /being moved right now/);
  });
  assert.deepEqual(await json("plan:House grid lines_x"), [5300, 9000], "both");
  assert.deepEqual(await app.evaluate("skyplandl.store.apply({ grid: { lines_x: [5000, 9500] } }).kept"), ["/plan:House/grid/lines_x"]);
  assert.deepEqual(await json("plan:House grid lines_x"), [5300, 9500], "what was written before the wall was moved does not move it back");
  await app.evaluate("(skyplandl.store.endStep(), true)");
  await picture("both");

  // Let go of with Escape, nothing has changed.
  const before = await app.evaluate("skyplandl.store.text");
  await drag(keys("sofa"), 0, -600, () => app.evaluate("(document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true)"));
  assert.equal(await app.evaluate("skyplandl.store.text"), before);
  assert.equal(await app.evaluate("document.querySelectorAll('.marks .held').length"), 0);

  // The marks go with the drawing: zoomed, they are still where the house is; in 3D there are none.
  const apart = `(() => { const grip = document.querySelector('.grip')?.getBoundingClientRect(); const { x, y } = hand.spot((one) => one.handle); return grip ? Math.hypot(grip.x + grip.width / 2 - x, grip.y + grip.height / 2 - y) : 1e6; })()`;
  await app.evaluate("([...document.querySelectorAll('#plan button')].find((button) => /zoom in/i.test(button.title + button.ariaLabel)).click(), true)");
  await sleep(500);
  assert.ok(await app.evaluate(apart) < 2, "the house's handle follows the zoom");
  await press(await find("one.handle"));
  assert.equal(await app.evaluate(`${sizes}.length`), 2);
  assert.ok(await app.evaluate(clear), "zoomed in, the house's size is as clear");
  await app.evaluate("(skyplandl.viewer.apply({ mode: '3d' }), true)");
  await app.until("document.querySelectorAll('.marks > *').length === 0");
  await app.evaluate("(skyplandl.viewer.apply({ mode: '2d' }), true)");
  await app.until("document.querySelectorAll('.grip').length === 1");

  const said = await app.evaluate("skyplandl.deeds.map(({ text }) => text)");
  assert.equal(said.length, 10);
  for (let steps = 0; steps < 3; steps += 1) await app.evaluate("(document.getElementById('undo').click(), true)");
  assert.deepEqual(await json("plan:House grid lines_x"), [5000, 8000]);
  await app.evaluate("(document.getElementById('undo').click(), document.getElementById('undo').click(), true)");
  assert.deepEqual((await json("plot:Plot building:House")).at, [5000 + 0, 7000]);
  assert.deepEqual(await app.problems(), []);
  console.log(`Things are moved by hand in the app, also while the model changes the plan:\n  ${said.join("\n  ")}`);
} finally {
  await app.close();
}
