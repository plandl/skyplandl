// Runs the app, built with the feature "drive", and talks to its window. The app connects here (src-tauri/src/drive.rs), since WebKit has no debugging port.
//   npm run build:drive

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocketServer } from "ws";

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const APP = "src-tauri/target/debug/skyplandl";

export async function launch(flags = [], { app = process.env.SKYPLANDL_APP ?? APP, data = undefined } = {}) {
  const folder = data ?? mkdtempSync(join(tmpdir(), "skyplandl-"));
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise((done) => server.once("listening", done));
  const connected = new Promise((done) => server.once("connection", done));
  const child = spawn(app, flags, { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SKYPLANDL_DRIVE: String(server.address().port), SKYPLANDL_DATA: folder } });
  // A script that fails must not leave the app open, listening and costing.
  process.once("exit", () => child.kill());
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (piece) => { output += piece; });
  const gone = new Promise((done) => child.once("exit", done));
  const socket = await Promise.race([connected, gone.then(() => undefined), sleep(15_000)]);
  if (!socket) throw new Error(`The app did not start.\n${output}`);

  const waiting = new Map();
  let count = 0;
  socket.on("message", (text) => {
    const { id, answer } = JSON.parse(String(text));
    waiting.get(id)?.(answer);
    waiting.delete(id);
  });
  const ask = (message) =>
    new Promise((done, fail) => {
      count += 1;
      waiting.set(count, done);
      void gone.then(() => fail(new Error(`The app ended.\n${output}`)));
      socket.send(JSON.stringify({ id: count, ...message }));
    });
  /** The value of an expression; it may not be a promise. */
  const evaluate = async (expression) => {
    const js = `(() => { try { return JSON.stringify({ value: (${expression}) }); } catch (error) { return JSON.stringify({ error: String(error) }); } })()`;
    const answer = await ask({ js });
    if (answer === "") throw new Error(`No answer to ${expression}`);
    const { value, error } = JSON.parse(JSON.parse(answer));
    if (error) throw new Error(`${error}\n  in ${expression.slice(0, 200)}`);
    return value;
  };
  const until = async (expression, limit = 30_000) => {
    const end = Date.now() + limit;
    let last;
    while (Date.now() < end) {
      const value = await evaluate(expression).catch((error) => { last = error; });
      if (value) return value;
      await sleep(50);
    }
    throw new Error(`Waited ${limit} ms for ${expression}\n${last ?? ""}\nStatus: ${await evaluate("document.getElementById('status')?.textContent ?? document.location.href").catch(String)}\n${output}`);
  };
  await until("document.readyState === 'complete'", 10_000);
  await evaluate("(window.problems = [], addEventListener('error', ({ message }) => { if (!message.startsWith('ResizeObserver loop')) problems.push(message); }), addEventListener('unhandledrejection', (event) => problems.push(String(event.reason))), true)");
  await until("window.skyplandl !== undefined", 10_000);
  return {
    pid: child.pid,
    evaluate,
    until,
    problems: () => evaluate("window.problems"),
    get output() { return output; },
    size: (width, height) => ask({ size: [width, height] }),
    picture: async () => Buffer.from(await ask({}), "base64"),
    /** Takes the window off the screen; its page runs on. */
    hide: () => ask({ hide: true }),
    async close() {
      // The app ends when the test is gone.
      socket.close();
      server.close();
      await Promise.race([gone, sleep(2000)]);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      if (!data) rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
    }
  };
}
