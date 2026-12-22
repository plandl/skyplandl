// The Electron version: tries the voice's whole way with recorded speech in the microphone's place and a stand-in for OpenRouter on this
// computer (stand-in.mjs): no key, no cost. macOS only: its `say` command speaks the sentences.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEMO } from "../src/demo/script.ts";
import { launch, sleep } from "./electron-drive.mjs";
import { standIn } from "./stand-in.mjs";

const turns = [DEMO[0], DEMO[1], { ...DEMO[5] }];
const folder = mkdtempSync(join(tmpdir(), "skyplandl-voice-"));
const wav = join(folder, "speech.wav");
execFileSync("say", ["-r", "175", "-o", wav, "--data-format=LEI16@48000", `[[slnc 1500]] ${turns.map(({ says }) => says).join(" [[slnc 3500]] ")} [[slnc 60000]]`]);

const server = await standIn(turns);
process.env.SKYPLANDL_STAND_IN = server.url;
// Chromium's audio process may not read files; for this recording it has to.
const app = await launch(["--disable-features=AudioServiceSandbox", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${wav}%noloop`, "--autoplay-policy=no-user-gesture-required"]);
try {
  await app.evaluate("document.getElementById('begin').click()");
  await app.until("document.body.dataset.voice === 'listening'", 10_000);
  await app.until("skyplandl.transcript.lines.length > 0", 8000);
  await app.until("skyplandl.director.describe().startsWith('the 3D model')", 40_000);
  await sleep(1500);
  const { rooms, steps, lines } = await app.evaluate(`({
    rooms: skyplandl.store.plan.rooms.map(({ name }) => name),
    steps: skyplandl.latency.steps,
    lines: skyplandl.transcript.lines.map(({ speaker }) => speaker)
  })`);
  assert.deepEqual(rooms, ["Living", "Kitchen", "Hall"]);
  assert.ok(steps.filter(({ whileSpeaking }) => whileSpeaking).length >= 3, "the plan grew while the person spoke");
  assert.ok(lines.includes("voice"));
  await app.evaluate("document.getElementById('mic').click()");
  await app.until("document.body.dataset.voice === 'muted'");
  await sleep(300);
  const { heardMs } = server.seen;
  await sleep(500);
  assert.equal(server.seen.heardMs, heardMs, "nothing is sent while muted");
  assert.ok(server.seen.told.length >= 1, "the voice was told what was done, once it was quiet");
  assert.ok(server.seen.told.every((line) => /^(SAY|TELL): /.test(line)));
  assert.deepEqual(server.seen.problems, []);
  assert.deepEqual(app.problems, []);
  console.log(`The voice's way works with a stand-in: ${server.seen.sentences} sentences, ${Math.round(heardMs / 1000)} s of sound sent, ${server.seen.requests} requests.`);
  for (const { words, first, whileSpeaking } of steps) console.log(`  ${String(Math.round(first)).padStart(5)} ms${whileSpeaking ? ", still speaking" : ""}: ${words}`);
} catch (error) {
  console.error(JSON.stringify({ heard: server.seen, lines: await app.evaluate("skyplandl.transcript.lines"), rooms: await app.evaluate("skyplandl.store.plan?.rooms.length") }, null, 1));
  throw error;
} finally {
  await app.close();
  server.close();
  rmSync(folder, { recursive: true, force: true });
}
