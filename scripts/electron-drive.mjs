// Runs the built Electron version and talks to its window over Chromium's debugging port: for electron-check.mjs, the trials with the real models and for the pictures.

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import electron from "electron";

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const freePort = () =>
  new Promise((done) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });

export async function launch(flags = [], { app = undefined } = {}) {
  const port = await freePort();
  const data = mkdtempSync(join(tmpdir(), "skyplandl-"));
  const child = spawn(app ?? electron, [...(app ? [] : ["."]), `--remote-debugging-port=${port}`, `--user-data-dir=${data}`, ...flags], { stdio: ["ignore", "pipe", "pipe"] });
  // A script that fails must not leave the app open, listening and costing.
  process.once("exit", () => child.kill());
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (piece) => { output += piece; });

  let page;
  for (let tries = 0; !page && tries < 100; tries += 1) {
    await sleep(100);
    const pages = await fetch(`http://127.0.0.1:${port}/json`).then((response) => response.json(), () => []);
    page = pages.find((one) => one.type === "page" && one.url.startsWith("skyplandl:"));
  }
  if (!page) throw new Error(`The app did not start.\n${output}`);
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
  const waiting = new Map();
  const problems = [];
  let count = 0;
  socket.onmessage = ({ data: text }) => {
    const message = JSON.parse(text);
    if (message.id) {
      const { done, fail } = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) fail(new Error(message.error.message));
      else done(message.result);
    } else if (message.method === "Runtime.exceptionThrown") problems.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    else if (message.method === "Log.entryAdded" && message.params.entry.level === "error") problems.push(message.params.entry.text);
  };
  const call = (method, params = {}) =>
    new Promise((done, fail) => {
      count += 1;
      waiting.set(count, { done, fail });
      socket.send(JSON.stringify({ id: count, method, params }));
    });
  await call("Runtime.enable");
  await call("Log.enable");
  await call("Page.enable");

  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const until = async (expression, limit = 30_000) => {
    const end = Date.now() + limit;
    while (Date.now() < end) {
      const value = await evaluate(expression);
      if (value) return value;
      await sleep(50);
    }
    throw new Error(`Waited ${limit} ms for ${expression}\nStatus: ${await evaluate("document.getElementById('status').textContent")}\n${problems.join("\n")}\n${output}`);
  };
  await until("window.skyplandl !== undefined");
  return {
    call,
    evaluate,
    problems,
    get output() { return output; },
    until,
    async picture() {
      return Buffer.from((await call("Page.captureScreenshot", { format: "png" })).data, "base64");
    },
    async close() {
      // The plan of a test is not worth asking about: no question about unsaved changes.
      await evaluate("sky.setDocument('', false)").catch(() => {});
      socket.close();
      const gone = new Promise((done) => child.once("exit", done));
      child.kill();
      await Promise.race([gone, sleep(2000)]);
      // Only the app started here, should it still be open.
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      rmSync(data, { recursive: true, force: true, maxRetries: 5 });
    }
  };
}

export { sleep };
