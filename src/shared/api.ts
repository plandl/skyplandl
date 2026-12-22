// What the window can ask of the main process (src/main/preload.ts puts it on `window.sky`). The API key never comes
// this way: the window can set it, forget it and learn whether there is one, not read it. The main process alone
// connects to the network, and only to OpenRouter.

import type { ModelEvent, ModelRequest } from "./model.ts";

/** What GPT-Live tells, for the window: its protocol stays in src/main/live.ts. */
export type LiveEvent =
  | { type: "started" }
  | { type: "audio"; pcm: ArrayBuffer }
  | { type: "words"; speaker: "person" | "voice"; text: string; startMs?: number; endMs?: number }
  | { type: "delegated"; id: string }
  | { type: "seconds"; seconds: number }
  | { type: "closed"; reason: string; again: boolean };

export type LiveCommand =
  | { type: "aloud" | "silent"; text: string; delegation: string | null }
  | { type: "mute"; muted: boolean }
  | { type: "close" };

export interface HistoryLine {
  speaker: "person" | "voice";
  text: string;
}

export interface KeyState {
  stored: boolean;
  /** What a check of the key said, when it was just set. */
  problem?: string;
}

export interface FileResult {
  path?: string;
  text?: string;
  problem?: string;
}

export type MenuCommand = "new" | "open" | "save" | "save-as" | "undo" | "redo" | "mute" | "stop" | "key" | "demo";

export interface SkyApi {
  /** Started with --demo: play the script, use no microphone and no network. */
  readonly demo: boolean;
  /** Started with --demo=<speed>. */
  readonly demoSpeed: number;
  readonly platform: string;
  key: {
    state(): Promise<KeyState>;
    set(key: string): Promise<KeyState>;
    forget(): Promise<KeyState>;
  };
  model: {
    ask(id: number, request: ModelRequest): Promise<void>;
    stop(id: number): void;
    onEvent(listener: (id: number, event: ModelEvent) => void): void;
  };
  live: {
    /** Asks for the microphone, then connects. Rejects with a message fit to show. */
    start(history: HistoryLine[]): Promise<void>;
    audio(pcm: ArrayBuffer): void;
    send(command: LiveCommand): void;
    onEvent(listener: (event: LiveEvent) => void): void;
  };
  files: {
    open(): Promise<FileResult>;
    save(text: string, path: string | undefined, name: string): Promise<FileResult>;
  };
  /** The window's title and whether it has unsaved changes. */
  setDocument(title: string, unsaved: boolean): void;
  onMenu(listener: (command: MenuCommand) => void): void;
  onOpenFile(listener: (file: FileResult) => void): void;
}
