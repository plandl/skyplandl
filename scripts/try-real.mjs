// Talks to the real models with recorded speech in the microphone's place, and measures how soon the plan changes.
// THIS COSTS MONEY, about $0.40 a run, with the key kept in the Keychain. It stops at the limit given:
//   node scripts/try-real.mjs --limit=1
// Synthetic speech in a quiet room: a person at a microphone is another test. macOS only (`say`).
// The recording, pictures and log go to release/real, which git ignores.

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { launch, sleep } from "./drive.mjs";

const option = (name) => process.argv.find((argument) => argument.startsWith(`--${name}=`))?.split("=")[1];
const limit = Number(option("limit"));
if (!(limit > 0)) throw new Error("Say how many dollars it may cost at most: --limit=1");
const folder = resolve(option("out") ?? "release/real");
const says = [
  "I'd like a small house. Start with a living room, five and a half metres by four, with a big window, and a sofa and a TV.",
  "To the right of it I want a kitchen, three metres wide, open to the living room.",
  "Behind them both a hall with the front door, and behind the hall a bedroom with a double bed and a bathroom with a shower.",
  "Make the kitchen a bit bigger.",
  "Move the sofa to the other wall.",
  "Show me in 3D.",
  "Go to the living room.",
  "Put an armchair in here, by the window.",
  "Walk to the kitchen.",
  "Back to the plan.",
  "Undo that armchair."
];
const PAUSE = 5000;

mkdirSync(folder, { recursive: true });
const wav = join(folder, "speech.wav");
execFileSync("say", ["-r", "170", "-o", wav, "--data-format=LEI16@48000", `[[slnc 2500]] ${says.join(` [[slnc ${PAUSE}]] `)} [[slnc 60000]]`]);
const app = await launch(
  ["--disable-features=AudioServiceSandbox", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${wav}%noloop`, "--autoplay-policy=no-user-gesture-required"],
  { app: process.env.SKYPLANDL_APP }
);
const state = `({
  cost: Number(document.getElementById('cost').textContent.slice(1)) || 0,
  status: document.getElementById('status').textContent,
  view: skyplandl.director.describe(),
  rooms: skyplandl.store.plan?.rooms.map(({ name }) => name) ?? [],
  said: skyplandl.transcript.lines.filter(({ speaker }) => speaker === 'person').map(({ text }) => text).join(' ')
})`;
try {
  await app.evaluate("document.getElementById('begin').click()");
  // Long enough to answer macOS, which may ask whether this build may use the key.
  await app.until("['listening', 'off'].includes(document.body.dataset.voice) && document.getElementById('status').textContent !== 'The microphone is off'", 90_000);
  const start = Date.now();
  let shots = 0;
  while (Date.now() - start < 150_000) {
    await sleep(3000);
    const now = await app.evaluate(state);
    writeFileSync(join(folder, `${String(shots).padStart(2, "0")}.png`), await app.picture());
    shots += 1;
    if (now.cost >= limit) {
      console.log(`Stopped at the limit: $${now.cost}`);
      break;
    }
    if (/undo that armchair\W*$/i.test(now.said)) {
      await sleep(7000);
      break;
    }
    if ((await app.evaluate("document.body.dataset.voice")) !== "listening") {
      console.log(now.status);
      break;
    }
  }
  const log = await app.evaluate(`({
    steps: skyplandl.latency.steps, lines: skyplandl.transcript.lines, deeds: skyplandl.deeds, plan: skyplandl.store.json,
    warnings: skyplandl.store.plan?.diagnostics.map(({ code, message }) => code + ': ' + message)
  })`);
  writeFileSync(join(folder, "log.json"), JSON.stringify(log, null, 1));
  console.log(JSON.stringify(await app.evaluate(state), null, 1));
  for (const { words, first, last, whileSpeaking } of log.steps) {
    console.log(`${String(Math.round(first)).padStart(6)} ms, all by ${Math.round(last)} ms${whileSpeaking ? ", still speaking" : ""}: ${words}`);
  }
  for (const { text, failed } of log.deeds) console.log(`${failed ? "FAILED " : ""}${text}`);
  for (const { speaker, text } of log.lines) if (speaker === "voice") console.log(`Voice: ${text.trim()}`);
  await app.evaluate("skyplandl.voice.stop()");
  await sleep(1800);
  console.log(`Cost: ${await app.evaluate("document.getElementById('cost').textContent")}`);
} finally {
  await app.close();
}
