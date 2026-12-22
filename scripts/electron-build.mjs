// Bundles the Electron version into dist/: the main process, the preload script and the window's page.

import { cpSync, mkdirSync, rmSync } from "node:fs";
import { build } from "esbuild";

const minify = process.argv.includes("--minify");
rmSync("dist", { recursive: true, force: true });
mkdirSync("dist/renderer", { recursive: true });

await Promise.all([
  build({
    entryPoints: { main: "src/main/main.ts", preload: "src/main/preload.ts" },
    outdir: "dist",
    outExtension: { ".js": ".cjs" },
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    external: ["electron", "@napi-rs/keyring"],
    minify
  }),
  build({
    entryPoints: { app: "src/renderer/app.ts", microphone: "src/voice/microphone.worklet.ts", style: "src/renderer/style.css" },
    outdir: "dist/renderer",
    bundle: true,
    // three.js and the 3D view come in a chunk of their own, the first time 3D is shown.
    splitting: true,
    format: "esm",
    target: "chrome130",
    minify
  })
]);
cpSync("src/renderer/index.html", "dist/renderer/index.html");
