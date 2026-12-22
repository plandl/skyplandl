// Bundles the page of the Rust version into dist/window, which `tauri build` puts into the app.

import { cpSync, mkdirSync, rmSync } from "node:fs";
import { build } from "esbuild";

rmSync("dist/window", { recursive: true, force: true });
mkdirSync("dist/window", { recursive: true });
await build({
  entryPoints: { app: "src/window/app.ts", microphone: "src/voice/microphone.worklet.ts", style: "src/window/style.css" },
  outdir: "dist/window",
  bundle: true,
  // three.js and the 3D view come in a chunk of their own, the first time 3D is shown.
  splitting: true,
  format: "esm",
  target: ["safari17.5", "chrome130"],
  minify: !process.argv.includes("--readable")
});
cpSync("src/window/index.html", "dist/window/index.html");
