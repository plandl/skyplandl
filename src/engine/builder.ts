// The loop from words to plan: takes the person's new words as they come, asks the model, and carries out each of its
// tool calls the moment it is whole. One step runs at a time; words that come meanwhile start the next one.

import { specSection } from "@plandl/core/spec";
import { changesOf } from "@plandl/core";
import type { Message, ModelClient, ToolCall } from "../shared/model.ts";
import { describeChanges, roomLines } from "./describe.ts";
import { VIEWS } from "./director.ts";
import type { View, ViewCommand } from "./director.ts";
import { waitFor } from "./pace.ts";
import { diagnosticLine, isObject } from "./plan.ts";
import type { Json, PlanStore } from "./plan.ts";
import { SYSTEM_PROMPT, TOOLS } from "./prompt.ts";
import { interrupts, quickOrder } from "./quick.ts";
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

export interface BuilderHost {
  show(command: ViewCommand): { ok: boolean; said: string };
  isRoom(words: string): boolean;
  /** What is on screen, for the model. */
  view(): string;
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
}

/** How often the model may answer in one step: the first answer, then repairs. */
const ROUNDS = 4;
/** The last words of a request may come this long after the voice asks for it; later ones begin another, ms. */
const ASKED_FOR = 500;
const REMEMBERED = 8;
const NOTES = 14;

/** Warnings about pieces in each other's way, which a change can cause and the model should mend at once. */
const COLLISION = /^(FURNITURE_OVERLAP|FURNITURE_IN_DOOR_SWING|CLEARANCE_BLOCKED|CLEARANCE_INTO_WALL|CURTAINS_BLOCKED|OPENINGS_OVERLAP|DOOR_SWINGS_COLLIDE|SLIDING_DOOR_BLOCKED|WINDOW_IN_INNER_WALL|MISPLACED_FIXTURE)$/;

interface Outcome {
  text: string;
  /** The model has to see this and answer again. */
  again: boolean;
}

export class Builder {
  private readonly store: PlanStore;
  private readonly transcript: Transcript;
  private readonly model: ModelClient;
  private readonly host: BuilderHost;
  private readonly now: () => number;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** When the voice last asked for a request to be done; -Infinity once it has been. */
  private askedAt = -Infinity;
  private running: AbortController | undefined;
  private readonly recent: { text: string; changed: boolean }[] = [];

  constructor(store: PlanStore, transcript: Transcript, model: ModelClient, host: BuilderHost, options: BuilderOptions = {}) {
    this.store = store;
    this.transcript = transcript;
    this.model = model;
    this.host = host;
    this.now = options.now ?? (() => performance.now());
    transcript.onChange((speaker) => {
      if (speaker === "person") this.heard();
    });
  }

  get busy(): boolean {
    return this.running !== undefined;
  }

  /** Nothing is being done and nothing waits. */
  get settled(): boolean {
    return !this.running && this.transcript.pending.words === 0;
  }

  private heard(): void {
    if (this.running && interrupts(this.transcript.pending.text)) this.running.abort();
    this.schedule();
  }

  /** The voice has understood a request: act on the words now, without waiting for quiet. */
  ask(): void {
    this.askedAt = this.now();
    this.schedule();
  }

  /** Stops the step being done; what it has changed so far stays, as one step to undo. */
  stop(): void {
    this.running?.abort();
    this.transcript.take();
    clearTimeout(this.timer);
  }

  private schedule(): void {
    clearTimeout(this.timer);
    if (this.running) return;
    const wait = waitFor(this.transcript.pending, this.now(), this.now() - this.askedAt < ASKED_FOR);
    if (wait === undefined) return;
    this.timer = setTimeout(() => void this.run(), wait);
  }

  private async run(): Promise<void> {
    if (this.running) return;
    this.askedAt = -Infinity;
    const words = this.transcript.take();
    if (words === "") return;
    const controller = new AbortController();
    this.running = controller;
    this.host.onState("building");
    const report: StepReport = { heard: words, done: [], failed: [], say: [], quick: false };
    const before = this.store.json;
    const planBefore = this.store.plan;
    this.store.beginStep(words);
    try {
      if (!this.quick(words, report)) await this.step(words, report, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) {
        const message = error instanceof Error ? error.message : String(error);
        report.failed.push(message);
        this.host.onError(message);
      }
    }
    this.store.endStep();
    if (!report.quick) report.done.unshift(...describeChanges(changesOf(before, this.store.json), before, this.store.json, this.store.plan, planBefore));
    // Undone steps are no steps any more: the numbers begin again.
    const undone = report.done.some((one) => /^(undid|redid|did it again)/.test(one));
    if (undone) for (const one of this.recent) one.changed = false;
    this.remember(report, controller.signal.aborted, !undone && this.store.json !== before);
    this.running = undefined;
    // The words that came meanwhile first: the voice reports when all is done.
    this.schedule();
    this.host.onReport(report);
    this.host.onState("idle");
  }

  private remember({ heard, done, failed }: StepReport, stopped: boolean, changed: boolean): void {
    const what = [...done, ...failed.map((one) => `could not: ${one}`), ...(stopped ? ["stopped by the person"] : [])];
    this.recent.push({ text: `"${heard}" -> ${what.join("; ") || "nothing"}`, changed });
    if (this.recent.length > REMEMBERED) this.recent.shift();
  }

  /** What was done lately, with how many steps back each change is. */
  private steps(): string {
    let back = this.recent.filter(({ changed }) => changed).length;
    return this.recent.map(({ text, changed }) => (changed ? `- [step ${back--}] ${text}` : `- ${text}`)).join("\n");
  }

  private quick(words: string, report: StepReport): boolean {
    const order = quickOrder(words, (room) => this.host.isRoom(room));
    if (!order) return false;
    report.quick = true;
    if (order.do === "undo" || order.do === "redo") {
      const labels = order.do === "undo" ? this.store.undo() : this.store.redo();
      if (labels.length > 0) report.done.push(order.do === "undo" ? "undid the last step" : "did it again");
      else report.failed.push(`there is nothing to ${order.do}`);
    } else if (order.do === "stop") {
      this.host.show({ view: "stop_tour" });
      report.done.push("stopped");
    } else {
      const { ok, said } = this.host.show(order.command);
      (ok ? report.done : report.failed).push(said);
    }
    return true;
  }

  private context(words: string): string {
    const { plan } = this.store;
    const warnings = plan?.diagnostics.filter(({ severity }) => severity === "warning") ?? [];
    return [
      `PLAN NOW\n${JSON.stringify(this.store.json)}`,
      `ROOMS\n${roomLines(plan)}`,
      warnings.length > 0 ? `CHECKER'S WARNINGS (a plan still being described has some)\n${warnings.slice(0, NOTES).map((one) => `- ${diagnosticLine(one)}`).join("\n")}` : "",
      `ON SCREEN: ${this.host.view()}`,
      this.recent.length > 0 ? `DONE RECENTLY (what was said -> what was done; each that changed the plan is a step for undo, the last is 1)\n${this.steps()}` : "",
      `CONVERSATION SO FAR\n${this.transcript.recent()}`,
      `NEW WORDS\n"${words}"`
    ].filter(Boolean).join("\n\n");
  }

  private async step(words: string, report: StepReport, signal: AbortSignal): Promise<void> {
    const messages: Message[] = [{ role: "system", content: SYSTEM_PROMPT }, { role: "user", content: this.context(words) }];
    let mended = false;
    for (let round = 0; round < ROUNDS; round += 1) {
      const calls: ToolCall[] = [];
      const outcomes: Promise<Outcome>[] = [];
      let last: Promise<unknown> = Promise.resolve();
      let reasoning: unknown[] | undefined;
      let failed: string[] = [];
      await this.model.ask({ messages, tools: TOOLS }, (event) => {
        if (signal.aborted) return;
        if (event.type === "usage") this.host.onCost(event.cost, event);
        else if (event.type === "reasoning") reasoning = event.details;
        else if (event.type === "call") {
          calls.push(event.call);
          // In order, each after the one before.
          const outcome = last.then(() => (signal.aborted ? { text: "Not done: the person stopped it.", again: false } : this.carryOut(event.call, report, failed, mended)));
          void outcome.then(({ text }) => this.host.onCall?.(event.call, text));
          last = outcome;
          outcomes.push(outcome);
        }
      }, signal);
      const results = await Promise.all(outcomes);
      const again = results.some((result) => result.again);
      if (!again || signal.aborted || round === ROUNDS - 1) {
        report.failed.push(...failed);
        return;
      }
      failed = [];
      mended = true;
      messages.push({
        role: "assistant",
        content: null,
        tool_calls: calls.map(({ id, name, args }) => ({ id, type: "function", function: { name, arguments: args } })),
        ...(reasoning ? { reasoning_details: reasoning } : {})
      });
      results.forEach(({ text }, index) => messages.push({ role: "tool", tool_call_id: calls[index]!.id, content: text }));
      const more = this.transcript.take();
      if (more) {
        report.heard += ` ${more}`;
        messages.push({ role: "user", content: `The person has gone on. NEW WORDS\n"${more}"` });
      }
    }
  }

  private async carryOut(call: ToolCall, report: StepReport, failed: string[], mended: boolean): Promise<Outcome> {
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
        return this.change(args, failed, mended);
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
      case "undo": {
        const steps = typeof args.steps === "number" ? Math.max(1, Math.round(args.steps)) : 1;
        const labels = args.redo === true ? this.store.redo(steps) : this.store.undo(steps);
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
      default:
        return { text: `There is no tool ${call.name}.`, again: true };
    }
  }

  private change(args: Json, failed: string[], mended: boolean): Outcome {
    // Some answers leave out "patch" and give the plan itself.
    const patch = isObject(args.patch) ? args.patch : args;
    const { ok, changes, errors, leftOut, newWarnings } = this.store.apply(patch);
    if (!ok) {
      failed.push(errors[0] ?? "the change did not fit");
      return { text: `Nothing was changed: the plan would have errors.\n${errors.slice(0, 8).join("\n")}\nSend a corrected patch.`, again: true };
    }
    const collisions = newWarnings.filter(({ code }) => COLLISION.test(code));
    const lines = [changes.length > 0 ? `Changed: ${changes.map((one) => `${one.change} ${one.pointer}`).join(", ")}` : "That changed nothing."];
    if (leftOut.length > 0) {
      failed.push(errors[0]!);
      lines.push(`Left out, because it does not fit: ${leftOut.join(", ")}`, ...errors.slice(0, 8), "Send only what was left out, corrected.");
    }
    if (collisions.length > 0) lines.push("New warnings to mend:", ...collisions.slice(0, 6).map((one) => `- ${diagnosticLine(one)}`));
    // Warnings are worth one more answer, but not while the person goes on talking.
    return { text: lines.join("\n"), again: leftOut.length > 0 || (collisions.length > 0 && !mended && this.transcript.pending.words === 0) };
  }
}
