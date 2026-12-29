// The app's window: the plan, and over it the microphone and the words being said. It joins the engine (src/engine) to
// the voice (src/voice), the viewer and the app (tauri.ts).

import { resolveSource } from "@plandl/core";
import { convertPlan } from "../engine/convert-plan.ts";
import { renderSvg } from "@plandl/svg";
import { memoryStorage, mountViewer } from "@plandl/viewer";
import type { ViewerHandle } from "@plandl/viewer";
import { play } from "../demo/player.ts";
import { DEMO } from "../demo/script.ts";
import { SimulatedModel } from "../demo/simulated.ts";
import { Builder } from "../engine/builder.ts";
import type { StepReport } from "../engine/builder.ts";
import { Director } from "../engine/director.ts";
import type { Shown } from "../engine/director.ts";
import { roomsOf } from "../engine/house.ts";
import { readHouses } from "../engine/houses.ts";
import type { Houses } from "../engine/houses.ts";
import { Latency } from "../engine/latency.ts";
import { Places } from "../engine/places.ts";
import { PlanStore } from "../engine/plan.ts";
import { heldAt, marksOf } from "../engine/select.ts";
import { Transcript } from "../engine/transcript.ts";
import { VoiceLink } from "../engine/voice-link.ts";
import type { Choices, FileResult, MenuCommand } from "../shared/api.ts";
import type { ModelClient } from "../shared/model.ts";
import { VOICE_DOLLARS_PER_MINUTE } from "../shared/providers.ts";
import { VoiceSession } from "../voice/session.ts";
import type { VoiceState } from "../voice/session.ts";
import { Captions } from "./captions.ts";
import { DrawingMotion } from "./drawing-motion.ts";
import { Editor } from "./editor.ts";
import { RemoteModel } from "./model.ts";
import { model as model3d, Wish } from "./motion.ts";
import { openSun, resetSun, sunStrip } from "./sun.ts";
import { sky } from "./tauri.ts";
import { Wave } from "./wave.ts";

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const page = document.documentElement;

// ---- The engine

const store = new PlanStore();
const transcript = new Transcript();
const latency = new Latency();
const simulated = new SimulatedModel();
const remote = new RemoteModel(sky.model);
let demo: AbortController | undefined;
const model: ModelClient = { ask: (request, onEvent, signal) => (demo ? simulated : remote).ask(request, onEvent, signal) };

store.begin();
/** What the viewer remembers while the app runs, such as the place in its Sun panel. North is the plan's: another plan begins without it. */
const kept = memoryStorage();
const forgetNorth = (): void => kept.removeItem("plandl-sun-north:plan");
// In the plain style: what moves and what is selected in the model is found in the plain model's own meshes (model-motion.ts).
const mounted = mountViewer($("plan"), { source: store.text, storage: kept, planKey: "plan", three: async () => ({ PlanViewer3D: (await import("./model-motion.ts")).MovingViewer }), controls: { rotate: false, style: false }, style: "off", fullscreen: false, alt: "The floor plan" });
const viewer: ViewerHandle = {
  ...mounted,
  /**
   * The changed model stands at once, for its motion and for the walk that goes on in it. The viewer may put it off until it
   * has said that it is being made, but not for a plan that comes right after another.
   */
  setSource(source) {
    const { shows } = model3d;
    mounted.setSource(source);
    if (shows > 0 && shows === model3d.shows && mounted.state().mode === "3d") mounted.setSource(source);
  }
};
/** On a tour: aloud, or in writing where there is no voice. */
const guide = (words: string): void => {
  if (voice.on) return link.say(words);
  transcript.reply(words, performance.now());
  // As long as it takes to read.
  reading = performance.now() + 1200 + words.length * 45;
};
let reading = 0;
const director = new Director({ ...viewer, sunStrip: () => sunStrip(viewer), openSun: () => openSun(viewer), resetSun: () => resetSun(viewer), glide: (flight, signal) => model3d.glide(flight, signal) }, {
  onRoom: guide,
  onTourEnd: guide,
  busy: () => !builder.settled || (voice.on ? link.busy : performance.now() < reading)
});

const wish = new Wish();
// Before the editor, so that a press finds the drawing at rest.
const motion = new DrawingMotion($("plan"), (svg, plan) => editor.frame(svg, plan), () => editor.draw());

const editor: Editor = new Editor($("plan"), {
  store,
  viewer,
  moved: (what, step) => {
    builder.moved(what, step);
    const at = performance.now();
    deeds.push({ at, text: `You ${what}`, failed: false });
    captions.report([what], [], at);
    showCaptions();
  },
  selected: (name) => {
    $("selected").hidden = name === undefined;
    $("selected-name").textContent = name ? sentence(name.replace(/^the /, "")) : "";
  },
  pointOut: (held) => {
    model3d.marks = held && ((scene) => (store.plan ? marksOf(held, scene, store.plan, store.json) : []));
    model3d.mark();
  },
  held: makeRoom
});
model3d.clicked = (hit) => editor.select(store.plan && heldAt(hit, store.plan, store.json));

const costs = { voice: 0, builder: 0 };
let path: string | undefined;
/** The file at `path` is in an older form of the language than the plan: it is not written over. */
let older = false;
let problem: string | undefined;
/** The problem is the voice's own: the button offers to try again. */
let voiceFailed = false;
/** Ready-made houses, where there is a file of them. */
let houses: Houses | undefined;
/** The model's last calls, for a look at what it does. They stay in the window's memory. */
const calls: { at: number; name: string; args: string; result: string }[] = [];
/** What was done, for the tests: on the screen it is told once, in the captions. */
const deeds: { at: number; text: string; failed: boolean }[] = [];

const wave = new Wave($("wave") as unknown as HTMLCanvasElement);
const captions = new Captions();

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
  onProblem: (message) => { voiceFailed = true; trouble(message); }
});

const link = new VoiceLink((line) => voice.aloud(line), () => builder.settled);

const seen = ({ done, ...shown }: Shown): Omit<Shown, "done"> => {
  done.catch(() => trouble("The 3D view could not be shown."));
  return shown;
};

const builder = new Builder(store, transcript, model, {
  show: (command) => seen(director.show(command)),
  light: (asked) => seen(asked ? director.light(asked) : director.unlight()),
  lit: () => director.lit,
  tours: () => director.tourWaits,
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
    editor.changed(cause);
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
let heard: object | undefined;
transcript.onChange((speaker) => {
  const now = performance.now();
  const line = transcript.lines.findLast((one) => one.speaker === speaker)!;
  if (speaker === "person") {
    latency.word(now);
    captions.person(line, line.text, now);
    // New words are a new try: what went wrong before was read.
    if (line !== heard && problem !== undefined) solved();
    heard = line;
  } else {
    captions.voice(line.text, now);
    // Whoever has the voice hears it.
    if (voice.state !== "listening") announce(line.text.trim());
  }
  showCaptions();
  showStage();
});

function report(step: StepReport): void {
  requestAnimationFrame(() => requestAnimationFrame(() => latency.end()));
  const at = performance.now();
  for (const done of step.done) deeds.push({ at, text: done, failed: false });
  for (const failed of step.failed) deeds.push({ at, text: failed, failed: true });
  // What the note about a problem says is not said twice.
  captions.report(step.done, step.failed.filter((one) => one !== problem), at);
  if (voice.state !== "listening") announce([...step.failed, ...step.done].join(". "));
  if (voice.on) link.report(step);
  else if (!demo) {
    // Without a voice the app answers in writing.
    for (const say of step.say) transcript.reply(say, at);
  }
  showCaptions();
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
  solved();
  path = from;
  older = result.converted;
  forgetNorth();
  void director.begin();
  showDocument();
  showState();
  if (!older) return `opened ${fileName(from)}`;
  const told = `opened ${titleOf(from)} from an older PlanDL: the file stays as it is, and saving makes a new one`;
  captions.report([told], [], performance.now());
  announce(told);
  return told;
}

async function save(as: boolean): Promise<string> {
  const { text: source } = store;
  const saved = await sky.files.save(source, as || older ? undefined : path, older ? `${titleOf(path!)} (updated)` : planName());
  if (saved.problem) return trouble(saved.problem);
  if (!saved.path) return "it was not saved";
  path = saved.path;
  older = false;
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
  forgetNorth();
  void director.reset();
  editor.cancel();
  store.begin();
  transcript.clear();
  deeds.length = 0;
  captions.clear();
  path = undefined;
  older = false;
  solved();
  showCaptions();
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

function solved(): void {
  problem = undefined;
  voiceFailed = false;
  showState();
}

// ---- What is shown

/** Before anything is said or drawn, there is something to begin with beside the empty plot. */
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

/** On the button, at a glance; what a press does is in its name for screen readers and its tip. */
const WORD: Record<VoiceState, string> = { off: "Talk", connecting: "Connecting", listening: "Listening", muted: "Muted", asleep: "Talk again" };
const PRESS: Record<VoiceState, string> = { off: "Start listening", connecting: "Connecting: you can start talking", listening: "Mute the microphone", muted: "Listen again", asleep: "Listen again" };
/** Told to screen readers as it changes, and in the captions where the button's word is not enough. */
const STATES: Record<VoiceState, string> = { off: "The microphone is off", connecting: "", listening: "Listening", muted: "Muted. Nothing is heard", asleep: "Asleep after a silence. Nothing is heard" };

let was: VoiceState | "demo" = "off";
function showState(): void {
  const { state } = voice;
  page.dataset.voice = demo ? "demo" : state;
  page.toggleAttribute("data-trouble", voiceFailed);
  const word = demo ? "Stop the demo" : voiceFailed && (state === "off" || state === "asleep") ? "Try again" : WORD[state];
  $("mic-word").textContent = word;
  $("mic").title = demo ? "Stop the demo" : `${PRESS[state]} (Space)`;
  $("mic").setAttribute("aria-label", demo ? word : `${word}. ${PRESS[state]}`);
  $("problem").hidden = problem === undefined;
  if ($("problem-text").textContent !== (problem ?? "")) $("problem-text").textContent = problem ?? "";
  if ((demo ? "demo" : state) !== was) {
    captions.hint = undefined;
    was = demo ? "demo" : state;
    if (demo) announce("Playing the demo");
    else if (state === "connecting") {
      const say = sky.live.allowed() ? "Connecting. You can start talking" : "Allow the microphone if your computer asks";
      captions.hint = say;
      announce(say);
    } else if (!voiceFailed) announce(STATES[state]);
    if (!demo && state === "asleep") captions.voice(STATES.asleep, performance.now());
  }
  showStop();
  showCaptions();
}

function showStop(): void {
  $("stop").hidden = !((builder?.busy ?? false) || director.touring);
}

/** For screen readers, which do not read the captions: a sentence, once it is whole. */
function announce(words: string): void {
  if (words !== "") $("status").textContent = words;
}

function showCost(): void {
  const total = costs.voice + costs.builder;
  $("cost").textContent = total > 0 ? `$${total.toFixed(2)}` : "";
}

const sentence = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);

function showCaptions(): void {
  // The words stay until the plan has them.
  const { said, told } = captions.now(performance.now(), (builder?.busy ?? false) || transcript.pending.words > 0);
  caption("said", said);
  caption("told", told?.text);
  if (told) $("told").dataset.kind = told.kind;
}

/** Words that go keep their text while they fade. */
function caption(id: string, words: string | undefined): void {
  const box = $(id);
  box.toggleAttribute("data-on", words !== undefined);
  if (words === undefined) return;
  const line = box.querySelector("p > span")!;
  // Its last lines are seen, whose end is at the foot of a box inside.
  if (line.textContent !== words) line.replaceChildren(Object.assign(document.createElement("span"), { textContent: words }));
}

/** What lies over the picture steps aside where the thing being dragged comes under it. */
function makeRoom(held: DOMRect | undefined): void {
  page.querySelector("main")!.toggleAttribute("data-dragging", held !== undefined);
  for (const over of document.querySelectorAll<HTMLElement>(".glass, .captions, .selected, .problem-note, .controls, .plandl-view-caption, .plandl-zoom, .plandl-north")) {
    const box = over.getBoundingClientRect();
    over.toggleAttribute("data-aside", held !== undefined && box.width > 0 && held.left < box.right + CLEAR && held.right > box.left - CLEAR && held.top < box.bottom + CLEAR && held.bottom > box.top - CLEAR);
  }
}
const CLEAR = 14;

const IDEAS = ["A living room, five by four metres, with a big window.", "A small cabin for two, with a porch.", "Something with three bedrooms and a sauna, for a narrow plot."];

function showIdeas(): void {
  $("ideas").replaceChildren(...IDEAS.map((idea) => Object.assign(document.createElement("li"), { textContent: `“${idea}”` })));
  // Whoever has talked has a key.
  $("needs").hidden = sky.live.allowed();
}

/** The latest plans, each with its drawing. */
async function showRecent(): Promise<void> {
  const files = await sky.files.recent().catch(() => []);
  const items = files.flatMap(({ path: from, text: source }) => {
    if (!from || !source) return [];
    let svg: string;
    try {
      const { plan } = resolveSource(convertPlan(source) ?? source);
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
  $("plans").replaceChildren(...items.slice(0, 5));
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
    talkNext = true;
  } catch (error) {
    trouble(String(error));
  }
  return false;
}

/** The key was asked for because the person wanted to talk: once it is there, they do. */
let talkNext = false;

async function talk(): Promise<void> {
  solved();
  if (demo) return stopDemo();
  if (voice.on || (await hasKey())) voice.toggle();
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

const stopAll = (): void => (demo ? stopDemo() : stop());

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

const PRESSED: Record<string, () => void> = {
  mic: () => void talk(),
  open: () => void open(),
  save: () => void save(false),
  new: () => void startAgain(),
  undo: () => undo(true),
  redo: () => undo(false),
  stop: stopAll,
  demo: () => void startDemo(),
  unselect: () => void editor.cancel(),
  "problem-close": solved,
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
      if (!stored || wrong) return;
      const talks = talkNext;
      keyDialog.close();
      if (talks) void talk();
    },
    (error: unknown) => { $("key-problem").textContent = String(error); }
  );
});
keyText.addEventListener("input", showKeyButtons);
keyDialog.addEventListener("close", () => { talkNext = false; });
// Esc lets go of what is selected before the walk hears of it, which it would end.
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && event.target instanceof HTMLCanvasElement && editor.cancel()) {
    event.preventDefault();
    event.stopPropagation();
  }
}, { capture: true });
document.addEventListener("keydown", (event) => {
  if (document.querySelector("dialog[open]")) return;
  if (event.key === "Escape" && !editor.cancel()) stopAll();
  // Space is the microphone's, but where it presses something else.
  if (event.key === " " && !event.repeat && !(event.target as Element).closest("button, input, select, summary, a, [role='slider']")) {
    event.preventDefault();
    void talk();
  }
});

// The viewer's controls are in one row or two, with the Sun strip or without.
const foot = document.querySelector(".plandl-view-caption")!;
new ResizeObserver(() => page.style.setProperty("--foot", `${foot.clientHeight + 14}px`)).observe(foot);

const COMMANDS: Record<MenuCommand, () => void> = {
  new: () => void startAgain(),
  open: () => void open(),
  save: () => void save(false),
  "save-as": () => void save(true),
  undo: () => {
    if (keyDialog.open) document.execCommand("undo");
    else undo(true);
  },
  redo: () => undo(false),
  mute: () => void talk(),
  stop: stopAll,
  key: () => void askKey().catch((error: unknown) => trouble(String(error))),
  demo: () => void startDemo()
};
sky.onMenu((command) => COMMANDS[command]?.());
sky.onOpenFile((file) => void mayLose().then((may) => { if (may) opened(file); }));
// Words go by the clock, and a walk ends by itself.
setInterval(() => { showStop(); showCaptions(); }, 200);

page.dataset.platform = sky.platform;
showIdeas();
showDocument();
showState();
void showRecent();
void loadHouses().then(() => { page.dataset.houses = String(houses?.plans.length ?? 0); });
// For the tests of the running app and for measuring: nothing in the app reads it.
Object.assign(window, { skyplandl: { sky, rooms: () => roomsOf(store.plan).map(({ name }) => name), editor, motion, model3d, wish, calls, store, transcript, latency, viewer, director, builder, voice, deeds, captions, settings: () => void askKey(), hear: (words: string) => transcript.enter(words, performance.now()) } });
if (sky.demo) void startDemo(sky.demoSpeed).then(() => { page.dataset.demo = "ended"; });
