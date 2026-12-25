// What lies over the plan in the app's window, with a stand-in for OpenRouter on this computer: no key, no cost. The first
// run without a key or a microphone, the button's states, the words as they come and go, and that nothing hides what is
// being dragged.
//   npm run build:drive && npm run check:window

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
const until = (what, limit = 8000) => app.until(what, limit);
const run = (code) => app.evaluate(`((() => { ${code} })(), true)`);
const picture = async (name) => { if (pictures) { await sleep(450); writeFileSync(`${pictures}/${name}.png`, await app.picture()); } };
const press = (key) => run(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }));`);
const word = "document.getElementById('mic-word').textContent";
const problem = "document.getElementById('problem').hidden ? '' : document.getElementById('problem-text').textContent";
const status = "document.getElementById('status').textContent";
const shown = (id) => `document.querySelector('#${id}[data-on]')?.textContent.trim() ?? ''`;
const seen = (selector) => `(() => { const box = document.querySelector('${selector}')?.getBoundingClientRect(); return Boolean(box && box.width > 0); })()`;

try {
  // The first run: no key, and a system that has not been asked about the microphone.
  await run(`
    localStorage.removeItem('microphone-allowed');
    window.stored = false;
    skyplandl.sky.key.state = async () => ({ stored: window.stored });
    skyplandl.sky.key.set = async () => ({ stored: window.stored = true });
    window.recordedDevices = navigator.mediaDevices;
    window.recordedDevices.getUserMedia = () => new Promise((_, no) => { window.refuse = () => no(new DOMException('no', 'NotAllowedError')); });
  `);
  assert.equal(await app.evaluate("document.querySelectorAll('textarea, #lines, #send, .plandl-fullscreen').length"), 0, "nothing to type in, no list of what was said");
  assert.ok(await app.evaluate(seen(".hello")));
  assert.equal(await app.evaluate(word), "Talk");
  await press(" ");
  await until("document.getElementById('key').open");
  assert.equal(await app.evaluate("document.getElementById('key-title').textContent"), "Connect OpenRouter");
  await picture("key");
  await run("document.getElementById('key-text').value = 'sk-or-made-up'; document.getElementById('key').querySelector('form').requestSubmit();");
  // The key was asked for in order to talk, so it goes on to that.
  await until("document.documentElement.dataset.voice === 'connecting' && Boolean(window.refuse)");
  assert.equal(await app.evaluate("document.getElementById('key').open"), false);
  assert.match(await app.evaluate(status), /Allow the microphone/);
  assert.match(await app.evaluate(shown("told")), /Allow the microphone/);
  await picture("asked");
  await run("window.refuse();");
  await until(problem);
  assert.match(await app.evaluate(problem), /may not use the microphone|cannot be used here/);
  assert.equal(await app.evaluate(word), "Try again");
  assert.match(await app.evaluate("document.getElementById('mic').getAttribute('aria-label')"), /^Try again\. /);
  await picture("refused");
  await run("document.getElementById('problem-close').click();");
  assert.equal(await app.evaluate(problem), "");
  assert.equal(await app.evaluate(word), "Talk");

  // Words come as they are said, stay while they are carried out, and go.
  server.expect({ says: "", answers: [{ heard: /./, calls: [["change_plan", { patch: { grid: { lines_x: [5000], lines_y: [4000] }, "room:Hall": { type: "circulation", x: [0, 1], y: [0, 1] } } }], ["say", { text: "How wide should the hall be?" }]] }] });
  await run("skyplandl.transcript.add('person', 'a hall', performance.now());");
  await until(`(${shown("said")}) === 'a hall'`);
  assert.equal(await app.evaluate(seen(".hello")), false, "the greeting has gone");
  await run("skyplandl.transcript.add('person', ' please', performance.now());");
  await until(`(${shown("said")}) === 'a hall please'`);
  await until(seen("#stop"));
  await until("skyplandl.builder.settled", 10_000);
  await until(`(${shown("told")}) === 'How wide should the hall be?'`);
  assert.equal(await app.evaluate(status), "How wide should the hall be?", "told to a screen reader too");
  assert.equal(await app.evaluate(seen("#stop")), false);
  await picture("question");
  await until(`(${shown("said")}) === ''`, 5000);
  assert.equal(await app.evaluate(shown("told")), "How wide should the hall be?", "a question waits");
  // Esc stops what is being done.
  server.expect({ says: "", answers: [{ heard: /./, calls: [["change_plan", { patch: { grid: { lines_x: [6000] } } }]] }] });
  await run("skyplandl.hear('six metres');");
  await until("skyplandl.builder.busy");
  await press("Escape");
  await until("skyplandl.builder.settled && !skyplandl.builder.busy");
  assert.equal(await app.evaluate("skyplandl.store.text.includes('6000')"), false);

  // What is dragged under the microphone or the words sends them aside, and they come back.
  await app.evaluate(HAND);
  const aside = "[...document.querySelectorAll('.voice [data-aside]')].map(({ className }) => className)";
  await run("skyplandl.captions.voice('Which one do you mean?', performance.now());");
  await until(shown("told"));
  const { x, y } = await app.evaluate("hand.spot((one) => one.held.kind === 'edge' && one.held.index === 0)");
  const down = await app.evaluate("(() => { const { top, height } = document.getElementById('mic').getBoundingClientRect(); return top + height / 2; })()");
  await run(`hand.event('pointermove', ${x}, ${y}, 0); hand.event('pointerdown', ${x}, ${y}, 1); hand.event('pointermove', ${x}, ${y + 8}, 1);`);
  await sleep(120);
  for (let step = 1; step <= 4; step += 1) {
    await run(`hand.event('pointermove', ${x}, ${y + ((down - y) * step) / 4}, 1);`);
    await sleep(40);
  }
  await sleep(100);
  assert.ok((await app.evaluate(aside)).includes("controls"), "the microphone steps aside");
  await picture("aside");
  await run(`hand.event('pointerup', ${x}, ${down}, 0);`);
  await sleep(100);
  assert.deepEqual(await app.evaluate(aside), []);

  // In a small window nothing lies on anything else, in any state of the button.
  const LAID = ["#mic", "#stop", ".plandl-zoom", ".plandl-north", ".plandl-bar-views", ".plandl-tools", ".captions", ".title", ".glass:last-child"];
  for (const [width, height] of [[820, 560], [1280, 840]]) {
    await app.size(width, height);
    await until(`innerWidth === ${width}`, 3000);
    await run("skyplandl.store.begin(); document.getElementById('stop').hidden = false; skyplandl.captions.person({}, 'a kitchen on the left of the living room with a table for six people and a window to the garden', performance.now()); skyplandl.captions.voice('Which one do you mean?', performance.now());");
    await sleep(500);
    await run("document.getElementById('stop').hidden = false;");
    const boxes = await app.evaluate(`${JSON.stringify(LAID)}.map((one) => { const box = document.querySelector(one).getBoundingClientRect(); return [one, box.left, box.top, box.right, box.bottom]; }).filter(([, left, , right]) => right > left)`);
    for (const [index, [name, left, top, right, bottom]] of boxes.entries()) {
      assert.ok(left >= 0 && top >= 0 && right <= width && bottom <= height, `${name} is in the window of ${width}`);
      for (const [other, l, t, r, b] of boxes.slice(index + 1)) assert.ok(right <= l || r <= left || bottom <= t || b <= top, `${name} and ${other} apart in ${width} by ${height}`);
    }
    await picture(`small-${width}`);
  }
  assert.deepEqual(await app.problems(), []);
  assert.deepEqual(server.seen.problems, []);
  console.log("Over the plan: a first run without a key or a microphone says what to do, the words come and go, Space and Esc work, and what is dragged is never covered.");
} catch (error) {
  console.error(await app.evaluate("JSON.stringify({ voice: { ...document.documentElement.dataset }, status: document.getElementById('status').textContent, captions: skyplandl.captions.now(performance.now(), false), deeds: skyplandl.deeds }, null, 1)").catch(String));
  throw error;
} finally {
  await app.close();
  server.close();
}
