// The main process: the window, the key, the files, and everything that touches the network.

import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { app, BrowserWindow, dialog, ipcMain, net, protocol, session, systemPreferences } from "electron";
import type { FileResult, KeyState, LiveCommand, MenuCommand } from "../shared/api.ts";
import type { ModelRequest } from "../shared/model.ts";
import { askModel } from "./builder-model.ts";
import { OFFLINE, requestProblem } from "./errors.ts";
import { openPlan, readPlan, savePlan } from "./files.ts";
import { forgetKey, storeKey } from "./keychain.ts";
import { connectVoice, LiveSession } from "./live.ts";
import { setMenu } from "./menu.ts";
import { currentKey, EFFORT, SERVER } from "./server.ts";

const SCHEME = "skyplandl";
const HOME = `${SCHEME}://app/index.html`;
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" };
/** Nothing in the window may load or call anything outside the app. */
const POLICY =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' blob: data:; worker-src 'self' blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const demo = process.argv.find((argument) => /^--demo(=[\d.]+)?$/.test(argument));

protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

let window: BrowserWindow | undefined;
let live: LiveSession | undefined;
let unsaved = false;
/** A file asked for before the window was ready. */
let waiting: string | undefined;
const asks = new Map<number, AbortController>();
const conversation = randomUUID();

const send = (channel: string, ...values: unknown[]): void => {
  if (window && !window.isDestroyed()) window.webContents.send(channel, ...values);
};

function serve(): void {
  const root = join(__dirname, "renderer");
  protocol.handle(SCHEME, async (request) => {
    const { pathname } = new URL(request.url);
    const path = normalize(join(root, decodeURIComponent(pathname)));
    if (!path.startsWith(root)) return new Response("Not found", { status: 404 });
    try {
      return new Response(new Uint8Array(await readFile(path)), {
        headers: { "Content-Type": TYPES[extname(path)] ?? "application/octet-stream", "Content-Security-Policy": POLICY, "X-Content-Type-Options": "nosniff" }
      });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });
}

function guard(): void {
  // The microphone, for this app's own page; nothing else.
  session.defaultSession.setPermissionRequestHandler((contents, permission, answer, details) => {
    const audio = permission === "media" && "mediaTypes" in details && details.mediaTypes?.every((type) => type === "audio") === true;
    answer(contents.getURL().startsWith(`${SCHEME}://app/`) && (audio || permission === "fullscreen"));
  });
  session.defaultSession.setPermissionCheckHandler((_, permission, origin) => (permission === "media" || permission === "fullscreen") && origin.startsWith(`${SCHEME}://app`));
}

function createWindow(): void {
  window = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 760,
    minHeight: 560,
    title: "SkyPlanDL",
    backgroundColor: "#f6f7f9",
    ...(process.platform === "darwin" ? { titleBarStyle: "hiddenInset" as const } : {}),
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // The plan goes on changing, and the voice speaking, behind other windows.
      backgroundThrottling: false,
      additionalArguments: demo ? [`--sky-demo=${demo.split("=")[1] ?? 1}`] : []
    }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.on("did-finish-load", () => {
    if (waiting) void readPlan(waiting).then((file) => send("files:opened", file));
    waiting = undefined;
  });
  window.on("close", (event) => {
    if (!unsaved || !window) return;
    const answer = dialog.showMessageBoxSync(window, {
      type: "warning",
      message: "The plan has changes that are not saved.",
      detail: "Closing the window loses them.",
      buttons: ["Keep Open", "Close Without Saving"],
      defaultId: 0,
      cancelId: 0
    });
    if (answer === 0) event.preventDefault();
  });
  window.on("closed", () => {
    live?.command({ type: "close" });
    live = undefined;
    for (const ask of asks.values()) ask.abort();
    unsaved = false;
    window = undefined;
  });
  void window.loadURL(HOME);
}

async function keyState(): Promise<KeyState> {
  return { stored: (await currentKey()) !== undefined };
}

/** Asks OpenRouter about the key; free. A problem, or undefined when it is good. */
async function checkKey(key: string): Promise<string | undefined> {
  try {
    const response = await net.fetch(`${SERVER}/api/v1/key`, { headers: { Authorization: `Bearer ${key}` }, credentials: "omit" });
    return response.ok ? undefined : requestProblem(response.status);
  } catch {
    return OFFLINE;
  }
}

function listen(): void {
  ipcMain.handle("key:state", keyState);
  ipcMain.handle("key:set", async (_, value: unknown): Promise<KeyState> => {
    const key = String(value).trim();
    if (!/^sk-or-[\w-]{20,}$/.test(key)) return { ...(await keyState()), problem: 'That is not an OpenRouter key: they begin with "sk-or-".' };
    const problem = await checkKey(key);
    if (problem && problem !== OFFLINE) return { ...(await keyState()), problem };
    await storeKey(key);
    return { stored: true, ...(problem ? { problem } : {}) };
  });
  ipcMain.handle("key:forget", async (): Promise<KeyState> => {
    await forgetKey();
    return { stored: false };
  });

  ipcMain.handle("model:ask", async (_, id: number, request: ModelRequest) => {
    const key = await currentKey();
    if (!key) throw new Error("There is no API key yet.");
    const controller = new AbortController();
    asks.set(id, controller);
    try {
      await askModel({ messages: request.messages, tools: request.tools }, (event) => send("model:event", id, event), { key, session: conversation, signal: controller.signal, server: SERVER, effort: EFFORT });
      send("model:event", id, { type: "end" });
    } finally {
      asks.delete(id);
    }
  });
  ipcMain.on("model:stop", (_, id: number) => asks.get(id)?.abort());

  ipcMain.handle("live:start", async () => {
    const key = await currentKey();
    if (!key) throw new Error("There is no API key yet.");
    // With a recording in the microphone's place (scripts/check-voice.mjs) there is nothing to allow.
    if (process.platform === "darwin" && !app.commandLine.hasSwitch("use-file-for-fake-audio-capture") && !(await systemPreferences.askForMediaAccess("microphone"))) {
      throw new Error("SkyPlanDL may not use the microphone. Allow it in System Settings, Privacy & Security, Microphone.");
    }
    live?.command({ type: "close" });
    const session: LiveSession = new LiveSession(connectVoice(key, SERVER), (event) => {
      // A session that was replaced says no more.
      if (live !== session) return;
      if (event.type === "closed") live = undefined;
      send("live:event", event);
    });
    live = session;
  });
  ipcMain.on("live:audio", (_, pcm: ArrayBuffer | Uint8Array) => live?.audio(pcm instanceof ArrayBuffer ? pcm : (new Uint8Array(pcm).buffer as ArrayBuffer)));
  ipcMain.on("live:send", (_, command: LiveCommand) => live?.command(command));

  ipcMain.handle("files:open", (): Promise<FileResult> | FileResult => (window ? openPlan(window) : {}));
  ipcMain.handle("files:save", (_, text: string, path: string | undefined, name: string): Promise<FileResult> | FileResult => (window ? savePlan(window, text, path, name) : {}));
  ipcMain.on("window:document", (_, title: string, changed: boolean) => {
    unsaved = changed;
    window?.setTitle(title);
    if (process.platform === "darwin") window?.setDocumentEdited(changed);
  });
}

app.on("open-file", (event, path) => {
  event.preventDefault();
  if (window && !window.webContents.isLoading()) void readPlan(path).then((file) => send("files:opened", file));
  else waiting = path;
});

void app.whenReady().then(() => {
  serve();
  guard();
  listen();
  setMenu((command: MenuCommand) => send("menu", command), !app.isPackaged);
  createWindow();
  app.on("activate", () => {
    if (!window) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin" || demo) app.quit();
});
