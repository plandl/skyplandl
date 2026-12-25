// The app keeps its pace while nobody looks at it: the plan goes on changing, and the voice speaking, behind other
// windows. macOS and WebKit slow what they take for idle (keep_awake in src-tauri/src/main.rs): a page's timers then
// run once a second. When they do so to a window that is covered or still is theirs to choose, half a minute or more
// after its last change; for a window taken off the screen WebKit does it at once, by the same rule, so that is what is
// measured. There a sleep of 50 ms may last 150: such a page's timers are gathered a little even so.
//   npm run build:drive && npm run check:awake

import assert from "node:assert/strict";
import { launch, sleep } from "./drive.mjs";

if (process.platform !== "darwin") {
  console.log("Only macOS slows the app so: nothing to check here.");
  process.exit();
}
const HIDDEN = 50_000;
const LONG = 250;
const app = await launch();
/** How long a sleep of 50 ms lasts: the usual, and the longest of them all but a few. */
const pace = () => app.evaluate("(() => { const all = took.splice(0).sort((a, b) => a - b); return { sleeps: all.length, usual: Math.round(all[all.length >> 1]), long: Math.round(all[Math.floor(all.length * 0.95)]) }; })()");
try {
  await app.evaluate("(window.took = [], (function next(from) { setTimeout(() => { const now = performance.now(); took.push(now - from); next(now); }, 50); })(performance.now()), true)");
  await sleep(3000);
  const seen = await pace();
  await app.hide();
  await app.until("document.visibilityState === 'hidden'", 5000);
  await pace();
  const slow = [];
  let longest = 0;
  for (let waited = 0; waited < HIDDEN; waited += 5000) {
    await sleep(5000);
    const hidden = await pace();
    longest = Math.max(longest, hidden.usual);
    if (hidden.sleeps < 5000 / LONG || hidden.long > LONG) slow.push({ after: waited + 5000, ...hidden });
  }
  assert.deepEqual(slow, [], `on the screen: ${JSON.stringify(seen)}`);
  assert.deepEqual(await app.problems(), []);
  console.log(`The app keeps its pace unseen for ${HIDDEN / 1000} seconds: a sleep of 50 ms lasts ${longest} ms at most as a rule, and ${seen.usual} ms on the screen.`);
} finally {
  await app.close();
}
