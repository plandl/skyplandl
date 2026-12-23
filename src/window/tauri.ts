// The window's way to the app itself (src-tauri), with the same promises as the Electron version's preload script.

import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { FileResult, KeyState, LiveEvent, MenuCommand, SkyApi } from "../shared/api.ts";
import type { ModelEvent } from "../shared/model.ts";

declare global {
  interface Window {
    /** Set by src-tauri/src/main.rs before the page runs. */
    skyStart?: { demo: boolean; demoSpeed: number; platform: string };
  }
}

/** A model that may change the plan, from the table in src-tauri/src/models.rs. */
export interface Choice {
  id: string;
  name: string;
  maker: string;
  words: string;
  /** Dollars for an hour of steady talking, the voice included; null while it was not measured. */
  hour: number | null;
}

export interface Choices {
  chosen: string;
  models: Choice[];
  problem?: string;
}

export interface WindowApi extends Omit<SkyApi, "onMenu"> {
  onMenu(listener: (command: MenuCommand | "talk") => void): void;
  models: {
    state(): Promise<Choices>;
    choose(id: string): Promise<Choices>;
  };
  files: SkyApi["files"] & {
    /** The latest plans, with their text. */
    recent(): Promise<FileResult[]>;
    reopen(path: string): Promise<FileResult>;
  };
}

const { demo = false, demoSpeed = 1, platform = "darwin" } = window.skyStart ?? {};
const HEARD = "microphone-allowed";
const FORBIDDEN = {
  darwin: "SkyPlanDL may not use the microphone. Allow it in System Settings, Privacy & Security, Microphone.",
  win32: "SkyPlanDL may not use the microphone. Allow it in Windows' Settings, Privacy & security, Microphone, and there also for desktop apps."
}[platform] ?? "The microphone cannot be used here. You can type instead.";

const modelListeners = new Set<(id: number, event: ModelEvent) => void>();
const liveListeners = new Set<(event: LiveEvent) => void>();
let current: Channel<unknown> | undefined;

/** The first time, the system asks about the microphone. That comes before the connection, which costs from its start. */
async function askForMicrophone(): Promise<void> {
  // WebKitGTK, which shows the window on Linux, may be built without it.
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("The app cannot hear on this system yet. You can type instead.");
  if (localStorage.getItem(HEARD)) return;
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch((error: unknown) => {
    const none = error instanceof DOMException && error.name === "NotFoundError";
    throw new Error(none ? "No microphone was found." : FORBIDDEN);
  });
  for (const track of stream.getTracks()) track.stop();
  localStorage.setItem(HEARD, "yes");
}

export const sky: WindowApi = {
  demo,
  demoSpeed,
  platform,
  key: {
    state: () => invoke<KeyState>("key_state"),
    set: (key) => invoke<KeyState>("key_set", { key }),
    forget: () => invoke<KeyState>("key_forget")
  },
  model: {
    ask(id, request) {
      const onEvent = new Channel<ModelEvent>();
      onEvent.onmessage = (event) => { for (const listener of modelListeners) listener(id, event); };
      return invoke("model_ask", { id, request, onEvent });
    },
    stop: (id) => void invoke("model_stop", { id }),
    onEvent: (listener) => void modelListeners.add(listener)
  },
  models: {
    state: () => invoke<Choices>("models_state"),
    choose: (id) => invoke<Choices>("models_choose", { id })
  },
  live: {
    async start() {
      await askForMicrophone();
      const onEvent = new Channel<unknown>();
      current = onEvent;
      onEvent.onmessage = (told) => {
        // A session that was replaced says no more.
        if (current !== onEvent) return;
        const event: LiveEvent = told instanceof ArrayBuffer ? { type: "audio", pcm: told } : (told as LiveEvent);
        for (const listener of liveListeners) listener(event);
      };
      await invoke("live_start", { onEvent });
    },
    audio: (pcm) => void invoke("live_audio", pcm),
    send(command) {
      if (command.type === "close") current = undefined;
      void invoke("live_send", { command });
    },
    onEvent: (listener) => void liveListeners.add(listener)
  },
  files: {
    open: () => invoke<FileResult>("files_open"),
    save: (text, path, name) => invoke<FileResult>("files_save", { text, path, name }),
    recent: () => invoke<FileResult[]>("files_recent"),
    reopen: (path) => invoke<FileResult>("files_reopen", { path })
  },
  setDocument: (title, unsaved) => void invoke("window_document", { title, unsaved }),
  onMenu: (listener) => void listen<MenuCommand | "talk">("menu", ({ payload }) => listener(payload)),
  onOpenFile(listener) {
    void listen<FileResult>("opened", ({ payload }) => listener(payload))
      .then(() => invoke<FileResult | null>("window_ready"))
      .then((file) => { if (file) listener(file); });
  }
};
