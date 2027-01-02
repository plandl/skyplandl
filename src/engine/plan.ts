// The plan on screen and its history. A patch either gives a plan the checker accepts, which becomes the plan shown,
// or changes nothing: a plan with errors never replaces the last good one.

import { changesOf, formatPlan, mergePatch, resolveSource } from "@plandl/core";
import type { Diagnostic, PlanChange, ResolvedPlan } from "@plandl/core";
import { convertPlan } from "./convert-plan.ts";
import { reconcile } from "./hand.ts";
import type { HandEdit, Move } from "./hand.ts";
import { asApartment, broughtBack, built, EMPTY_PLOT, withoutLostPaths, wrap } from "./house.ts";

export type Json = Record<string, unknown>;

export interface PatchResult {
  ok: boolean;
  /** What the patch did, object by object. */
  changes: PlanChange[];
  /** The checker's errors, for the model to repair: why nothing changed, or why an object below was left out. */
  errors: string[];
  /** Objects of the patch left out because they did not fit, by JSON Pointer. The rest of the patch was applied. */
  leftOut: string[];
  /** Warnings the plan has now and did not have before. */
  newWarnings: Diagnostic[];
  /** What the patch would have moved and the person had moved by hand meanwhile, by JSON Pointer: it stayed there. */
  kept: string[];
}

/** A plan's file, as it was written and as the compiler read it. */
export interface Version {
  text: string;
  json: Json;
  plan: ResolvedPlan;
}

/** Who changed the plan: the model, the person by hand, undo or redo; or another plan took its place. */
export type Cause = "model" | "hand" | "history" | "other";

interface HistoryEntry {
  label: string;
  /** Which step it belongs to: a move by hand in the middle of one divides it into two entries. */
  step: number;
  before: Version | undefined;
}

const EMPTY: Json = { version: "1.0", "plan:House": {} };

/** How many steps back can be undone. */
const HISTORY_LIMIT = 200;
/** How many times objects that do not fit are taken out of a patch before it is given up. */
const LEAVE_OUT_ROUNDS = 4;

export function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A diagnostic as the model reads it: where, then what to change. */
export function diagnosticLine(diagnostic: Diagnostic): string {
  const pointer = diagnostic.location?.pointer;
  return `${pointer ? `${pointer}: ` : ""}${diagnostic.message}`;
}

export function pointerKeys(pointer: string): string[] {
  return pointer.split("/").slice(1).map((key) => key.replaceAll("~1", "/").replaceAll("~0", "~"));
}

function toPointer(keys: readonly string[]): string {
  return keys.map((key) => `/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`).join("");
}

function read(text: string): { json: Json; plan: ResolvedPlan; errors: Diagnostic[] } {
  const { plan } = resolveSource(text);
  return { json: JSON.parse(text) as Json, plan, errors: plan.diagnostics.filter(({ severity }) => severity === "error") };
}

/**
 * A file with its plans put on the land, or off it for an apartment, checked. What only the land has against it is mended: a house past the fence
 * comes back inside, and a path that finds no way is taken up.
 */
export function checked(json: Json, mends: readonly Mend[] = [broughtBack, withoutLostPaths]): Version & { errors: Diagnostic[] } {
  let merged = built(asApartment(json));
  let text = formatPlan(merged);
  let found = read(text);
  for (const mend of mends) {
    const mended = found.errors.length > 0 ? mend(merged, found.plan) : undefined;
    if (!mended) continue;
    merged = mended;
    text = formatPlan(merged);
    found = read(text);
  }
  return { text, ...found };
}

export type Mend = (json: Json, plan: ResolvedPlan) => Json | undefined;

/** The spaces and the storeys, whose failure fails the whole patch; what else a patch writes can be left out. */
const STRUCTURE = /^(plan|plot|storey|room|terrace|stair|void|gridline|grid|default|group|option|bearing)(:|$)/;

/**
 * The object of the patch an error is about, if the patch can do without it: a piece of furniture, a window, a door.
 * Undefined when the error is about a room, the grid or something the patch does not write.
 */
function removable(patch: Json, pointer: string | undefined): string[] | undefined {
  if (!pointer) return undefined;
  const path: string[] = [];
  let at: unknown = patch;
  for (const key of pointerKeys(pointer)) {
    if (!isObject(at) || !(key in at)) return undefined;
    path.push(key);
    at = at[key];
    if (!STRUCTURE.test(key)) return isObject(at) ? path : undefined;
  }
  return undefined;
}

function without(patch: Json, path: readonly string[]): Json {
  const [key, ...rest] = path as [string, ...string[]];
  const copy = { ...patch };
  if (rest.length === 0) delete copy[key];
  else copy[key] = without(copy[key] as Json, rest);
  return copy;
}

/** Whether a patch writes anything at all: one emptied by leaving objects out does not. */
function writes(patch: unknown): boolean {
  return !isObject(patch) || Object.values(patch).some(writes);
}

export class PlanStore {
  private now: Version | undefined;
  private past: HistoryEntry[] = [];
  private future: HistoryEntry[] = [];
  private step: { label: string; id: number; recorded: boolean } | undefined;
  private steps = 0;
  /** What was moved by hand since the model last read the plan. */
  private byHand: HandEdit[] = [];
  /** The last step changed the plan, and nothing was undone since: it can be gone on with. */
  private goesOn = false;
  private savedText = "";
  private readonly listeners = new Set<(cause: Cause) => void>();

  /** The plan shown, as resolved by the compiler; undefined before the first room. */
  get plan(): ResolvedPlan | undefined {
    return this.now?.plan;
  }

  get json(): Json {
    return this.now?.json ?? EMPTY;
  }

  /** The plan's file, as text; "" before the first room. */
  get text(): string {
    return this.now?.text ?? "";
  }

  get unsaved(): boolean {
    return this.text !== this.savedText;
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  onChange(listener: (cause: Cause) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** What is changed until endStep() is undone together, under `label` (what the person said). Going on, it is undone
      together with the step before, if that changed anything; says whether it is. */
  beginStep(label: string, goOn = false): boolean {
    const recorded = goOn && this.goesOn;
    const id = recorded ? this.past.at(-1)!.step : ++this.steps;
    this.step = { label, id, recorded };
    return recorded;
  }

  /** The step being done, or the last one. */
  get stepId(): number {
    return this.step?.id ?? this.steps;
  }

  /** How many steps back a step's changes are, the last first; none when it changed nothing or was undone. */
  back(step: number): number[] {
    return this.past.flatMap((entry, index) => (entry.step === step ? [this.past.length - index] : [])).reverse();
  }

  /** The model is given the plan as it is now: what it writes from here on is meant for this one. */
  seen(): void {
    this.byHand = [];
  }

  /** Whether things were moved by hand since the model last read the plan. */
  get movedByHand(): boolean {
    return this.byHand.length > 0;
  }

  /** Carries out a move by hand, as a step of its own, also while the model is in the middle of one. Gives its id. */
  move({ text, json, plan, edits }: Move, label: string): number {
    const { step } = this;
    const id = ++this.steps;
    this.step = { label, id, recorded: false };
    this.byHand.push(...edits);
    this.replace({ text, json, plan }, "hand");
    // What the model goes on to change is undone apart from what it changed before.
    this.step = step && { ...step, recorded: false };
    this.goesOn = false;
    return id;
  }

  endStep(): void {
    this.goesOn = this.step?.recorded ?? false;
    this.step = undefined;
  }

  apply(input: Json): PatchResult {
    const { patch: mine, kept } = reconcile(wrap(input, this.json), this.byHand, this.json);
    let patch = mine;
    const errors: string[] = [];
    const leftOut: string[] = [];
    for (let round = 0; round <= LEAVE_OUT_ROUNDS; round += 1) {
      const found = checked(mergePatch(this.json, patch) as Json);
      if (found.errors.length === 0) {
        const changes = changesOf(this.json, found.json);
        const had = new Set(this.plan?.diagnostics.map(diagnosticLine));
        const newWarnings = found.plan.diagnostics.filter((one) => one.severity === "warning" && !had.has(diagnosticLine(one)));
        if (changes.length > 0) this.replace({ text: found.text, json: found.json, plan: found.plan });
        return { ok: true, changes, errors, leftOut, newWarnings, kept };
      }
      const paths = found.errors.map((error) => removable(patch, error.location?.pointer));
      errors.push(...found.errors.map(diagnosticLine).filter((line) => !errors.includes(line)));
      if (paths.some((path) => path === undefined)) break;
      for (const pointer of new Set(paths.map((path) => toPointer(path!)))) {
        patch = without(patch, pointerKeys(pointer));
        leftOut.push(pointer);
      }
      if (!writes(patch)) break;
    }
    return { ok: false, changes: [], errors, leftOut: [], newWarnings: [], kept };
  }

  /** Puts another file, checked already, in the place of this one, as part of the step being done. */
  put({ text, json, plan }: Version): void {
    this.replace({ text, json, plan });
    // Moves by hand were for the plan that is gone.
    this.byHand = [];
  }

  private replace(next: Version | undefined, cause: Cause = "model"): void {
    const before = this.now;
    if (!this.step?.recorded) {
      this.past.push({ label: this.step?.label ?? "", step: this.step?.id ?? ++this.steps, before });
      if (this.past.length > HISTORY_LIMIT) this.past.shift();
      if (this.step) this.step.recorded = true;
    }
    this.future = [];
    this.now = next;
    this.changed(cause);
  }

  /** Takes back the last steps; the labels of those it took back, last first. */
  undo(steps = 1): string[] {
    return this.travel(this.past, this.future, steps);
  }

  redo(steps = 1): string[] {
    return this.travel(this.future, this.past, steps);
  }

  private travel(from: HistoryEntry[], to: HistoryEntry[], steps: number): string[] {
    const labels: string[] = [];
    for (let count = 0; count < steps; count += 1) {
      const entry = from.pop();
      if (!entry) break;
      to.push({ ...entry, before: this.now });
      this.now = entry.before;
      labels.push(entry.label);
    }
    this.goesOn = false;
    this.byHand = [];
    if (this.step) this.step.recorded = false;
    if (labels.length > 0) this.changed("history");
    return labels;
  }

  /**
   * Opens a plan's file. It must check without errors; the message says what is wrong when it does not. One from before
   * the language was final is `converted`: the plan is then not what the file has.
   */
  open(source: string): { ok: true; converted: boolean } | { ok: false; message: string } {
    let text = source;
    let found: ReturnType<typeof read>;
    try {
      found = read(text);
      const now = found.errors.length > 0 ? convertPlan(text) : undefined;
      if (now !== undefined) [text, found] = [now, read(now)];
    } catch {
      return { ok: false, message: "The file is not JSON." };
    }
    if (found.errors.length > 0) return { ok: false, message: found.errors.slice(0, 3).map(diagnosticLine).join("\n") };
    this.start({ text, json: found.json, plan: found.plan });
    this.savedText = text;
    return { ok: true, converted: text !== source };
  }

  /** Nothing at all, not even land. */
  clear(): void {
    this.start(undefined);
    this.savedText = "";
  }

  /** A new plan: the empty plot, which is not worth saving until something is done with it. */
  begin(): void {
    const text = formatPlan(EMPTY_PLOT);
    const { json, plan } = read(text);
    this.start({ text, json, plan });
    this.savedText = text;
  }

  private start(version: Version | undefined): void {
    this.now = version;
    this.past = [];
    this.future = [];
    this.goesOn = false;
    this.byHand = [];
    if (this.step) this.step.recorded = false;
    this.changed("other");
  }

  saved(text = this.text): void {
    this.savedText = text;
  }

  private changed(cause: Cause): void {
    for (const listener of this.listeners) listener(cause);
  }
}

