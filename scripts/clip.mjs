// Records the demo as the README's clip, docs/demo.webp. Needs ffmpeg and img2webp.
//   npm run build:drive && node scripts/clip.mjs

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launch, sleep } from "./drive.mjs";

const RATE = 4;
const folder = mkdtempSync(join(tmpdir(), "skyplandl-clip-"));
const app = await launch(["--demo=1.6"]);
const frames = [];
try {
  const start = Date.now();
  while ((await app.evaluate("document.documentElement.dataset.demo ?? ''")) !== "ended" && Date.now() - start < 90_000) {
    frames.push({ at: Date.now() - start, data: await app.picture() });
    await sleep(Math.max(0, frames.length * (1000 / RATE) - (Date.now() - start)));
  }
} finally {
  await app.close();
}
const files = frames.flatMap(({ at, data }, index) => {
  const file = join(folder, `${String(index).padStart(4, "0")}.big.png`);
  writeFileSync(file, data);
  const small = file.replace(".big.png", ".png");
  execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-i", file, "-vf", "scale=900:-2:flags=lanczos", small]);
  return ["-d", String((frames[index + 1]?.at ?? at + 2500) - at), small];
});
execFileSync("img2webp", ["-loop", "0", "-lossy", "-q", "55", "-m", "4", ...files, "-o", "docs/demo.webp"], { stdio: "ignore" });
rmSync(folder, { recursive: true, force: true });
console.log(`${frames.length} frames`);
