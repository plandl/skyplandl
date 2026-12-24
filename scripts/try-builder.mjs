// Tries the real builder model without the voice: the sentences come word by word, as fast as people speak, where a
// voice's transcript would come. THIS COSTS MONEY, about $0.15 a run, with the key kept in the Keychain:
//   npm run build:drive && node scripts/try-builder.mjs --limit=0.5
// Pictures and a log go to release/builder, which git ignores.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, sleep } from "./drive.mjs";

const limit = Number(process.argv.find((argument) => argument.startsWith("--limit="))?.split("=")[1]);
if (!(limit > 0)) throw new Error("Say how many dollars it may cost at most: --limit=0.5");
const folder = process.argv.find((argument) => argument.startsWith("--out="))?.slice("--out=".length) ?? "release/builder";
mkdirSync(folder, { recursive: true });
const says = [
  "I'd like a small house. Start with a living room, five and a half metres by four, with a big window, and a sofa and a TV.",
  "To the right of it I want a kitchen, three metres wide, open to the living room.",
  "Behind them both a hall with the front door, and behind the hall a bedroom with a double bed and a bathroom with a shower.",
  "Make the kitchen a bit bigger.",
  "Move the sofa to the other wall.",
  "Show me in 3D.",
  "Go to the living room.",
  "Put an armchair in here, by the window.",
  "Back to the plan.",
  "Undo that armchair."
];
const app = await launch();
try {
  for (const [index, text] of says.entries()) {
    await app.evaluate(`(window.said = false, (async () => {
      for (const word of ${JSON.stringify(text.split(" "))}) {
        skyplandl.transcript.add("person", " " + word, performance.now());
        await new Promise((done) => setTimeout(done, 340));
      }
      window.said = true;
    })(), true)`);
    await app.until("window.said", 40_000);
    await app.until("skyplandl.builder.settled", 40_000);
    await sleep(900);
    writeFileSync(join(folder, `${index}.png`), await app.picture());
    const { cost, problem } = await app.evaluate("({ cost: Number(document.getElementById('cost').textContent.slice(1)) || 0, problem: document.querySelector('#status.problem')?.textContent })");
    if (cost >= limit || problem) { console.log(`Stopped: $${cost}${problem ? `, ${problem}` : ""}`); break; }
  }
  const log = await app.evaluate(`({
    steps: skyplandl.latency.steps, deeds: skyplandl.deeds, lines: skyplandl.transcript.lines, plan: skyplandl.store.json,
    problems: skyplandl.store.plan?.diagnostics.map(({ severity, code, message }) => severity + ' ' + code + ': ' + message),
    calls: skyplandl.calls,
    cost: document.getElementById('cost').textContent
  })`);
  writeFileSync(join(folder, "log.json"), JSON.stringify(log, null, 1));
  for (const { words, first, last, changes, whileSpeaking } of log.steps) console.log(`${String(Math.round(first)).padStart(6)} ms, ${changes} by ${Math.round(last)} ms${whileSpeaking ? ", still speaking" : ""}: ${words}`);
  for (const { text, failed } of log.deeds) console.log(`${failed ? "FAILED " : "- "}${text}`);
  for (const { speaker, text } of log.lines) if (speaker === "voice") console.log(`Says: ${text}`);
  console.log(log.problems?.join("\n"));
  console.log(JSON.stringify(log.plan));
  console.log(`Cost: ${log.cost}`);
} finally {
  await app.close();
}
