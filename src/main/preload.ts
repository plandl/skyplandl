// The window's only way to the main process: src/shared/api.ts.

import { contextBridge, ipcRenderer } from "electron";
import type { SkyApi } from "../shared/api.ts";

const flag = process.argv.find((argument) => argument.startsWith("--sky-demo"));

const api: SkyApi = {
  demo: flag !== undefined,
  demoSpeed: Number(flag?.split("=")[1] ?? 1) || 1,
  platform: process.platform,
  key: {
    state: () => ipcRenderer.invoke("key:state"),
    set: (key) => ipcRenderer.invoke("key:set", key),
    forget: () => ipcRenderer.invoke("key:forget")
  },
  model: {
    ask: (id, request) => ipcRenderer.invoke("model:ask", id, request),
    stop: (id) => ipcRenderer.send("model:stop", id),
    onEvent: (listener) => void ipcRenderer.on("model:event", (_, id, event) => listener(id, event))
  },
  live: {
    start: (history) => ipcRenderer.invoke("live:start", history),
    audio: (pcm) => ipcRenderer.send("live:audio", pcm),
    send: (command) => ipcRenderer.send("live:send", command),
    onEvent: (listener) => void ipcRenderer.on("live:event", (_, event) => listener(event))
  },
  files: {
    open: () => ipcRenderer.invoke("files:open"),
    save: (text, path, name) => ipcRenderer.invoke("files:save", text, path, name)
  },
  setDocument: (title, unsaved) => ipcRenderer.send("window:document", title, unsaved),
  onMenu: (listener) => void ipcRenderer.on("menu", (_, command) => listener(command)),
  onOpenFile: (listener) => void ipcRenderer.on("files:opened", (_, file) => listener(file))
};

contextBridge.exposeInMainWorld("sky", api);
