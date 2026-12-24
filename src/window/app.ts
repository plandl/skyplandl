// The app's window: the conversation at the side, the plan beside it. It joins the engine (src/engine) to
// the voice (src/voice), the viewer and the app (tauri.ts).

import { resolveSource } from "@plandl/core";
import { renderSvg } from "@plandl/svg";
import { mountViewer } from "@plandl/viewer";
import { play } from "../demo/player.ts";
import { DEMO } from "../demo/script.ts";
import { SimulatedModel } from "../demo/simulated.ts";
import { Builder } from "../engine/builder.ts";
import type { StepReport } from "../engine/builder.ts";
import { sizeOf, spoken } from "../engine/describe.ts";
import { Director } from "../engine/director.ts";
import { roomsOf } from "../engine/house.ts";
import { readHouses } from "../engine/houses.ts";
import type { Houses } from "../engine/houses.ts";
import { Latency } from "../engine/latency.ts";
import { Places } from "../engine/places.ts";
import { PlanStore } from "../engine/plan.ts";
import { Transcript } from "../engine/transcript.ts";
import { VoiceLink } from "../engine/voice-link.ts";
import type { Choices, FileResult, MenuCommand } from "../shared/api.ts";
import type { ModelClient } from "../shared/model.ts";
import { VOICE_DOLLARS_PER_MINUTE } from "../shared/providers.ts";
import { VoiceSession } from "../voice/session.ts";
import type { VoiceState } from "../voice/session.ts";
import { DrawingMotion } from "./drawing-motion.ts";
import { Editor } from "./editor.ts";
import { Lines } from "./lines.ts";
import type { Line } from "./lines.ts";
import { RemoteModel } from "./model.ts";
import { model as model3d, Wish } from "./motion.ts";
import { sky } from "./tauri.ts";
import { Wave } from "./wave.ts";

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const page = document.documentElement;
const text = $<HTMLTextAreaElement>("text");

// ---- The engine

const store = new PlanStore();
const transcript = new Transcript();
const latency = new Latency();
const simulated = new SimulatedModel();
const remote = new RemoteModel(sky.model);
let demo: AbortController | undefined;
const model: ModelClient = { ask: (request, onEvent, signal) => (demo ? simulated : remote).ask(request, onEvent, signal) };

store.begin();
const viewer = mountViewer($("plan"), { source: store.text, storage: "memory", three: async () => ({ PlanViewer3D: (await import("./model-motion.ts")).MovingViewer }), controls: { rotate: false }, alt: "The floor plan" });
const director = new Director(viewer, {
  onRoom: (name) => {
    const size = sizeOf(store.plan, name);
    const said = `Now in the ${spoken(name)}${size ? `, ${size}` : ""}.`;
    if (voice.on) link.say(said);
    else transcript.reply(said, performance.now());
  },
  onTourEnd: () => { if (voice.on) link.say("That was the whole house. The walk goes on from here."); }
});

const wish = new Wish();
// Before the editor, so that a press finds the drawing at rest.
const motion = new DrawingMotion($("plan"), (svg, plan) => editor.frame(svg, plan), () => editor.draw());

const editor: Editor = new Editor($("plan"), {
  store,
  viewer,
  moved: (what, step) => {
    builder.moved(what, step);
    deeds.push({ at: performance.now(), text: `You ${what}`, failed: false });
    showLines();
  },
  selected: (name) => {
    $("selected").hidden = name === undefined;
    $("selected-name").textContent = name ? sentence(name.replace(/^the /, "")) : "";
    text.placeholder = name ? "Say what to do with it" : "Describe a room, or a change";
  }
});

const costs = { voice: 0, builder: 0 };
let path: string | undefined;
let problem: string | undefined;
/** Ready-made houses, where there is a file of them. */
let houses: Houses | undefined;
/** The model's last calls, for a look at what it does. They stay in the window's memory. */
const calls: { at: number; name: string; args: string; result: string }[] = [];
/** What was done, shown among what was said. */
const deeds: { at: number; text: string; failed: boolean }[] = [];

const wave = new Wave($("wave") as unknown as HTMLCanvasElement);
const lines = new Lines($("lines"));

const voice = new VoiceSession(sky.live, {
  onState: (state) => {
    if (state !== "listening") link.reset();
    wave.run(state === "listening");
    showState();
  },
  onLevel: (level) => wave.level(level),
  onWords: (speaker, words) => transcript.add(speaker, words, performance.now()),
  onSpeaking: (speaker, speaks) => link[speaker](speaks),
  onCost: (dollars) => { costs.voice = dollars; showCost(); },
  onProblem: trouble
});

const link = new VoiceLink((line) => voice.aloud(line), () => builder.settled);

const builder = new Builder(store, transcript, model, {
  show: (command) => {
    const { ok, said, done } = director.show(command);
    done.catch(() => trouble("The 3D view could not be shown."));
    return { ok, said };
  },
  isRoom: (words) => store.plan !== undefined && new Places(store.plan).find(words) !== undefined,
  view: () => director.describe(),
  picked: () => editor.picked(),
  file: async (action) => (action === "save" ? save(false) : action === "open" ? open() : startAgain()),
  onState: showState,
  onReport: report,
  onCost: (dollars) => { costs.builder += dollars; showCost(); },
  onError: trouble,
  onCall: (call, result) => {
    calls.push({ at: performance.now(), name: call.name, args: call.args, result });
    if (calls.length > 200) calls.shift();
  }
}, { houses: () => houses });

// The plan is drawn before the next frame, which is when it is seen.
let shown = store.plan;
store.onChange((cause) => {
  const { plan, text: source } = store;
  const was = shown;
  shown = plan;
  const show = (): void => {
    if (plan) void director.update(source, plan);
    editor.changed();
  };
  // What a person moves follows the hand.
  model3d.moves = (cause === "model" || cause === "history") && wish.moves && !editor.dragging;
  if (model3d.moves) motion.play(was, plan, show);
  else show();
  model3d.moves = false;
  requestAnimationFrame(() => latency.drawn(performance.now()));
  showDocument();
});

const begin = store.beginStep.bind(store);
store.beginStep = (words, goOn) => { latency.begin(words); return begin(words, goOn); };
transcript.onChange((speaker) => {
  if (speaker === "person") latency.word(performance.now());
  showLines();
});

function report(step: StepReport): void {
  requestAnimationFrame(() => requestAnimationFrame(() => latency.end()));
  const at = performance.now();
  for (const done of step.done) deeds.push({ at, text: done, failed: false });
  for (const failed of step.failed) deeds.push({ at, text: failed, failed: true });
  if (voice.on) link.report(step);
  else if (!demo) {
    // Without a voice the app answers in writing.
    for (const say of step.say) transcript.reply(say, at);
  }
  showLines();
}

// ---- Files

/** Asks before a plan that is not saved goes. */
function mayLose(): Promise<boolean> {
  if (!store.unsaved) return Promise.resolve(true);
  const dialog = $<HTMLDialogElement>("lose");
  if (dialog.open) return Promise.resolve(false);
  dialog.returnValue = "keep";
  dialog.showModal();
  return new Promise((done) => dialog.addEventListener("close", () => done(dialog.returnValue === "lose"), { once: true }));
}

async function open(): Promise<string> {
  if (!(await mayLose())) return "kept the plan as it is";
  return opened(await sky.files.open());
}

async function reopen(from: string): Promise<void> {
  if (await mayLose()) opened(await sky.files.reopen(from));
}

function opened({ path: from, text: source, problem: wrong }: FileResult): string {
  if (wrong) return trouble(wrong);
  if (!source || !from) return "no file was opened";
  const result = store.open(source);
  if (!result.ok) return trouble(`This plan cannot be opened: ${result.message}`);
  problem = undefined;
  path = from;
  void viewer.apply({ mode: "2d" });
  showDocument();
  showState();
  return `opened ${fileName(from)}`;
}

async function save(as: boolean): Promise<string> {
  const { text: source } = store;
  const saved = await sky.files.save(source, as ? undefined : path, planName());
  if (saved.problem) return trouble(saved.problem);
  if (!saved.path) return "it was not saved";
  path = saved.path;
  store.saved(source);
  showDocument();
  return `saved as ${fileName(path)}`;
}

async function startAgain(): Promise<string> {
  if (!(await mayLose())) return "kept the plan as it is";
  clear();
  return "started an empty plan";
}

function clear(): void {
  void director.reset();
  store.begin();
  transcript.clear();
  deeds.length = 0;
  path = undefined;
  problem = undefined;
  showLines();
  showDocument();
  showState();
  void showRecent();
}

const fileName = (from: string): string => from.split(/[\\/]/).at(-1)!;
const titleOf = (from: string): string => fileName(from).replace(/(\.plandl)?\.json$/, "");
const planName = (): string => Object.keys(store.json).find((key) => key.startsWith("plan:"))?.slice("plan:".length) ?? "House";

function trouble(message: string): string {
  problem = message;
  showState();
  return message;
}

// ---- What is shown

/** Before anything is said or drawn, the side has something to begin with. */
function showStage(): void {
  page.dataset.stage = demo || path !== undefined || store.canUndo || transcript.lines.length > 0 ? "plan" : "home";
}

function showDocument(): void {
  const name = path ? titleOf(path) : "Untitled plan";
  $("name").textContent = name;
  const { unsaved } = store;
  page.toggleAttribute("data-unsaved", unsaved);
  sky.setDocument(name || "SkyPlanDL", unsaved);
  $<HTMLButtonElement>("undo").disabled = !store.canUndo;
  $<HTMLButtonElement>("redo").disabled = !store.canRedo;
  $<HTMLButtonElement>("save").disabled = !unsaved;
  showStage();
}

const STATES: Record<VoiceState, string> = {
  off: "",
  connecting: "Connecting. You can start talking",
  listening: "",
  muted: "Nothing is heard",
  asleep: "Asleep after a silence"
};
const WORD: Record<VoiceState, string> = { off: "Talk", connecting: "Connecting", listening: "Mute", muted: "Unmute", asleep: "Talk again" };

function showState(): void {
  const { state } = voice;
  const busy = builder?.busy ?? false;
  page.dataset.voice = demo ? "demo" : state;
  page.dataset.building = String(busy && !problem);
  $("mic-word").textContent = demo ? "Stop the demo" : WORD[state];
  const status = $("status");
  status.classList.toggle("problem", problem !== undefined);
  status.textContent = problem ?? (busy ? "Drawing" : demo ? "Playing a script" : state === "listening" && transcript.lines.length === 0 ? "Listening" : STATES[state]);
  showButtons();
}

function showButtons(): void {
  const writes = text.value.trim() !== "";
  $("stop").hidden = writes || !((builder?.busy ?? false) || director.walking);
  $("send").hidden = !writes;
}

function showCost(): void {
  const total = costs.voice + costs.builder;
  $("cost").textContent = total > 0 ? `$${total.toFixed(2)}` : "";
}

const sentence = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);

let drawing = false;
function showLines(): void {
  if (drawing) return;
  drawing = true;
  requestAnimationFrame(() => {
    drawing = false;
    const all: Line[] = [
      ...transcript.lines.slice(-80).map((line) => ({ key: line, at: line.began, kind: line.speaker, text: line.text.trim() })),
      ...deeds.slice(-80).map((deed): Line => ({ key: deed, at: deed.at, kind: deed.failed ? "failed" : "deed", text: sentence(deed.text) }))
    ];
    lines.show(all.sort((a, b) => a.at - b.at));
    showStage();
  });
}

const IDEAS = ["A plot 18 by 25 metres, with a road in front", "A small cabin for two, with a porch", "A living room, five by four metres, with a big window"];

function showIdeas(): void {
  const button = (words: string, act: () => void): HTMLLIElement => {
    const item = document.createElement("li");
    const one = document.createElement("button");
    one.textContent = words;
    one.addEventListener("click", act);
    item.append(one);
    return item;
  };
  $("ideas").replaceChildren(...IDEAS.map((idea) => button(idea, () => void send(idea))), button("Watch a demo", () => void startDemo()));
}

/** The latest plans, each with its drawing. */
async function showRecent(): Promise<void> {
  const files = await sky.files.recent().catch(() => []);
  const items = files.flatMap(({ path: from, text: source }) => {
    if (!from || !source) return [];
    let svg: string;
    try {
      const { plan } = resolveSource(source);
      svg = renderSvg(plan, { labels: false });
    } catch {
      return [];
    }
    const item = document.createElement("li");
    const button = document.createElement("button");
    const picture = document.createElement("img");
    picture.src = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    picture.alt = "";
    picture.onload = () => URL.revokeObjectURL(picture.src);
    const name = document.createElement("span");
    name.textContent = titleOf(from);
    button.title = from;
    button.append(picture, name);
    button.addEventListener("click", () => void reopen(from));
    item.append(button);
    return [item];
  });
  $("plans").replaceChildren(...items.slice(0, 6));
  $("recent").hidden = items.length === 0;
}

/** Without such a file the app is as it is; what is wrong with one is said, and it goes on. */
async function loadHouses(): Promise<void> {
  const source = await sky.files.houses().catch((error: unknown) => { trouble(String(error)); return ""; });
  if (source === "") return;
  const read = readHouses(source);
  houses = read.houses;
  if (read.problem) trouble(read.problem);
}

// ---- What is pressed

async function hasKey(): Promise<boolean> {
  try {
    if ((await sky.key.state()).stored) return true;
    await askKey();
  } catch (error) {
    trouble(String(error));
  }
  return false;
}

async function talk(): Promise<void> {
  problem = undefined;
  if (demo) return stopDemo();
  if (voice.on || (await hasKey())) voice.toggle();
}

async function send(words: string): Promise<void> {
  const said = words.trim();
  if (said === "" || demo) return;
  problem = undefined;
  if (!(await hasKey())) return;
  if (text.value.trim() === said) text.value = "";
  transcript.type(said, performance.now());
  showState();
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
  if (demo || !(await mayLose())) return;
  voice.stop();
  clear();
  demo = new AbortController();
  showDocument();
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

const keyDialog = $<HTMLDialogElement>("key");
const keyText = $<HTMLInputElement>("key-text");

async function askKey(): Promise<void> {
  if (keyDialog.open) return;
  keyText.value = "";
  $("key-problem").textContent = "";
  $("keeper").textContent = sky.platform === "darwin" ? "macOS Keychain" : sky.platform === "win32" ? "Windows Credential Manager" : "system's keyring";
  const [{ stored }, choices] = await Promise.all([sky.key.state(), sky.models.state()]);
  keyDialog.toggleAttribute("data-stored", stored);
  $("key-title").textContent = stored ? "Settings" : "Connect OpenRouter";
  keyText.placeholder = stored ? "Saved. Type another to replace it" : "sk-or-…";
  $("key-forget").hidden = !stored;
  showModels(choices);
  showMotion();
  showKeyButtons();
  keyDialog.showModal();
  if (!stored) keyText.focus();
}

/** With a key kept there is nothing to connect until another is typed: a model is chosen as it is pressed. */
function showKeyButtons(): void {
  const done = keyDialog.hasAttribute("data-stored") && keyText.value === "";
  $("key-save").textContent = done ? "Done" : "Connect";
  $("key-cancel").hidden = done;
}

const dollars = (amount: number): string => `$${Number.isInteger(amount) ? amount : amount.toFixed(2)}`;
const VOICE_HOUR = `${dollars(VOICE_DOLLARS_PER_MINUTE * 60)} an hour`;

function showMotion(): void {
  const moves = $<HTMLInputElement>("moves");
  moves.checked = wish.moves;
  moves.disabled = wish.forbidden;
  $("moves-note").textContent = wish.forbidden ? "Off: this computer is set to reduce motion" : "Walls and furniture move into place";
}

$<HTMLInputElement>("moves").addEventListener("change", ({ currentTarget }) => { wish.chosen = (currentTarget as HTMLInputElement).checked; });

function showModels({ chosen, models, problem: wrong }: Choices): void {
  const now = models.find(({ key }) => key === chosen);
  const held = $("models").contains(document.activeElement);
  $("models").replaceChildren(...models.map(({ key, name, words, hour }) => {
    const row = document.createElement("label");
    row.className = "model";
    const input = document.createElement("input");
    Object.assign(input, { type: "radio", name: "model", value: key, checked: key === chosen });
    input.addEventListener("change", () => {
      sky.models.choose(key).then(showModels, (error: unknown) => {
        void sky.models.state().then((choices) => showModels({ ...choices, problem: String(error) }));
      });
    });
    const about = document.createElement("span");
    const title = document.createElement("b");
    title.textContent = name;
    const more = document.createElement("small");
    more.textContent = words;
    about.append(title, more);
    const cost = document.createElement("span");
    cost.className = "hour";
    cost.textContent = `about ${dollars(hour)} an hour`;
    row.append(input, about, cost);
    return row;
  }));
  // The arrow keys go on from the one just chosen.
  if (held) $("models").querySelector<HTMLInputElement>("input:checked")?.focus();
  $("voice-hour").textContent = VOICE_HOUR;
  $("maker").textContent = now?.maker ?? "the model's maker";
  $("hour").textContent = now ? `Steady talking costs about ${dollars(now.hour)} an hour, the voice included.` : "";
  $("model-problem").textContent = wrong ?? "";
}

const fold = (): void => {
  const folded = page.toggleAttribute("data-folded");
  const button = $("fold");
  button.title = `${folded ? "Show" : "Hide"} the conversation (⌘\\)`;
  button.setAttribute("aria-label", folded ? "Show the conversation" : "Hide the conversation");
};

const PRESSED: Record<string, () => void> = {
  mic: () => void talk(),
  open: () => void open(),
  save: () => void save(false),
  new: () => void startAgain(),
  undo: () => undo(true),
  redo: () => undo(false),
  stop,
  fold,
  unselect: () => void editor.cancel(),
  send: () => void send(text.value),
  "key-cancel": () => keyDialog.close(),
  "key-forget": () => void sky.key.forget().then(() => keyDialog.close(), (error: unknown) => { $("key-problem").textContent = String(error); })
};
for (const [id, act] of Object.entries(PRESSED)) $(id).addEventListener("click", act);

keyDialog.addEventListener("submit", (event) => {
  event.preventDefault();
  if (keyDialog.hasAttribute("data-stored") && keyText.value === "") return keyDialog.close();
  const key = keyText.value;
  keyText.value = "";
  sky.key.set(key).then(
    ({ stored, problem: wrong }) => {
      $("key-problem").textContent = wrong ?? "";
      if (stored && !wrong) keyDialog.close();
    },
    (error: unknown) => { $("key-problem").textContent = String(error); }
  );
});
keyText.addEventListener("input", showKeyButtons);
$("type").addEventListener("submit", (event) => event.preventDefault());
text.addEventListener("input", showButtons);
text.addEventListener("keydown", (event) => {
  // Return while a word is being composed, as in Japanese, ends the word.
  if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  void send(text.value);
});
$("composer").addEventListener("click", ({ target }) => { if (!(target as Element).closest("button")) text.focus(); });
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !document.querySelector("dialog[open]") && !editor.cancel()) stop();
});

const COMMANDS: Record<MenuCommand, () => void> = {
  new: () => void startAgain(),
  open: () => void open(),
  save: () => void save(false),
  "save-as": () => void save(true),
  undo: () => {
    if (document.activeElement === text && text.value !== "") document.execCommand("undo");
    else undo(true);
  },
  redo: () => undo(false),
  mute: () => void talk(),
  stop,
  key: () => void askKey().catch((error: unknown) => trouble(String(error))),
  demo: () => void startDemo(),
  talk: fold
};
sky.onMenu((command) => COMMANDS[command]?.());
sky.onOpenFile((file) => void mayLose().then((may) => { if (may) opened(file); }));
setInterval(showButtons, 500);

page.dataset.platform = sky.platform;
showIdeas();
showDocument();
showState();
void showRecent();
void loadHouses().then(() => { page.dataset.houses = String(houses?.plans.length ?? 0); });
// For the tests of the running app and for measuring: nothing in the app reads it.
Object.assign(window, { skyplandl: { rooms: () => roomsOf(store.plan).map(({ name }) => name), editor, motion, model3d, wish, calls, store, transcript, latency, viewer, director, builder, voice, deeds, settings: () => void askKey() } });
if (sky.demo) void startDemo(sky.demoSpeed).then(() => { page.dataset.demo = "ended"; });
else text.focus();
