// The plan on screen and its history. A patch either gives a plan the checker accepts, which becomes the plan shown,
// or changes nothing: a plan with errors never replaces the last good one.

import { changesOf, formatPlan, mergePatch, resolveSource } from "@plandl/core";
import type { Diagnostic, PlanChange, ResolvedPlan } from "@plandl/core";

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
}

interface Version {
  text: string;
  json: Json;
  plan: ResolvedPlan;
}

interface HistoryEntry {
  label: string;
  before: Version | undefined;
}

const EMPTY: Json = { version: "1.0", "plan:Home": {} };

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
  private step: { label: string; recorded: boolean } | undefined;
  /** The last step changed the plan, and nothing was undone since: it can be gone on with. */
  private goesOn = false;
  private savedText = "";
  private readonly listeners = new Set<() => void>();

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

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** What is changed until endStep() is undone together, under `label` (what the person said). Going on, it is undone
      together with the step before, if that changed anything; says whether it is. */
  beginStep(label: string, goOn = false): boolean {
    const recorded = goOn && this.goesOn;
    this.step = { label, recorded };
    return recorded;
  }

  endStep(): void {
    this.goesOn = this.step?.recorded ?? false;
    this.step = undefined;
  }

  /** A patch may leave out the "plan:<name>" around it when the file has one plan. */
  private wrapped(patch: Json): Json {
    const keys = Object.keys(patch);
    if (keys.length === 0 || keys.some((key) => /^(version$|plan:|plot:)/.test(key))) return patch;
    const plans = Object.keys(this.json).filter((key) => /^(plan|plot):/.test(key));
    return plans.length === 1 ? { [plans[0]!]: patch } : patch;
  }

  apply(input: Json): PatchResult {
    let patch = this.wrapped(input);
    const errors: string[] = [];
    const leftOut: string[] = [];
    for (let round = 0; round <= LEAVE_OUT_ROUNDS; round += 1) {
      const merged = mergePatch(this.json, patch);
      const text = formatPlan(merged);
      const found = read(text);
      if (found.errors.length === 0) {
        const changes = changesOf(this.json, merged);
        const had = new Set(this.plan?.diagnostics.map(diagnosticLine));
        const newWarnings = found.plan.diagnostics.filter((one) => one.severity === "warning" && !had.has(diagnosticLine(one)));
        if (changes.length > 0) this.replace({ text, json: found.json, plan: found.plan });
        return { ok: true, changes, errors, leftOut, newWarnings };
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
    return { ok: false, changes: [], errors, leftOut: [], newWarnings: [] };
  }

  private replace(next: Version | undefined): void {
    const before = this.now;
    if (!this.step?.recorded) {
      this.past.push({ label: this.step?.label ?? "", before });
      if (this.past.length > HISTORY_LIMIT) this.past.shift();
      if (this.step) this.step.recorded = true;
    }
    this.future = [];
    this.now = next;
    this.changed();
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
      to.push({ label: entry.label, before: this.now });
      this.now = entry.before;
      labels.push(entry.label);
    }
    this.goesOn = false;
    if (this.step) this.step.recorded = false;
    if (labels.length > 0) this.changed();
    return labels;
  }

  /** Opens a plan's file. It must check without errors; the message says what is wrong when it does not. */
  open(text: string): { ok: true } | { ok: false; message: string } {
    let found: ReturnType<typeof read>;
    try {
      found = read(text);
    } catch {
      return { ok: false, message: "The file is not JSON." };
    }
    if (found.errors.length > 0) return { ok: false, message: found.errors.slice(0, 3).map(diagnosticLine).join("\n") };
    this.start({ text, json: found.json, plan: found.plan });
    this.savedText = text;
    return { ok: true };
  }

  /** A new, empty plan. */
  clear(): void {
    this.start(undefined);
    this.savedText = "";
  }

  private start(version: Version | undefined): void {
    this.now = version;
    this.past = [];
    this.future = [];
    this.goesOn = false;
    if (this.step) this.step.recorded = false;
    this.changed();
  }

  saved(text = this.text): void {
    this.savedText = text;
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}

