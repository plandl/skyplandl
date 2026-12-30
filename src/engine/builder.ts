// The loop from words to plan: takes the person's new words as they come, asks the model, and carries out each of its
// tool calls the moment it is whole. One step runs at a time; words that come meanwhile start the next one.

import { specSection } from "@plandl/core/spec";
import { changesOf } from "@plandl/core";
import type { Diagnostic, ResolvedPlan } from "@plandl/core";
import type { Message, ModelClient, ToolCall } from "../shared/model.ts";
import { describeChanges, roomLines } from "./describe.ts";
import { VIEWS } from "./director.ts";
import type { View, ViewCommand } from "./director.ts";
import { planKeys, roomsOf, wrap } from "./house.ts";
import { findHouses, placeAsAsked } from "./house-tools.ts";
import type { Houses } from "./houses.ts";
import { waitFor } from "./pace.ts";
import { diagnosticLine, isObject } from "./plan.ts";
import type { Json, PlanStore } from "./plan.ts";
import { instructions } from "./prompt.ts";
import { interrupts, quickOrder } from "./quick.ts";
import { readWhen } from "./season.ts";
import type { Asked } from "./season.ts";
import type { Transcript } from "./transcript.ts";

/** What a step did, for the voice and the list on screen. */
export interface StepReport {
  /** What the person said. */
  heard: string;
  /** What was done, in short phrases. */
  done: string[];
  /** What could not be done, and why. */
  failed: string[];
  /** A sentence the model wants said. */
  say: string[];
  /** Carried out without the model. */
  quick: boolean;
}

/** What is selected at some moment: which thing it is, and what the model is told of it, as it is when asked. */
export interface Picked {
  id: string;
  /** Undefined once the thing is gone. */
  now(): string | undefined;
}

export interface BuilderHost {
  show(command: ViewCommand): { ok: boolean; said: string };
  /** Another day or hour, or with nothing asked the light there was before. */
  light(asked?: Asked): { ok: boolean; said: string; note?: string };
  /** Whether another day or hour is shown. */
  lit(): boolean;
  /** Whether there is a tour to go on with. */
  tours(): boolean;
  isRoom(words: string): boolean;
  /** What is on screen, for the model. */
  view(): string;
  /** What the person has selected, in whichever view, or is moving. */
  picked?(): Picked | undefined;
  file(action: "save" | "open" | "new"): Promise<string>;
  onState(state: BuilderState): void;
  onReport(report: StepReport): void;
  onCost(dollars: number, tokens: { input: number; cached: number; output: number }): void;
  onError(message: string): void;
  /** Each of the model's calls and what came of it, to look into what it does. */
  onCall?(call: ToolCall, result: string): void;
}

export type BuilderState = "idle" | "building";

export interface BuilderOptions {
  now?: () => number;
  /** Ready-made houses to search and place, once there are any. */
  houses?: () => Houses | undefined;
}

/** How often the model may answer in one step: the first answer, then repairs. */
const ROUNDS = 4;
/** Answers that only search for a house, which do not count among those. */
const SEARCHES = 3;
/** After a pause of this long, ms, what was asked in at least so many words is compared with the plan. */
const REVIEW_AFTER = 350;
const REVIEW_WORDS = 8;
const REMEMBERED = 8;
const NOTES = 14;

/** Warnings about pieces in each other's way, which a change can cause and the model should mend at once. */
const COLLISION = /^(FURNITURE_OVERLAP|FURNITURE_IN_DOOR_SWING|CLEARANCE_BLOCKED|CLEARANCE_INTO_WALL|CURTAINS_BLOCKED|STEPS_BLOCKED|OPENINGS_OVERLAP|DOOR_SWINGS_COLLIDE|SLIDING_DOOR_BLOCKED|WINDOW_IN_INNER_WALL|MISPLACED_FIXTURE)$/;

/**
 * Warnings that the home as a whole lacks something: a bathroom for its bedrooms, somewhere to eat. The person describes
 * it room by room and may not have come to that yet, so the model is not told, and does not add or mention it unasked.
 */
const LACKING = /^(NO_BATHROOM|FEW_BATHROOMS|NO_DINING_PLACE)$/;

interface Outcome {
  text: string;
  /** The model has to see this and answer again. */
  again: boolean;
  /** Because pieces are in each other's way, which is worth one more answer. */
  collided?: boolean;
  /** It only looked for a house. */
  searched?: boolean;
}

/** One step under way. */
interface Work {
  report: StepReport;
  /** What could not be done in the answer being carried out. */
  failed: string[];
  /** Pieces in each other's way were sent back once already. */
  mended: boolean;
  review: boolean;
  houses: Houses | undefined;
  /** The house was replaced or turned in this answer: what else it changes was written for the plan before. */
  replaced: boolean;
  /** Why the last house could not be placed: told if the model does no more about it. */
  refused: string | undefined;
}

/** Words, and what was selected as they came. */
interface Pointed {
  words: string;
  picked: Picked;
}

/** What was selected, for the model: one thing, or each with the words said while it was. */
function selection(pointed: readonly Pointed[]): string | undefined {
  const there = pointed.flatMap(({ words, picked }) => {
    const now = picked.now();
    return now === undefined ? [] : [{ words, now }];
  });
  if (there.length === 0) return undefined;
  return there.map(({ words, now }) => (there.length === 1 ? `SELECTED: ${now}` : `SELECTED while they said "${words}": ${now}`)).join("\n");
}

export class Builder {
  private readonly store: PlanStore;
  private readonly transcript: Transcript;
  private readonly model: ModelClient;
  private readonly host: BuilderHost;
  private readonly now: () => number;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: AbortController | undefined;
  /** Said since the last pause, and not yet compared with the plan. */
  private unreviewed = "";
  /** What was selected when that was said: "this" in it is not what is selected later. */
  private meant: Pointed[] = [];
  /** What was selected as the words came that nobody has acted on yet. */
  private pointed: Pointed[] = [];
  private reached = 0;
  private readonly recent: { text: string; step: number }[] = [];
  private readonly houses: () => Houses | undefined;
  /** What the last search found, and in which step. */
  private found: { best: string; step: number } | undefined;
  /** What the step has done to the plan until `since`, in words: a house that is placed is told as one thing. */
  private told: string[] = [];
  private since: { json: Json; plan: ResolvedPlan | undefined } = { json: {}, plan: undefined };
  /** The plan as the step found it. */
  private begun = this.since;
  /** The house placed in this step. */
  private placed: string | undefined;
  /** The checker's warnings a finished house came with. They are not for the model, which would mend what nobody asked of it. */
  private came: ReadonlySet<string> | undefined;

  constructor(store: PlanStore, transcript: Transcript, model: ModelClient, host: BuilderHost, options: BuilderOptions = {}) {
    this.store = store;
    this.transcript = transcript;
    this.model = model;
    this.host = host;
    this.now = options.now ?? (() => performance.now());
    this.houses = options.houses ?? (() => undefined);
    transcript.onChange((speaker) => {
      if (speaker === "person") this.heard();
    });
  }

  get busy(): boolean {
    return this.running !== undefined;
  }

  /** Nothing is being done and nothing waits. */
  get settled(): boolean {
    return !this.running && this.transcript.pending.words === 0 && !this.toReview;
  }

  /** Small models forget the last things of a long sentence: those are looked at once more. */
  private get toReview(): boolean {
    return this.unreviewed.split(/\s+/).length >= REVIEW_WORDS;
  }

  private heard(): void {
    this.point();
    if (this.running && interrupts(this.transcript.pending.text)) this.running.abort();
    this.schedule();
  }

  /** Words come a little after they are spoken, and may wait for a step to end: what is selected goes with them. */
  private point(): void {
    const { text } = this.transcript.pending;
    // Other words than those before: the plan was begun anew.
    if (text.length < this.reached) { this.reached = 0; this.pointed = []; }
    const words = text.slice(this.reached).trim();
    this.reached = text.length;
    const picked = this.host.picked?.();
    if (!picked || words === "") return;
    const last = this.pointed.at(-1);
    if (last?.picked.id === picked.id) last.words += ` ${words}`;
    else this.pointed.push({ words, picked });
  }

  /** The new words, with what was selected as they came; or else what has been selected since. */
  private take(): { words: string; pointed: Pointed[] } {
    const words = this.transcript.take();
    const [{ pointed }, picked] = [this, this.host.picked?.()];
    this.pointed = [];
    this.reached = 0;
    return { words, pointed: words === "" ? [] : pointed.length > 0 ? pointed : picked ? [{ words, picked }] : [] };
  }

  /** Stops the step being done; what it has changed so far stays, as one step to undo. */
  stop(): void {
    this.running?.abort();
    this.unreviewed = "";
    this.take();
    clearTimeout(this.timer);
  }

  /** The person moved something: what the model is told of it, and the step it was. */
  moved(what: string, step: number): void {
    this.note(`BY HAND the person ${what}`, step);
  }

  private note(text: string, step: number): void {
    this.recent.push({ text, step });
    if (this.recent.length > REMEMBERED) this.recent.shift();
  }

  private schedule(): void {
    clearTimeout(this.timer);
    if (this.running) return;
    const wait = waitFor(this.transcript.pending, this.now());
    if (wait !== undefined) this.timer = setTimeout(() => void this.run(), wait);
    else if (this.toReview) this.timer = setTimeout(() => void this.run(true), REVIEW_AFTER);
    else this.unreviewed = "";
  }

  private async run(review = false): Promise<void> {
    if (this.running) return;
    const { words, pointed } = review ? { words: this.unreviewed, pointed: this.meant } : this.take();
    if (review) this.unreviewed = "";
    if (words === "") return;
    const selected = selection(pointed);
    if (!review && (pointed.length > 0 || this.unreviewed === "")) this.meant = pointed;
    const names = review ? "" : pointed.flatMap(({ picked }) => picked.now()?.split(" (")[0] ?? []).join(", ");
    const controller = new AbortController();
    this.running = controller;
    this.host.onState("building");
    const report: StepReport = { heard: words, done: [], failed: [], say: [], quick: false };
    const before = { json: this.store.json, plan: this.store.plan };
    this.told = [];
    this.begun = before;
    this.since = before;
    this.placed = undefined;
    const goesOn = this.store.beginStep(words, review);
    const step = this.store.stepId;
    try {
      if (review || !this.quick(words, report)) await this.step(words, report, controller.signal, review, selected);
      if (!review && !report.quick && !controller.signal.aborted) this.unreviewed = `${this.unreviewed} ${report.heard}`.trim();
    } catch (error) {
      if (!controller.signal.aborted) {
        const message = error instanceof Error ? error.message : String(error);
        report.failed.push(message);
        this.host.onError(message);
      }
    }
    this.store.endStep();
    if (!report.quick) report.done.unshift(...this.told, ...this.changesSince());
    if (!review || report.done.length + report.failed.length > 0) this.remember(report, controller.signal.aborted, step, goesOn, names);
    this.running = undefined;
    // The words that came meanwhile first: the voice reports when all is done.
    this.schedule();
    this.host.onReport(report);
    this.host.onState("idle");
  }

  /** What was changed in the plan since the last house was placed, or since the step began. */
  private changesSince(landOnly = false): string[] {
    const { json, plan } = this.store;
    const changes = changesOf(this.since.json, json).filter(({ pointer }) => !landOnly || pointer.startsWith("/plot:"));
    return describeChanges(changes, this.since.json, json, plan, this.since.plan);
  }

  private remember({ heard, done, failed }: StepReport, stopped: boolean, step: number, goesOn: boolean, selected: string): void {
    const what = [...done, ...(this.placed ? [`house ${this.placed}`] : []), ...failed.map((one) => `could not: ${one}`), ...(stopped ? ["stopped by the person"] : [])];
    const last = this.recent.findLast((one) => one.step === step);
    if (goesOn && last) {
      last.text += `; then ${what.join("; ")}`;
      return;
    }
    this.note(`"${heard}"${selected ? ` (selected: ${selected})` : ""} -> ${what.join("; ") || "nothing"}`, step);
  }

  /** What was done lately, with how many steps back each change is. */
  private steps(): string {
    return this.recent.map(({ text, step }) => {
      const back = this.store.back(step);
      return back.length > 0 ? `- [${back.length > 1 ? "steps" : "step"} ${back.join(" and ")}] ${text}` : `- ${text}`;
    }).join("\n");
  }

  private quick(words: string, report: StepReport): boolean {
    const order = quickOrder(words, (room) => this.host.isRoom(room), this.host.lit(), this.host.tours());
    if (!order) return false;
    report.quick = true;
    if (order.do === "undo" || order.do === "redo") {
      const labels = order.do === "undo" ? this.store.undo() : this.store.redo();
      if (labels.length > 0) report.done.push(order.do === "undo" ? "undid the last step" : "did it again");
      else report.failed.push(`there is nothing to ${order.do}`);
    } else if (order.do === "stop") {
      this.host.show({ view: "stop_tour" });
      report.done.push("stopped");
    } else if (order.do === "light" || order.do === "unlight") {
      const { ok, said, note } = this.host.light(order.do === "light" ? order.asked : undefined);
      (ok ? report.done : report.failed).push(said);
      // Of a short order nothing is told aloud but this.
      if (note) report.say.push(`${note.charAt(0).toUpperCase()}${note.slice(1)}.`);
    } else {
      const { ok, said } = this.host.show(order.command);
      (ok ? report.done : report.failed).push(said);
    }
    return true;
  }

  private context(words: string, review: string | undefined, selected: string | undefined): string {
    const { plan } = this.store;
    this.store.seen();
    if (roomsOf(plan).length === 0) this.came = undefined;
    const warnings = this.warnings().filter((one) => !LACKING.test(one.code) && !this.came?.has(diagnosticLine(one)));
    return [
      `PLAN NOW\n${JSON.stringify(this.store.json)}`,
      `ROOMS\n${roomLines(plan)}`,
      warnings.length > 0 ? `CHECKER'S WARNINGS (a plan still being described has some)\n${warnings.slice(0, NOTES).map((one) => `- ${diagnosticLine(one)}`).join("\n")}` : "",
      `ON SCREEN: ${this.host.view()}`,
      selected ?? "",
      this.recent.length > 0 ? `DONE RECENTLY (what was said -> what was done; each that changed the plan is a step for undo, the last is 1)\n${this.steps()}` : "",
      this.found && this.store.stepId - this.found.step <= REMEMBERED ? `HOUSES FOUND lately with ${this.found.best}` : "",
      `CONVERSATION SO FAR\n${this.transcript.recent()}`,
      review ? `CHECK\nThe person has paused. They said: "${words}"\n${review}` : `NEW WORDS\n"${words}"`
    ].filter(Boolean).join("\n\n");
  }

  private async step(words: string, report: StepReport, signal: AbortSignal, review: boolean, selected: string | undefined): Promise<void> {
    const houses = this.houses();
    const { system, review: check, tools } = instructions(houses);
    const messages: Message[] = [{ role: "system", content: system }, { role: "user", content: this.context(words, review ? check : undefined, selected) }];
    const work: Work = { report, failed: [], mended: false, review, houses, replaced: false, refused: undefined };
    let searches = 0;
    for (let round = 0; round < ROUNDS; round += 1) {
      const calls: ToolCall[] = [];
      const outcomes: Promise<Outcome>[] = [];
      let last: Promise<unknown> = Promise.resolve();
      let reasoning: unknown[] | undefined;
      await this.model.ask({ messages, tools }, (event) => {
        if (signal.aborted) return;
        if (event.type === "usage") this.host.onCost(event.cost, event);
        else if (event.type === "reasoning") reasoning = event.details;
        else if (event.type === "call") {
          calls.push(event.call);
          // In order, each after the one before.
          const outcome = last.then(() => (signal.aborted ? { text: "Not done: the person stopped it.", again: false } : this.carryOut(event.call, work)));
          void outcome.then(({ text }) => this.host.onCall?.(event.call, text));
          last = outcome;
          outcomes.push(outcome);
        }
      }, signal);
      const results = await Promise.all(outcomes);
      const again = results.some((result) => result.again);
      if (!again || signal.aborted || round === ROUNDS - 1) {
        report.failed.push(...work.failed);
        if (work.refused && work.failed.length === 0 && report.say.length === 0) report.failed.push(work.refused);
        return;
      }
      work.failed = [];
      work.mended ||= results.some(({ collided }) => collided);
      if (searches < SEARCHES && results.every(({ again: more, searched }) => searched || !more)) {
        searches += 1;
        round -= 1;
      }
      messages.push({
        role: "assistant",
        content: null,
        tool_calls: calls.map(({ id, name, args }) => ({ id, type: "function", function: { name, arguments: args } })),
        ...(reasoning ? { reasoning_details: reasoning } : {})
      });
      results.forEach(({ text }, index) => messages.push({ role: "tool", tool_call_id: calls[index]!.id, content: text }));
      if (work.replaced) {
        work.replaced = false;
        this.store.seen();
        messages.push({ role: "user", content: `The house was placed. PLAN NOW\n${JSON.stringify(this.store.json)}` });
      } else if (this.store.movedByHand) {
        // What it writes next is meant for the plan as the person left it.
        this.store.seen();
        messages.push({ role: "user", content: `Meanwhile the person moved things by hand. Leave them there.\nPLAN NOW\n${JSON.stringify(this.store.json)}` });
      }
      const { words: more, pointed } = this.take();
      if (more) {
        report.heard += ` ${more}`;
        if (pointed.length > 0) this.meant = pointed;
        messages.push({ role: "user", content: `The person has gone on. ${selection(pointed) ?? "Nothing is selected."}\nNEW WORDS\n"${more}"` });
      }
    }
  }

  private async carryOut(call: ToolCall, work: Work): Promise<Outcome> {
    const { report, failed, houses } = work;
    let args: Json;
    try {
      const parsed: unknown = JSON.parse(call.args || "{}");
      if (!isObject(parsed)) throw new Error();
      args = parsed;
    } catch {
      return { text: "The arguments are not a JSON object. Nothing was done.", again: true };
    }
    const fine = (text: string): Outcome => ({ text, again: false });
    switch (call.name) {
      case "change_plan":
        return this.change(args, work);
      case "show": {
        if (!VIEWS.includes(args.view as View)) return { text: `view is one of ${VIEWS.join(", ")}.`, again: true };
        const { ok, said } = this.host.show({
          view: args.view as View,
          ...(typeof args.room === "string" ? { room: args.room } : {}),
          ...(typeof args.storey === "string" ? { storey: args.storey } : {})
        });
        (ok ? report.done : failed).push(said);
        return fine(said);
      }
      case "show_when": {
        const word = (name: string): string | undefined => (typeof args[name] === "string" || typeof args[name] === "number" ? String(args[name]) : undefined);
        const asked = word("season") === "normal" ? undefined : readWhen({ season: word("season"), date: word("date"), time: word("time") });
        if (typeof asked === "string") return { text: `${asked} Nothing was changed.`, again: true };
        const { ok, said, note } = this.host.light(asked);
        (ok ? report.done : failed).push(...[said, note ?? ""].filter(Boolean));
        return fine([said, note].filter(Boolean).join("; "));
      }
      case "undo": {
        const steps = typeof args.steps === "number" ? Math.max(1, Math.round(args.steps)) : 1;
        const labels = args.redo === true ? this.store.redo(steps) : this.store.undo(steps);
        if (labels.length > 0 && this.told.length > 0) {
          // It took back what was told: what is left is told as one change.
          this.told = [];
          this.since = this.begun;
          this.placed = undefined;
        }
        const verb = args.redo === true ? "redo" : "undo";
        if (labels.length === 0) failed.push(`there is nothing to ${verb}`);
        else report.done.push(`${args.redo === true ? "redid" : "undid"} ${labels.length === 1 ? "the last step" : `${labels.length} steps`}`);
        return fine(labels.length > 0 ? `Done: ${labels.map((label) => `"${label}"`).join(", ")}` : `Nothing to ${verb}.`);
      }
      case "say":
        if (typeof args.text === "string" && args.text.trim() !== "") report.say.push(args.text.trim());
        return fine("Said.");
      case "read_spec": {
        const section = typeof args.section === "string" ? specSection(args.section) : undefined;
        return { text: section?.text ?? "There is no such section.", again: true };
      }
      case "file":
        if (args.action !== "save" && args.action !== "open" && args.action !== "new") return { text: "action is save, open or new.", again: true };
        {
          const said = await this.host.file(args.action);
          report.done.push(said);
          return fine(said);
        }
      case "find_houses": {
        if (!houses) break;
        const { text, best } = findHouses(args, houses, this.store);
        if (best) this.found = { best, step: this.store.stepId };
        return { text, again: true, searched: true };
      }
      case "place_house": {
        if (!houses) break;
        return this.place(args, houses, work);
      }
      default:
    }
    return { text: `There is no tool ${call.name}.`, again: true };
  }

  private warnings(): Diagnostic[] {
    return this.store.plan?.diagnostics.filter(({ severity }) => severity === "warning") ?? [];
  }

  private place(args: Json, houses: Houses, work: Work): Outcome {
    if (work.review && args.id !== undefined) return { text: "Not done: this is only a check of what is there.", again: false };
    const isNew = typeof args.id === "string" && args.id !== "";
    // Of a house that was only on its way to this one nothing is told.
    const before = isNew ? this.changesSince(true) : [...this.told, ...this.changesSince()];
    const text = this.store.text;
    // Turned, a warning has other words. Those that came of the person's own changes stay to be mended.
    const place = ({ code, location }: Diagnostic): string => `${code} ${location?.pointer}`;
    const own = new Set(isNew ? [] : this.warnings().filter((one) => !this.came?.has(diagnosticLine(one))).map(place));
    const placed = placeAsAsked(args, houses, this.store);
    if (!placed.ok) {
      work.failed.push(placed.failed);
      work.refused = placed.failed;
      return { text: placed.text, again: true };
    }
    work.refused = undefined;
    if (this.store.text === text) {
      work.report.done.push(...placed.done);
      return { text: placed.text, again: args.more === true };
    }
    this.told = [...before, ...placed.done];
    if (isNew) this.placed = args.id as string;
    if (isNew || this.came) this.came = new Set(this.warnings().filter((one) => !own.has(place(one))).map(diagnosticLine));
    this.since = { json: this.store.json, plan: this.store.plan };
    work.replaced = true;
    return { text: placed.text, again: args.more === true };
  }

  private change(args: Json, { failed, mended, replaced }: Work): Outcome {
    // Some answers leave out "patch" and give the plan itself.
    const patch = isObject(args.patch) ? args.patch : args;
    if (replaced && Object.keys(wrap(patch, this.store.json)).some((key) => planKeys(this.store.json).includes(key))) {
      return { text: "Not done: the house has changed since you read its plan. Write this again for the plan as it is now, if it is still wanted.", again: true };
    }
    const { ok, changes, errors, leftOut, newWarnings, kept } = this.store.apply(patch);
    if (!ok) {
      failed.push(errors[0] ?? "the change did not fit");
      return { text: `Nothing was changed: the plan would have errors.\n${errors.slice(0, 8).join("\n")}\nSend a corrected patch.`, again: true };
    }
    const collisions = newWarnings.filter(({ code }) => COLLISION.test(code));
    const lines = [changes.length > 0 ? `Changed: ${changes.map((one) => `${one.change} ${one.pointer}`).join(", ")}` : "That changed nothing."];
    if (kept.length > 0) lines.push(`Kept where the person has just put it by hand: ${kept.join(", ")}`);
    if (leftOut.length > 0) {
      failed.push(errors[0]!);
      lines.push(`Left out, because it does not fit: ${leftOut.join(", ")}`, ...errors.slice(0, 8), "Send only what was left out, corrected.");
    }
    if (collisions.length > 0) lines.push("New warnings to mend:", ...collisions.slice(0, 6).map((one) => `- ${diagnosticLine(one)}`));
    // Warnings are worth one more answer, but not while the person goes on talking.
    const collided = collisions.length > 0 && !mended && this.transcript.pending.words === 0;
    return { text: lines.join("\n"), again: leftOut.length > 0 || collided, collided };
  }
}
