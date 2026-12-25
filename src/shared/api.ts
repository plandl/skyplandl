// What the window can ask of the app itself (src-tauri), through src/window/tauri.ts. The API key never comes this way:
// the window can set it, forget it and learn whether there is one, not read it. The app itself alone connects to the
// network, and only to OpenRouter.

import type { ModelEvent, ModelRequest } from "./model.ts";

/** What the voice tells, for the window: its protocol stays in src-tauri/src/voice.rs. */
export type LiveEvent =
  | { type: "started" }
  | { type: "audio"; pcm: ArrayBuffer }
  | { type: "words"; speaker: "person" | "voice"; text: string }
  /** Someone begins to speak, or stops. */
  | { type: "speaking"; speaker: "person" | "voice"; speaks: boolean }
  | { type: "cost"; dollars: number }
  | { type: "closed"; reason: string; again: boolean };

export type LiveCommand =
  /** A line for the voice: "SAY: ..." or "TELL: ...". */
  | { type: "aloud"; text: string }
  /** No more sound comes for now. */
  | { type: "mute" }
  | { type: "close" };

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

/** A model that may change the plan, from the table in src-tauri/src/models.rs. */
export interface Choice {
  key: string;
  name: string;
  maker: string;
  words: string;
  /** About how many dollars an hour of steady talking costs, the voice included. */
  hour: number;
}

export interface Choices {
  chosen: string;
  models: Choice[];
  problem?: string;
}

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
  models: {
    state(): Promise<Choices>;
    choose(key: string): Promise<Choices>;
  };
  live: {
    /** The person has let the app use the microphone before. */
    allowed(): boolean;
    /** Asks for the microphone, then connects. Rejects with a message fit to show. */
    start(): Promise<void>;
    audio(pcm: ArrayBuffer): void;
    send(command: LiveCommand): void;
    onEvent(listener: (event: LiveEvent) => void): void;
  };
  files: {
    open(): Promise<FileResult>;
    save(text: string, path: string | undefined, name: string): Promise<FileResult>;
    /** The latest plans, with their text. */
    recent(): Promise<FileResult[]>;
    reopen(path: string): Promise<FileResult>;
    /** The text of the file of ready-made houses: the person's own, or the one that comes with the app. */
    houses(): Promise<string>;
  };
  /** The window's title and whether it has unsaved changes. */
  setDocument(title: string, unsaved: boolean): void;
  onMenu(listener: (command: MenuCommand) => void): void;
  onOpenFile(listener: (file: FileResult) => void): void;
}
