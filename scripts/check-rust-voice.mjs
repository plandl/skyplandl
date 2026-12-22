// The Rust version: tries the voice's whole way with recorded speech in the microphone's place and a stand-in for OpenRouter on this
// computer (stand-in.mjs): no key, no cost. macOS only: its `say` command speaks the sentences.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEMO } from "../src/demo/script.ts";
import { standIn } from "./stand-in.mjs";
import { launch, sleep } from "./tauri-drive.mjs";

const turns = [DEMO[0], DEMO[1], { ...DEMO[5] }];
const folder = mkdtempSync(join(tmpdir(), "skyplandl-voice-"));
const wav = join(folder, "speech.wav");
execFileSync("say", ["-r", "175", "-o", wav, "--data-format=LEI16@24000", `[[slnc 1500]] ${turns.map(({ says }) => says).join(" [[slnc 3500]] ")} [[slnc 2000]]`]);

const server = await standIn(turns);
process.env.SKYPLANDL_STAND_IN = server.url;
// `say` pads the header, so the sound begins after its "data" and length.
const file = readFileSync(wav);
const sound = file.subarray(file.indexOf("data") + 8);
const app = await launch();
// WebKit has no recorded microphone: the page's own is replaced by one that plays the recording once it is opened. The
// real one, and macOS's question about it, are left for a person to try.
const microphone = `(() => {
  const bytes = Uint8Array.from(atob("${sound.toString("base64")}"), (one) => one.charCodeAt(0));
  const samples = new Int16Array(bytes.buffer, 0, bytes.length >> 1);
  navigator.mediaDevices.getUserMedia = async () => {
    const context = new AudioContext({ sampleRate: 24000 });
    const buffer = context.createBuffer(1, samples.length, 24000);
    const channel = buffer.getChannelData(0);
    for (let index = 0; index < samples.length; index += 1) channel[index] = samples[index] / 32768;
    const source = context.createBufferSource();
    source.buffer = buffer;
    const out = context.createMediaStreamDestination();
    source.connect(out);
    source.start();
    return out.stream;
  };
  localStorage.setItem("microphone-allowed", "yes");
  return true;
})()`;
try {
  await app.evaluate(microphone);
  await app.evaluate("document.getElementById('mic').click()");
  await app.until("document.documentElement.dataset.voice === 'listening'", 10_000);
  await app.until("skyplandl.transcript.lines.length > 0", 8000);
  await app.until("skyplandl.director.describe().startsWith('the 3D model')", 40_000);
  await sleep(1500);
  const { rooms, steps, lines } = await app.evaluate(`({
    rooms: skyplandl.rooms(),
    steps: skyplandl.latency.steps,
    lines: skyplandl.transcript.lines.map(({ speaker }) => speaker)
  })`);
  assert.deepEqual(rooms, ["Living", "Kitchen", "Hall"]);
  assert.ok(steps.filter(({ whileSpeaking }) => whileSpeaking).length >= 3, "the plan grew while the person spoke");
  assert.ok(lines.includes("voice"));
  await app.evaluate("document.getElementById('mic').click()");
  await app.until("document.documentElement.dataset.voice === 'muted'");
  await sleep(300);
  const { heardMs } = server.seen;
  await sleep(500);
  assert.equal(server.seen.heardMs, heardMs, "nothing is sent while muted");
  assert.ok(server.seen.told.length >= 1, "the voice was told what was done, once it was quiet");
  assert.ok(server.seen.told.every((line) => /^(SAY|TELL): /.test(line)));
  assert.deepEqual(server.seen.problems, []);
  assert.deepEqual(await app.problems(), []);
  console.log(`The voice's way works in the Rust version with a stand-in: ${server.seen.sentences} sentences, ${Math.round(heardMs / 1000)} s of sound sent, ${server.seen.requests} requests.`);
  for (const { words, first, whileSpeaking } of steps) console.log(`  ${String(Math.round(first)).padStart(5)} ms${whileSpeaking ? ", still speaking" : ""}: ${words}`);
} catch (error) {
  console.error(JSON.stringify({ heard: server.seen, lines: await app.evaluate("skyplandl.transcript.lines"), rooms: await app.evaluate("skyplandl.rooms().length") }, null, 1));
  throw error;
} finally {
  await app.close();
  server.close();
  rmSync(folder, { recursive: true, force: true });
}
