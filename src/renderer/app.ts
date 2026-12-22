// The window: the plan, the conversation beside it, and the microphone under it. It joins the engine (src/engine) to
// the voice, the viewer and the main process.

import { mountViewer } from "@plandl/viewer";
import { DEMO } from "../demo/script.ts";
import { play } from "../demo/player.ts";
import { SimulatedModel } from "../demo/simulated.ts";
import { Builder } from "../engine/builder.ts";
import type { StepReport } from "../engine/builder.ts";
import { sizeOf, spoken } from "../engine/describe.ts";
import { Director } from "../engine/director.ts";
import { Latency } from "../engine/latency.ts";
import { Places } from "../engine/places.ts";
import { PlanStore } from "../engine/plan.ts";
import { Transcript } from "../engine/transcript.ts";
import { VoiceLink } from "../engine/voice-link.ts";
import type { FileResult, MenuCommand, SkyApi } from "../shared/api.ts";
import type { ModelClient } from "../shared/model.ts";
import { VoiceSession } from "../voice/session.ts";
import type { VoiceState } from "../voice/session.ts";
import { RemoteModel } from "./model.ts";

declare global {
  interface Window {
    sky: SkyApi;
    /** For the tests of the running app and for measuring: nothing in the app reads it. */
    skyplandl?: unknown;
  }
}

const { sky } = window;
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

// ---- The engine

const store = new PlanStore();
const transcript = new Transcript();
const latency = new Latency();
const simulated = new SimulatedModel();
const remote = new RemoteModel(sky.model);
let demo: AbortController | undefined;
const model: ModelClient = { ask: (request, onEvent, signal) => (demo ? simulated : remote).ask(request, onEvent, signal) };

const EMPTY_PLAN = '{"version":"1.0","plan:Home":{"grid":{"lines_x":[8000],"lines_y":[6000]}}}';
const viewer = mountViewer($("plan"), { source: EMPTY_PLAN, storage: "memory", controls: { rotate: false }, alt: "The floor plan" });
const director = new Director(viewer, {
  onRoom: (name) => {
    const size = sizeOf(store.plan, name);
    const said = `Now in the ${spoken(name)}${size ? `, ${size}` : ""}.`;
    if (voice.on) voice.aloud(said, null);
    else transcript.reply(said, performance.now());
  },
  onTourEnd: () => voice.aloud("That was the whole house. The walk goes on from here.", null)
});

const costs = { voice: 0, builder: 0 };
let path: string | undefined;
let problem: string | undefined;
/** What was done, shown among what was said. */
/** The model's last calls, for a look at what it does. They stay in the window's memory. */
const calls: { at: number; name: string; args: string; result: string }[] = [];
const deeds: { at: number; text: string; failed: boolean }[] = [];

const voice = new VoiceSession(sky.live, {
  onState: showState,
  onLevel: (level) => $("mic").style.setProperty("--level", String(Math.min(1, level * 6))),
  onWords: (speaker, text, spokenAt) => {
    const now = performance.now();
    if (speaker === "person") latency.word(Math.min(now, spokenAt ?? now));
    transcript.add(speaker, text, now);
  },
  onDelegated: (id) => {
    link.delegated(id);
    builder.ask();
    // The words of the request may come after it.
    setTimeout(() => link.flush(), 900);
  },
  onCost: (dollars) => { costs.voice = dollars; showCost(); },
  onProblem: (message) => { problem = message; showState(); },
  history: () => transcript.lines.map(({ speaker, text }) => ({ speaker, text }))
});

const link = new VoiceLink({ aloud: (text, id) => voice.aloud(text, id), silent: (text, id) => voice.silent(text, id) }, () => builder.settled);

const builder = new Builder(store, transcript, model, {
  show: (command) => {
    const { ok, said, done } = director.show(command);
    done.catch(() => trouble("The 3D view could not be shown."));
    return { ok, said };
  },
  isRoom: (words) => store.plan !== undefined && new Places(store.plan).find(words) !== undefined,
  view: () => director.describe(),
  file: async (action) => (action === "save" ? save(false) : action === "open" ? open() : startAgain()),
  onState: () => showState(),
  onReport: report,
  onCost: (dollars) => { costs.builder += dollars; showCost(); },
  onError: (message) => { problem = message; showState(); },
  onCall: (call, result) => {
    calls.push({ at: performance.now(), name: call.name, args: call.args, result });
    if (calls.length > 200) calls.shift();
  }
});

// The plan is drawn before the next frame, which is when it is seen.
store.onChange(() => {
  const { plan, text } = store;
  $("empty").hidden = plan !== undefined;
  if (plan) void director.update(text, plan);
  else {
    void director.reset();
    viewer.setSource(EMPTY_PLAN);
  }
  requestAnimationFrame(() => latency.drawn(performance.now()));
  showDocument();
});

const begin = store.beginStep.bind(store);
store.beginStep = (words) => { latency.begin(words); begin(words); };
transcript.onChange((speaker) => {
  if (speaker === "person" && !voice.on) latency.word(performance.now());
  showLines();
});

function report(step: StepReport): void {
  requestAnimationFrame(() => requestAnimationFrame(() => latency.end()));
  const at = performance.now();
  for (const text of step.done) deeds.push({ at, text, failed: false });
  for (const text of step.failed) deeds.push({ at, text, failed: true });
  if (voice.on) link.report(step);
  else if (!demo) {
    // Without a voice the app answers in writing.
    for (const text of step.say) transcript.reply(text, at);
  }
  showLines();
}

// ---- Files

async function open(): Promise<string> {
  if (!mayLose()) return "kept the plan as it is";
  return opened(await sky.files.open());
}

function opened({ path: from, text, problem: wrong }: FileResult): string {
  if (wrong) return trouble(wrong);
  if (!text || !from) return "no file was opened";
  const result = store.open(text);
  if (!result.ok) return trouble(`This plan cannot be opened: ${result.message}`);
  path = from;
  void viewer.apply({ mode: "2d" });
  showDocument();
  return `opened ${fileName(from)}`;
}

async function save(as: boolean): Promise<string> {
  if (!store.text) return "there is no plan to save yet";
  const { text } = store;
  const saved = await sky.files.save(text, as ? undefined : path, planName());
  if (saved.problem) return trouble(saved.problem);
  if (!saved.path) return "it was not saved";
  path = saved.path;
  store.saved(text);
  showDocument();
  return `saved as ${fileName(path)}`;
}

function startAgain(): string {
  if (!mayLose()) return "kept the plan as it is";
  store.clear();
  path = undefined;
  showDocument();
  return "started an empty plan";
}

const mayLose = (): boolean => !store.unsaved || !store.text || confirm("The plan has changes that are not saved. Lose them?");
const fileName = (from: string): string => from.split(/[\\/]/).at(-1)!;
const planName = (): string => Object.keys(store.json).find((key) => key.startsWith("plan:"))?.slice("plan:".length) ?? "Home";

function trouble(message: string): string {
  problem = message;
  showState();
  return message;
}

// ---- What is shown

function showDocument(): void {
  const name = path ? fileName(path) : "Untitled plan";
  $("name").textContent = name;
  sky.setDocument(name, store.unsaved && store.text !== "");
  $<HTMLButtonElement>("undo").disabled = !store.canUndo;
  $<HTMLButtonElement>("redo").disabled = !store.canRedo;
  $<HTMLButtonElement>("save").disabled = store.text === "";
}

const STATES: Record<VoiceState, string> = {
  off: "The microphone is off",
  connecting: "Connecting…",
  listening: "Listening",
  muted: "Muted: nothing is heard",
  asleep: "Asleep after a silence. Press to go on"
};
const BUTTON: Record<VoiceState, string> = { off: "Start talking", connecting: "Connecting", listening: "Mute", muted: "Unmute", asleep: "Go on talking" };

function showState(): void {
  const { state } = voice;
  const mic = $("mic");
  document.body.dataset.voice = demo ? "demo" : state;
  document.body.dataset.building = String(builder?.busy ?? false);
  mic.setAttribute("aria-label", demo ? "Stop the demo" : BUTTON[state]);
  mic.title = demo ? "Stop the demo" : BUTTON[state];
  const status = $("status");
  status.classList.toggle("problem", problem !== undefined);
  status.textContent = problem ?? `${demo ? "A demo: no microphone, no network" : STATES[state]}${builder?.busy ? " · drawing" : ""}`;
  $<HTMLButtonElement>("stop").disabled = !(builder?.busy ?? false) && !director.walking;
}

function showCost(): void {
  const total = costs.voice + costs.builder;
  $("cost").textContent = total > 0 ? `$${total.toFixed(total < 1 ? 3 : 2)}` : "";
}

let drawing = false;
function showLines(): void {
  if (drawing) return;
  drawing = true;
  requestAnimationFrame(() => {
    drawing = false;
    const items = [
      ...transcript.lines.slice(-60).map(({ speaker, text, began }) => ({ at: began, kind: speaker as string, text })),
      ...deeds.slice(-60).map(({ at, text, failed }) => ({ at, kind: failed ? "failed" : "deed", text }))
    ].sort((a, b) => a.at - b.at);
    const list = $("lines");
    list.replaceChildren(
      ...items.map(({ kind, text }) => {
        const line = document.createElement("li");
        line.className = kind;
        line.textContent = kind === "deed" || kind === "failed" ? text.charAt(0).toUpperCase() + text.slice(1) : text.trim();
        return line;
      })
    );
    list.scrollTop = list.scrollHeight;
  });
}

// ---- What is pressed

async function talk(): Promise<void> {
  problem = undefined;
  if (demo) return stopDemo();
  if (!voice.on && !(await sky.key.state()).stored) return askKey();
  voice.toggle();
}

function stop(): void {
  builder.stop();
  director.stop();
  voice.hush();
  showState();
}

function undo(back: boolean): void {
  if (builder.busy) builder.stop();
  if (back) store.undo();
  else store.redo();
}

async function startDemo(speed = 1): Promise<void> {
  if (demo || !mayLose()) return;
  voice.stop();
  store.clear();
  transcript.clear();
  deeds.length = 0;
  path = undefined;
  problem = undefined;
  demo = new AbortController();
  showState();
  const { signal } = demo;
  await play(DEMO, { transcript, model: simulated, settled: () => builder.settled, now: () => performance.now() }, signal, speed);
  demo = undefined;
  store.saved();
  showDocument();
  showState();
}

function stopDemo(): void {
  demo?.abort();
  stop();
}

async function askKey(): Promise<void> {
  const dialog = $<HTMLDialogElement>("key");
  const field = $<HTMLInputElement>("key-text");
  field.value = "";
  $("key-problem").textContent = "";
  $("keeper").textContent = sky.platform === "darwin" ? "macOS Keychain" : sky.platform === "win32" ? "Windows Credential Manager" : "system's keyring";
  $("key-forget").hidden = !(await sky.key.state()).stored;
  dialog.showModal();
}

$("mic").addEventListener("click", () => void talk());
$("begin").addEventListener("click", () => void talk());
$("watch").addEventListener("click", () => void startDemo());
$("open").addEventListener("click", () => void open());
$("save").addEventListener("click", () => void save(false));
$("undo").addEventListener("click", () => undo(true));
$("redo").addEventListener("click", () => undo(false));
$("stop").addEventListener("click", stop);
$("key-cancel").addEventListener("click", () => $<HTMLDialogElement>("key").close());
$("key-forget").addEventListener("click", () => void sky.key.forget().then(() => $<HTMLDialogElement>("key").close()));
$("key").addEventListener("submit", (event) => {
  event.preventDefault();
  const field = $<HTMLInputElement>("key-text");
  const key = field.value;
  field.value = "";
  void sky.key.set(key).then(({ stored, problem: wrong }) => {
    $("key-problem").textContent = wrong ?? "";
    if (stored && !wrong) $<HTMLDialogElement>("key").close();
  });
});
$("type").addEventListener("submit", (event) => {
  event.preventDefault();
  const field = $<HTMLInputElement>("text");
  const text = field.value.trim();
  if (text === "" || demo) return;
  field.value = "";
  problem = undefined;
  void sky.key.state().then(({ stored }) => {
    if (!stored) return askKey();
    transcript.type(text, performance.now());
    // The voice reads it too, and may answer.
    voice.silent(`The person typed: "${text.slice(0, 600)}". The builder is doing it.`, null);
  });
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$<HTMLDialogElement>("key").open) stop();
});

const COMMANDS: Record<MenuCommand, () => void> = {
  new: () => void startAgain(),
  open: () => void open(),
  save: () => void save(false),
  "save-as": () => void save(true),
  undo: () => {
    if (document.activeElement === $("text") && $<HTMLInputElement>("text").value !== "") document.execCommand("undo");
    else undo(true);
  },
  redo: () => undo(false),
  mute: () => void talk(),
  stop,
  key: () => void askKey(),
  demo: () => void startDemo()
};
sky.onMenu((command) => COMMANDS[command]());
sky.onOpenFile((file) => { if (mayLose()) opened(file); });
setInterval(() => { $<HTMLButtonElement>("stop").disabled = !builder.busy && !director.walking; }, 500);

document.body.dataset.platform = sky.platform;
window.skyplandl = { calls, store, transcript, latency, viewer, director, builder, voice, deeds };
showDocument();
showState();
if (sky.demo) void startDemo(sky.demoSpeed).then(() => { document.body.dataset.demo = "ended"; });
