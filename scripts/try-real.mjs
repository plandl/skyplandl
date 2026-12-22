// With the Electron version, which can be given a recording for a microphone: talks to the real models with recorded speech in the microphone's place, and measures how soon the plan changes.
// THIS COSTS MONEY, about $0.10 a run, with the key kept in the Keychain. It stops at the limit given:
//   node scripts/try-real.mjs --limit=1
// Synthetic speech in a quiet room: a person at a microphone is another test. macOS only (`say`).
// The recording, pictures and log go to release/real, which git ignores.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { launch, sleep } from "./electron-drive.mjs";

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
/** Between sentences, seconds. */
const PAUSE = 3.5;
/** Before the first: people press the button and talk, before it has connected. */
const FIRST = 0.6;
const RATE = 48_000;
const LOUD = 600;

mkdirSync(folder, { recursive: true });
// Each sentence by itself, so that it is known when it ends in the recording.
const silence = (seconds) => Buffer.alloc(Math.round(seconds * RATE) * 2);
const pieces = [silence(FIRST)];
const ends = [];
let length = FIRST;
for (const [index, text] of says.entries()) {
  const file = join(folder, `say-${index}.wav`);
  execFileSync("say", ["-r", "170", "-o", file, "--data-format=LEI16@48000", text]);
  const bytes = readFileSync(file);
  const sound = bytes.subarray(bytes.indexOf("data") + 8);
  const samples = new Int16Array(sound.buffer.slice(sound.byteOffset, sound.byteOffset + (sound.length & ~1)));
  const from = samples.findIndex((sample) => Math.abs(sample) > LOUD);
  const to = samples.findLastIndex((sample) => Math.abs(sample) > LOUD);
  ends.push({ from: length, to: length + (to - from) / RATE });
  length += (to - from) / RATE + PAUSE;
  pieces.push(Buffer.from(samples.slice(from, to).buffer), silence(PAUSE));
}
pieces.push(silence(60));
const data = Buffer.concat(pieces);
const head = Buffer.alloc(44);
head.write("RIFF"); head.writeUInt32LE(36 + data.length, 4); head.write("WAVEfmt ", 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
head.writeUInt32LE(RATE, 24); head.writeUInt32LE(RATE * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write("data", 36); head.writeUInt32LE(data.length, 40);
const wav = join(folder, "speech.wav");
writeFileSync(wav, Buffer.concat([head, data]));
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
  // The moment the microphone first hears speech puts the recording on the window's clock.
  await app.evaluate("(() => { const { host } = skyplandl.voice; const { onLevel } = host; host.onLevel = (level) => { if (level > 0.01) window.firstLoud ??= performance.now(); onLevel(level); }; })()");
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
    firstLoud: window.firstLoud, calls: skyplandl.calls,
    steps: skyplandl.latency.steps, lines: skyplandl.transcript.lines, deeds: skyplandl.deeds, plan: skyplandl.store.json,
    warnings: skyplandl.store.plan?.diagnostics.map(({ code, message }) => code + ': ' + message)
  })`);
  writeFileSync(join(folder, "log.json"), JSON.stringify(log, null, 1));
  console.log(JSON.stringify(await app.evaluate(state), null, 1));
  const zero = log.firstLoud - FIRST * 1000;
  console.log("From the end of each sentence, as spoken, to the first thing done after it began, and to the last:");
  for (const [index, { from, to }] of ends.entries()) {
    const until = zero + (ends[index + 1]?.from ?? Infinity) * 1000;
    const when = [...log.steps.map(({ at }) => at), ...log.deeds.map(({ at }) => at)].filter((at) => at > zero + from * 1000 && at < until).sort((a, b) => a - b);
    console.log(when.length > 0 ? `${String(Math.round(when[0] - zero - to * 1000)).padStart(6)} ms ${String(Math.round(when.at(-1) - zero - to * 1000)).padStart(6)} ms: ${says[index]}` : `     nothing: ${says[index]}`);
  }
  console.log("From the words as heard to the change:");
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
