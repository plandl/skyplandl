import assert from "node:assert/strict";
import { test } from "node:test";
import { CITIES, seasonAt, sunPosition } from "@plandl/3d";
import { resolveSource } from "@plandl/core";
import type { ResolvedPlan } from "@plandl/core";
import type { PlanViewState, SunView } from "@plandl/viewer";
import { Builder } from "../src/engine/builder.ts";
import type { StepReport } from "../src/engine/builder.ts";
import { Director } from "../src/engine/director.ts";
import type { SunStrip, Viewer } from "../src/engine/director.ts";
import { EMPTY_PLOT } from "../src/engine/house.ts";
import { waitFor } from "../src/engine/pace.ts";
import type { Spot } from "../src/engine/places.ts";
import { PlanStore } from "../src/engine/plan.ts";
import type { Json } from "../src/engine/plan.ts";
import { TOOLS } from "../src/engine/prompt.ts";
import { quickOrder } from "../src/engine/quick.ts";
import { dayOfSeason, momentOf, readWhen, SEASONS } from "../src/engine/season.ts";
import type { Asked, Season, When } from "../src/engine/season.ts";
import { Transcript } from "../src/engine/transcript.ts";
import type { ModelRequest } from "../src/shared/model.ts";

const HOUSE: Json = { grid: { lines_x: [5000, 9000], lines_y: [4000] }, "room:Living": { type: "living", x: [0, 1], y: [0, 1] }, "room:Kitchen": { type: "kitchen", x: [1, 2], y: [0, 1] }, "door:Living-Kitchen": { between: ["Living", "Kitchen"], width: 900 } };
const plan = (land: Json = {}): ResolvedPlan => resolveSource(JSON.stringify({ ...EMPTY_PLOT, "plot:Plot": { ...(EMPTY_PLOT["plot:Plot"] as Json), ...land } })).plan;
const TREE: Json = { "tree:1": { at: [3000, 20000], width: 4000 } };
const at = (city: string): SunView => {
  const { latitude, longitude } = CITIES.find(({ name }) => name === city)!;
  return { latitude, longitude, dayOfYear: 80, minutes: 840, north: 30 };
};
const read = (when: When): Asked => {
  const asked = readWhen(when, new Date(2026, 6, 4, 9, 5));
  assert.ok(typeof asked !== "string", String(asked));
  return asked;
};
const garden = (season: Season, latitude: number) => seasonAt(dayOfSeason(season, latitude), latitude);
const height = (sun: SunView, city: string): number => sunPosition({ ...sun, utcOffset: CITIES.find(({ name }) => name === city)!.utcOffset }).altitude;

test("a season is the day it shows most, north and south", () => {
  for (const latitude of [60, 51.5, 41.9, 35, -33.9, -41, -54]) {
    const autumn = garden("autumn", latitude);
    assert.equal(autumn.name, "Autumn", String(latitude));
    assert.ok(autumn.turn > 0.9 && autumn.leaves > 0.5 && autumn.fallen > 0.6, `coloured leaves on the trees and under them at ${latitude}`);
    const spring = garden("spring", latitude);
    assert.ok(spring.blossom > 0.9 && spring.fresh > 0.9 && spring.name === "Spring", `blossom at ${latitude}`);
    const summer = garden("summer", latitude);
    assert.ok(summer.leaves === 1 && summer.turn === 0 && summer.name === "Summer", `green at ${latitude}`);
    const winter = garden("winter", latitude);
    assert.ok(winter.leaves === 0 && winter.name === "Winter", `bare at ${latitude}`);
    if (Math.abs(latitude) > 47) assert.ok(winter.snow > 0.99, `snow at ${latitude}`);
    for (const season of SEASONS) assert.equal(garden(season, latitude).festive, false, "no Christmas lights unasked");
  }
  // October or November in the north, April or May in the south.
  assert.ok(dayOfSeason("autumn", 51.5) > 285 && dayOfSeason("autumn", 51.5) < 320);
  assert.ok(dayOfSeason("autumn", -33.9) > 105 && dayOfSeason("autumn", -33.9) < 152);
  assert.ok(dayOfSeason("winter", -33.9) > 170 && dayOfSeason("winter", -33.9) < 225);
});

test("where the trees are green all year, a season is its middle, and that is said", () => {
  for (const city of ["Singapore", "Nairobi", "Lagos"]) {
    const { sun, note } = momentOf(read({ season: "autumn" }), at(city), true, plan(TREE));
    assert.equal(sun.dayOfYear, city === "Nairobi" ? 105 : 288);
    assert.match(note!, /green all year/);
  }
});

test("a date, a month and an hour are understood however they are written", () => {
  assert.deepEqual(read({ date: "10-26" }), { day: 299 });
  assert.deepEqual(read({ date: "2026-10-26" }), { day: 299 });
  assert.deepEqual(read({ date: "12" }), { day: 349 });
  assert.deepEqual(read({ date: "September" }), { day: 258 });
  assert.deepEqual(read({ date: "3rd of May" }), { day: 123 });
  assert.deepEqual(read({ date: "02-29" }), { day: 59 });
  assert.deepEqual(read({ date: "today", time: "now" }), { day: 185, minutes: 545 });
  assert.deepEqual(read({ date: "Christmas" }), { day: 359 });
  assert.deepEqual(read({ season: "Fall", time: "dusk" }), { season: "autumn", hour: "evening" });
  assert.deepEqual(["18:30", "6 pm", "12 am", "7"].map((time) => read({ time }).minutes), [1110, 1080, 0, 420]);
  for (const wrong of [{}, { season: "monsoon" }, { date: "02-31" }, { date: "13" }, { date: "soon" }, { time: "25:00" }, { time: "later" }]) assert.equal(typeof readWhen(wrong), "string", JSON.stringify(wrong));
});

test("the hours go by the sun of the place and the day", () => {
  for (const city of ["London", "Helsinki", "Sydney", "Singapore"]) {
    for (const season of SEASONS) {
      const moment = (time: string): SunView => momentOf(read({ season, time }), at(city), false, plan(TREE)).sun;
      const times = ["sunrise", "morning", "noon", "afternoon", "sunset", "evening", "night"].map((time) => moment(time).minutes);
      assert.deepEqual(times, [...times].sort((a, b) => a - b), `${city}, ${season}: in their order`);
      for (const time of ["sunrise", "sunset"]) assert.ok(height(moment(time), city) > 0 && height(moment(time), city) < 6, `${city}, ${season}: low at ${time}`);
      assert.ok(height(moment("evening"), city) < -1 && height(moment("evening"), city) > -8, `${city}, ${season}: dusk`);
      // In Helsinki it is never quite dark from May to August.
      assert.ok(height(moment("night"), city) < (city === "Helsinki" && ["spring", "summer"].includes(season) ? -5 : -11), `${city}, ${season}: dark`);
      assert.ok(height(momentOf(read({ season }), at(city), false, plan(TREE)).sun, city) > 5, `${city}, ${season}: by day when no hour is asked`);
    }
  }
  const far = { latitude: 72, longitude: 20, dayOfYear: 172, minutes: 840, north: 0 };
  assert.match(momentOf(read({ date: "06-21", time: "sunset" }), far, true, plan(TREE)).note!, /does not set/);
  assert.match(momentOf(read({ date: "12-21", time: "sunset" }), far, true, plan(TREE)).note!, /does not rise/);
});

test("the place and north are kept, and what is not asked for stays as it is shown", () => {
  const held = { ...at("Sydney"), dayOfYear: 200, minutes: 615 };
  const { sun } = momentOf(read({ season: "autumn" }), held, true, plan(TREE));
  assert.deepEqual(sun, { ...held, dayOfYear: dayOfSeason("autumn", held.latitude) });
  assert.deepEqual(momentOf(read({ time: "18:30" }), held, true, plan(TREE)).sun, { ...held, minutes: 1110 });
  // Without the sun shown the garden is in summer, and stays so.
  assert.equal(momentOf(read({ time: "sunset" }), at("London"), false, plan(TREE)).sun.dayOfYear, 196);
});

test("without a tree that turns, autumn says so", () => {
  const note = (when: When, land: Json): string | undefined => momentOf(read(when), at("London"), false, plan(land)).note;
  assert.match(note({ season: "autumn" }, {})!, /no trees yet/);
  assert.match(note({ date: "10-30" }, { "tree:1": { at: [3000, 20000], width: 4000, type: "conifer" } })!, /no trees yet/);
  assert.equal(note({ season: "autumn" }, TREE), undefined);
  assert.equal(note({ season: "winter" }, {}), undefined);
});

/**
 * As the viewer does it: what is left out of a view stays, `sun: undefined` closes the strip, which keeps its place, and a day
 * or an hour chosen in it lights the model until it is reset, open or not.
 */
class PanelViewer implements Viewer {
  panel: SunView = at("Sydney");
  open = false;
  chosen = false;
  view: Partial<PlanViewState> = { mode: "2d" };
  state(): PlanViewState { return { ...this.view, ...(this.open || (this.chosen && this.view.mode === "3d") ? { sun: this.panel } : {}) } as PlanViewState; }
  async apply(wanted: Partial<PlanViewState>): Promise<void> {
    const { sun, ...state } = wanted;
    if (sun) { this.panel = sun; this.chosen = true; this.open = true; }
    else if ("sun" in wanted) this.open = false;
    if (state.mode === "2d") { delete this.view.walk; delete this.view.look; }
    this.view = { ...this.view, ...state };
  }
  setSource(): void {}
  async walkIn(spot: Spot): Promise<void> { this.view = { ...this.view, mode: "3d", walk: { ...spot, pitch: 0 } }; }
  async glide(): Promise<"there"> { return "there"; }
  sunStrip(): SunStrip { return { shown: this.state().sun !== undefined, open: this.open, chosen: this.chosen }; }
  openSun(): SunView { this.open ||= this.state().sun === undefined; return this.panel; }
  resetSun(): void {
    const { dayOfYear, minutes } = at("Sydney");
    this.panel = { ...this.panel, dayOfYear, minutes };
    this.chosen = false;
  }
}

async function shown(): Promise<{ store: PlanStore; viewer: PanelViewer; director: Director }> {
  const store = new PlanStore();
  store.begin();
  store.beginStep("a house");
  assert.deepEqual(store.apply({ "plan:House": HOUSE, "plot:Plot": TREE }).errors, []);
  store.endStep();
  const viewer = new PanelViewer();
  const director = new Director(viewer);
  await director.update(store.text, store.plan!);
  return { store, viewer, director };
}

test("from the plan a season is seen outside, and back to normal is the plan as it was", async () => {
  const { viewer, director } = await shown();
  const before = structuredClone(viewer.panel);
  assert.equal(director.lit, false);
  await director.light(read({ season: "autumn" })).done;
  assert.equal(viewer.view.mode, "3d");
  assert.equal(viewer.view.look, "outside");
  assert.match(director.describe(), /from outside; the sun and the season of \d+ (April|May), 14:00, autumn/);
  await director.light(read({ time: "sunset" })).done;
  const sunset = viewer.panel;
  assert.ok(height(sunset, "Sydney") > 0 && height(sunset, "Sydney") < 6);
  // Sunset is at another time in winter.
  await director.light(read({ season: "winter" })).done;
  assert.ok(height(viewer.panel, "Sydney") > 0 && height(viewer.panel, "Sydney") < 6);
  assert.notEqual(viewer.panel.minutes, sunset.minutes);
  // Moved in the panel, the time stays where the person put it.
  viewer.panel = { ...viewer.panel, minutes: 700, latitude: 51.507, longitude: -0.128, north: 90 };
  await director.light(read({ season: "spring" })).done;
  assert.equal(viewer.panel.minutes, 700);
  assert.equal(seasonAt(viewer.panel.dayOfYear, 51.507).name, "Spring", "of the place chosen since");
  assert.ok(director.lit);
  await director.unlight().done;
  assert.equal(viewer.view.mode, "2d");
  assert.equal(viewer.state().sun, undefined);
  assert.deepEqual(viewer.panel, { ...before, latitude: 51.507, longitude: -0.128, north: 90 }, "the day and the hour go back, the place does not");
  assert.equal(director.describe(), "the plan, 2D");
  assert.equal(director.lit, false);
});

test("back to normal leaves no light on the model, but the person's own", async () => {
  const { viewer, director } = await shown();
  await director.show({ view: "3d" }).done;
  await director.light(read({ season: "winter" })).done;
  assert.ok(director.lit);
  // The strip shut by hand, the winter stays, and is still taken back.
  viewer.open = false;
  assert.ok(director.lit);
  await director.unlight().done;
  assert.deepEqual(director.describe(), "the 3D model from above, roofs off");
  assert.equal(viewer.chosen, false);
  // An hour the person chose, and shut the strip over.
  viewer.panel = { ...viewer.panel, minutes: 500 };
  viewer.chosen = true;
  await director.light(read({ season: "winter" })).done;
  await director.unlight().done;
  assert.deepEqual([viewer.open, viewer.chosen, viewer.state().sun?.minutes], [false, true, 500]);
  // Light asked for while it goes back is not taken away with it.
  const back = director.unlight().done;
  await director.light(read({ season: "summer" })).done;
  await back;
  assert.ok(director.lit);
});

test("on a walk, and with the panel open, the view stays", async () => {
  const { viewer, director } = await shown();
  await director.show({ view: "walk", room: "kitchen" }).done;
  const { walk } = viewer.view;
  viewer.openSun();
  viewer.chosen = true;
  const own = viewer.panel;
  await director.light(read({ time: "night" })).done;
  assert.deepEqual(viewer.view.walk, walk);
  assert.match(director.describe(), /^walking in Kitchen; /);
  await director.unlight().done;
  assert.deepEqual(viewer.view.walk, walk);
  assert.deepEqual(viewer.state().sun, own, "the panel shows what the person had in it");
  // A view asked for since is the person's own choice.
  await director.show({ view: "plan" }).done;
  await director.light(read({ season: "autumn" })).done;
  await director.show({ view: "outside" }).done;
  await director.unlight().done;
  assert.equal(viewer.view.mode, "3d");
  // Another plan begins as every plan does.
  await director.light(read({ season: "winter" })).done;
  await director.reset();
  assert.equal(viewer.view.mode, "2d");
  assert.deepEqual(viewer.state().sun, own);
  assert.equal(director.light(read({ season: "winter" })).ok, false, "there is no plan yet");
});

test("the model's tool and the short orders change the view, and never the plan or what can be undone", async () => {
  const { store, viewer, director } = await shown();
  const transcript = new Transcript();
  const requests: ModelRequest[] = [];
  const reports: StepReport[] = [];
  const replies: Json[][] = [[{ season: "monsoon" }], [{ season: "autumn", time: "sunset" }], [{ season: "normal" }]];
  const builder = new Builder(store, transcript, {
    async ask(request, onEvent) {
      requests.push(structuredClone(request));
      for (const args of replies.shift() ?? []) onEvent({ type: "call", call: { id: `c${requests.length}`, name: "show_when", args: JSON.stringify(args) } });
    }
  }, {
    show: (command) => director.show(command),
    light: (asked) => (asked ? director.light(asked) : director.unlight()),
    lit: () => director.lit, tours: () => false,
    isRoom: () => false, view: () => director.describe(), file: async () => "", onState: () => {}, onReport: (report) => reports.push(report), onCost: () => {}, onError: assert.fail
  });
  const say = async (words: string): Promise<void> => {
    transcript.enter(words, performance.now());
    do await new Promise((done) => setTimeout(done, 5)); while (!builder.settled);
  };
  const { text } = store;
  const [undo, redo] = [store.canUndo, store.canRedo];
  await say("Покажи дом осенью на закате");
  assert.match(requests[1]!.messages.at(-1)!.content!, /season is one of/, "what is wrong goes back to the model");
  assert.match(reports[0]!.done[0]!, /^showing it in autumn, on \d+ (April|May) at sunset, which is at \d+:\d\d$/);
  assert.equal(seasonAt(viewer.panel.dayOfYear, viewer.panel.latitude).name, "Autumn");
  await say("и верни как было");
  assert.match(requests[2]!.messages[1]!.content!, /ON SCREEN: the 3D model from outside; the sun and the season of/);
  assert.equal(viewer.view.mode, "2d");
  // Without the model.
  await say("Show me how it looks in autumn.");
  assert.equal(viewer.view.look, "outside");
  await say("Back to normal, please.");
  assert.equal(viewer.view.mode, "2d");
  assert.equal(requests.length, 3);
  assert.equal(requests[2]!.messages[0]!.content, requests[0]!.messages[0]!.content);
  assert.equal(store.text, text);
  assert.deepEqual([store.canUndo, store.canRedo], [undo, redo]);
  assert.deepEqual(store.undo(), ["a house"], "the last step is still the last change of the plan");
});

test("short orders for a season or an hour are taken when nothing else is said", () => {
  const order = (words: string, lit = false) => quickOrder(words, () => false, lit);
  const autumn = { do: "light", asked: { season: "autumn" } };
  for (const words of ["Show me how it looks in autumn", "Show me in autumn.", "Okay, show me the house in the fall", "What does it look like in autumn?", "How would the garden look in autumn", "Can you show me how the house looks in autumn, please", "Let me see it in autumn"]) assert.deepEqual(order(words), autumn, words);
  assert.deepEqual(order("Show me the house at sunset"), { do: "light", asked: { hour: "sunset" } });
  assert.deepEqual(order("How does it look at night?"), { do: "light", asked: { hour: "night" } });
  assert.deepEqual(order("show it in winter in the morning"), { do: "light", asked: { season: "winter", hour: "morning" } });
  assert.deepEqual(order("Show me the house in December"), { do: "light", asked: { day: 349 } });
  assert.deepEqual(order("And at sunset?", true), { do: "light", asked: { hour: "sunset" } });
  assert.deepEqual(order("What about in winter", true), { do: "light", asked: { season: "winter" } });
  assert.equal(order("And a tree", true), undefined);
  assert.deepEqual(order("Back to normal", true), { do: "unlight" });
  for (const words of ["Back to normal", "Show me", "Show me the house", "Plant a tree that is red in autumn", "Show me the house in autumn with more trees", "In autumn", "Show me the kitchen in autumn colours"]) assert.equal(order(words), undefined, words);
});

test("such an order is taken whole at the speed people speak", () => {
  for (const gap of [250, 340, 450]) {
    for (const words of ["Show me how it looks in autumn", "Show me how the house looks in winter", "Show me the house at sunset", "What does the house look like in spring"]) {
      const transcript = new Transcript();
      const taken: string[] = [];
      const all = words.split(" ");
      all.forEach((word, index) => {
        transcript.add("person", ` ${word}`, index * gap);
        const wait = waitFor(transcript.pending, index * gap);
        if (index < all.length - 1 && wait !== undefined && wait < gap) taken.push(transcript.take());
      });
      assert.deepEqual([...taken, transcript.take()], [words], `${gap} ms a word`);
    }
  }
});

test("the tool takes no more than a season, a date and a time", () => {
  const { parameters } = TOOLS.find(({ function: { name } }) => name === "show_when")!.function as unknown as { parameters: { properties: Record<string, { enum?: string[] }> } };
  assert.deepEqual(Object.keys(parameters.properties), ["season", "date", "time"]);
  assert.deepEqual(parameters.properties.season!.enum, ["spring", "summer", "autumn", "winter", "normal"]);
});
