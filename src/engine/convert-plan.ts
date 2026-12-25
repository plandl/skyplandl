// Plans saved before the language of PlanDL 1.0 was final (31 December 2026), brought to it. They were without errors
// when they were saved, but have what the final language no longer takes: storeys in order and "basement" in place of
// "level", "size" on a plot, a shower's "walk_in", names such as "main bedroom", words in capitals.
//
// This is editor/src/convert-plan.ts of plandl.com, so that a file becomes the same plan here and there: what one of them
// learns the other needs too. What could mean two things is not guessed: the plan is then left as it is, for the compiler
// to say what is wrong with it.
import { formatPlan, parsePlan, readJson } from "@plandl/core";

type Json = null | boolean | number | string | Json[] | JsonObject;
interface JsonObject { [key: string]: Json }

export interface ConvertedPlan {
  source: string;
  /** The names that changed, by the old: options among them, which a view link may name. */
  names: ReadonlyMap<string, string>;
}

/** Thrown inside this file when a plan could mean two things. */
class Unclear extends Error {}

const isObject = (value: Json | undefined): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value);
const kindOf = (key: string): string => key.split(":")[0]!;
const nameOf = (key: string): string => key.split(":")[1] ?? "";
const pairsOf = (key: string): string[] => key.split(":").slice(2);

/** Kinds whose names other objects point at. */
const NAMED = new Set(["room", "terrace", "stair", "void", "storey", "gridline", "group", "gate", "path", "carport", "pool", "plot", "building"]);
/** Of those, the ones that may be numbered instead: "path:1". */
const NUMBERED = new Set(["path", "gate"]);
/** Of those, the ones that take a "label". */
const LABELLED = new Set(["room", "terrace", "stair", "void", "storey", "group", "carport", "pool", "plot", "building"]);
const SPACES = new Set(["room", "terrace", "stair", "void"]);

/** Fields whose values are names, or a name with a side. */
const NAME_FIELDS = new Set(["wall", "merge", "between", "from", "to", "over", "x", "y", "gables", "covers", "building", "default", "access", "connects", "swings_into", "in", "name"]);
/** Of those, the ones in which "outside" is the open air, whatever a room is called. */
const TO_OUTSIDE = new Set(["between", "from", "to", "access", "connects", "swings_into", "in"]);
/** Of those, the ones that take a side alone, or a name with one. */
const ON_SIDES = new Set(["wall", "from", "to", "gables", "in"]);
/** Text, an id, or the name of a plan, which stays free: no word of the language is in them. */
const TEXT_FIELDS = new Set(["note", "label", "version", "hash", "$schema", "plan"]);

const SIDES = "TOP_LEFT|TOP_RIGHT|BOTTOM_LEFT|BOTTOM_RIGHT|TOP|BOTTOM|LEFT|RIGHT|DIAGONAL";
/** The words that were a name's too: "top" and "TOP" were one name. */
const WORDS = new Set([...SIDES.split("|"), "OUTSIDE", "START", "CENTER", "END", "BOTH", "FRONT", "BACK", "INWARD", "OUTWARD", "TRUE", "FALSE", "CEILING", "STRAIGHT", "RECTANGLE", "FREESTANDING", "ONE", "ANY"]);
const SIDE = new RegExp(`^(?:${SIDES})$`);
const EDGE = /^edge\d+$/i;
const WITH_SIDE = new RegExp(`^(.+?)_(${SIDES})$`);
const DOTTED_SIDE = new RegExp(`^(.+)\\.(${SIDES}|${SIDES.toLowerCase()})$`);

/** A name or a reference to one as the compiler read it before: "top" as TOP, "Hall.top" as Hall_TOP. */
function read(text: string): string {
  if (text === text.toLowerCase() && WORDS.has(text.toUpperCase())) return text.toUpperCase();
  const side = DOTTED_SIDE.exec(text);
  return side ? `${side[1]}_${side[2]!.toUpperCase()}` : text;
}

const isName = (name: string): boolean => /^[A-Z][A-Za-z0-9_]*(?:-[A-Za-z0-9_]+)*$/.test(name) && !WORDS.has(name) && !EDGE.test(name) && !WITH_SIDE.test(name);

/** "main bedroom" as MainBedroom, "Küche" as Kuche, "TOP" as Top; nothing for a name without a letter from A to Z. */
function spelled(name: string): string {
  const plain = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  let joined = plain.split(/[^A-Za-z0-9]+/).filter(Boolean).map((word) => word[0]!.toUpperCase() + word.slice(1)).join("").replace(/^\d+/, "");
  joined = joined.replace(/^./, (letter) => letter.toUpperCase());
  if (!isName(joined)) joined = joined.slice(0, 1) + joined.slice(1).toLowerCase();
  return isName(joined) ? joined : "";
}

/** The object with some of its fields replaced where they stand: change(field, value) gives the fields in its place. */
const replaced = (object: JsonObject, change: (field: string, value: Json) => Array<[string, Json]> | undefined): JsonObject =>
  Object.fromEntries(Object.entries(object).flatMap(([field, value]) => change(field, value) ?? [[field, value] as [string, Json]]));

/** The object with a field at its front, after its note. */
const withFirst = ({ note, ...rest }: JsonObject, first: JsonObject): JsonObject => ({ ...(note === undefined ? {} : { note }), ...first, ...rest });

/** The object with words added to its note. */
const noted = ({ note, ...rest }: JsonObject, words: string): JsonObject => ({ note: typeof note === "string" && note ? `${note} (${words})` : words, ...rest });

// -------------------------------------------------------------------------------------------------------------
// Names

interface Names {
  /** What each name is now, by its old text: those that stay are in it too. */
  byText: Map<string, string>;
  /** The same by how the compiler read it, which a reference is looked up by. */
  byRead: Map<string, string>;
}

/** Every name the file gives and what it becomes: one text is one name throughout, so what named it still does. */
function namesOf(json: JsonObject): Names {
  const found = new Map<string, string>();
  const visit = (object: JsonObject): void => {
    for (const [key, value] of Object.entries(object)) {
      if (!isObject(value)) continue;
      const [kind, name = ""] = [kindOf(key), nameOf(key)];
      const add = (text: string, what: string): void => {
        if (text && !found.has(text)) found.set(text, what);
      };
      if (NAMED.has(kind) && !(NUMBERED.has(kind) && /^\d*$/.test(name))) add(name, kind);
      pairsOf(key).forEach((text, index) => add(text, index % 2 === 0 ? "group" : "option"));
      visit(value);
    }
  };
  visit(json);

  const byText = new Map<string, string>();
  const byRead = new Map<string, string>();
  const taken = new Set([...found.keys()].filter(isName));
  for (const [text, kind] of found) {
    if (EDGE.test(text)) throw new Unclear("a name that is a plot's side");
    let name = text;
    if (!isName(text)) {
      const wanted = spelled(text);
      const base = wanted || kind[0]!.toUpperCase() + kind.slice(1);
      name = wanted || `${base}1`;
      for (let n = 2; taken.has(name); n += 1) name = `${base}${n}`;
      taken.add(name);
    }
    if (byRead.has(read(text))) throw new Unclear("two names that were read as one");
    byText.set(text, name);
    byRead.set(read(text), name);
  }
  return { byText, byRead };
}

/** A reference with the names as they are now, and the language's words in it lowercase. */
function reference(field: string, text: string, names: Names): string {
  const as = read(text);
  const known = names.byRead.get(as);
  const side = WITH_SIDE.exec(as);
  const owner = side ? names.byRead.get(side[1]!) : undefined;
  if (as === "OUTSIDE" && TO_OUTSIDE.has(field)) return "outside";
  if (EDGE.test(text)) return text.toLowerCase();
  if (SIDE.test(as) && ON_SIDES.has(field)) {
    if (known !== undefined && field !== "wall") throw new Unclear("a side that is a name too");
    return as.toLowerCase();
  }
  if (known !== undefined) {
    if (owner !== undefined) throw new Unclear("a name that is another's side");
    return known;
  }
  if (side) return `${owner ?? side[1]!}.${side[2]!.toLowerCase()}`;
  return SIDE.test(as) || as === "OUTSIDE" ? as.toLowerCase() : text;
}

/** A value's words lowercase, and its names as they are now. */
function reworded(field: string, value: Json, names: Names, given: ReadonlySet<string>): Json {
  if (Array.isArray(value)) return value.map((entry) => reworded(field, entry, names, given));
  if (typeof value !== "string" || TEXT_FIELDS.has(field)) return value;
  if (NAME_FIELDS.has(field)) return reference(field, value, names);
  if (value === "TRUE" || value === "FALSE") return value === "TRUE";
  return /^[A-Z][A-Z0-9_]*$/.test(value) && !given.has(value) ? value.toLowerCase() : value;
}

/** An option's old name with no letter to keep: options have no label, so their group's note has it. */
interface OptionWords { group: string; now: string; was: string }

function renamed(object: JsonObject, names: Names, given: ReadonlySet<string>, lost: OptionWords[]): JsonObject {
  const next = Object.fromEntries(Object.entries(object).map(([key, value]): [string, Json] => {
    if (!isObject(value)) return [key, reworded(key, value, names, given)];
    let inner = renamed(value, names, given, lost);
    const [kind, name = "", ...pairs] = key.split(":");
    const now = NAMED.has(kind!) ? names.byText.get(name) ?? name : name;
    if (now !== name && LABELLED.has(kind!) && inner.label === undefined) inner = withFirst(inner, { label: name });
    // A name with no letter to keep and no label to go to stays in a note.
    else if (now !== name && !LABELLED.has(kind!) && !spelled(name)) inner = noted(inner, name);
    pairs.forEach((option, index) => {
      if (index % 2 === 1 && !spelled(option)) lost.push({ group: names.byText.get(pairs[index - 1]!)!, now: names.byText.get(option)!, was: option });
    });
    return [key.includes(":") ? [kind, now, ...pairs.map((text) => names.byText.get(text) ?? text)].join(":") : key, inner];
  }));
  if (Object.keys(next).length < Object.keys(object).length) throw new Unclear("two objects with one key");
  return next;
}

// -------------------------------------------------------------------------------------------------------------
// The parts of a plan and a plot

/** "walk_in":"start" as "shape":"walk_in","entry":"start", and so on. */
function fixture(kind: string, object: JsonObject): JsonObject {
  const ends: Record<string, string> = { quadrant: "corner", pentagon: "corner", ...(kind === "shower" ? { walk_in: "entry" } : {}) };
  const shapes = Object.keys(object).filter((field) => field in ends);
  // A shower's "corner" alone was a door across the corner; with a shape it is already the final language's.
  if (kind === "shower" && "corner" in object && !("shape" in object)) shapes.push("corner");
  if (shapes.length === 0) return object;
  if (shapes.length > 1 || "shape" in object) throw new Unclear("a fixture of two shapes");
  return replaced(object, (field, value) => (field === shapes[0] ? [["shape", field === "corner" ? "corner_entry" : field], [ends[field] ?? "corner", value]] : undefined));
}

/** The plan with each storey's level: its place in the order written, counted from the first that is no basement. */
function levels(plan: JsonObject): JsonObject {
  const storeys = Object.entries(plan).filter((entry): entry is [string, JsonObject] => kindOf(entry[0]) === "storey" && isObject(entry[1]));
  if (storeys.length === 0 || storeys.every(([, storey]) => "level" in storey && !("basement" in storey))) return plan;
  if (storeys.some(([, storey]) => "level" in storey)) throw new Unclear("some storeys with a level");
  const below = storeys.map(([, { basement }]) => {
    if (basement !== undefined && ![true, false, "true", "false"].includes(basement as string | boolean)) throw new Unclear("a basement that is neither");
    return basement === true || basement === "true";
  });
  const ground = below.indexOf(false);
  if (ground === -1 || below.lastIndexOf(true) > ground) throw new Unclear("a basement above the ground");
  return replaced(plan, (key, value) => {
    const index = storeys.findIndex(([each]) => each === key);
    if (index === -1) return undefined;
    const { note, label, basement: _, ...rest } = value as JsonObject;
    return [[key, { ...(note === undefined ? {} : { note }), ...(label === undefined ? {} : { label }), level: index - ground, ...rest }]];
  });
}

/** Each group's option that was written first, which the compiler picked when the group named none. */
function firstOptions(container: JsonObject): Map<string, string> {
  const first = new Map<string, string>();
  const visit = (object: JsonObject): void => {
    for (const [key, value] of Object.entries(object)) {
      if (!isObject(value)) continue;
      const pairs = pairsOf(key);
      for (let index = 0; index + 1 < pairs.length; index += 2) if (!first.has(pairs[index]!)) first.set(pairs[index]!, pairs[index + 1]!);
      visit(value);
    }
  };
  visit(container);
  return first;
}

/**
 * The container with the option each group that picks one started with: in the group's object, which may stand in one of
 * the plan's storeys, or in a new one in the container. A group is described once.
 */
function defaults(container: JsonObject, first: ReadonlyMap<string, string>): JsonObject {
  const result = { ...container };
  for (const [group, option] of first) {
    const key = `group:${group}`;
    const storey = key in result ? undefined : Object.keys(result).find((each) => kindOf(each) === "storey" && isObject(result[each]) && key in result[each]);
    const holder = storey === undefined ? result : result[storey] as JsonObject;
    const object = holder[key];
    if (object !== undefined && !isObject(object)) continue;
    if (object?.pick === "any" || object?.default !== undefined) continue;
    const said = { ...object, default: option };
    if (storey === undefined) result[key] = said;
    else result[storey] = { ...holder, [key]: said };
  }
  return result;
}

/** What is written beside a room and stands on its wall, "wall":"Living.top", written in the room. */
function movedIn(container: JsonObject): JsonObject {
  const result = { ...container };
  const spaceOf = (name: string): string | undefined => Object.keys(result).find((key) => SPACES.has(kindOf(key)) && nameOf(key) === name && pairsOf(key).length === 0);
  for (const [key, value] of Object.entries(container)) {
    if (!isObject(value) || SPACES.has(kindOf(key)) || typeof value.wall !== "string") continue;
    const [, name, side] = /^(.+)\.([a-z]+)$/.exec(value.wall) ?? [];
    const at = name === undefined ? undefined : spaceOf(name);
    const space = at === undefined ? undefined : result[at];
    if (at === undefined || side === undefined || !isObject(space)) continue;
    let free = key;
    for (let n = 2; free in space; n += 1) free = key.includes(":") ? key.replace(/^([^:]+:[^:]+)/, `$1-${n}`) : `${key}:${n}`;
    delete result[key];
    result[at] = { ...space, [free]: { ...value, wall: side } };
  }
  return result;
}

/** A pool's, carport's or building's "size" as "width" and "depth", and its plan's new id. */
function placed(object: JsonObject, hashes: ReadonlyMap<string, string>): JsonObject {
  return replaced(object, (field, value) => {
    if (field === "hash") return [[field, (typeof value === "string" && hashes.get(value)) || value]];
    if (field !== "size") return undefined;
    if (!Array.isArray(value) || value.length !== 2 || !value.every((length) => typeof length === "number") || "width" in object || "depth" in object) throw new Unclear("a size that is not a width and a depth");
    return [["width", value[0]!], ["depth", value[1]!]];
  });
}

function parts(object: JsonObject, inPlot: boolean, hashes: ReadonlyMap<string, string>): JsonObject {
  return Object.fromEntries(Object.entries(object).map(([key, value]): [string, Json] => {
    if (!isObject(value)) return [key, value];
    const kind = kindOf(key);
    // Before anything moves, for the order was where each stood.
    const first = kind === "plan" || kind === "plot" ? firstOptions(value) : undefined;
    let next = parts(value, inPlot || kind === "plot", hashes);
    if (kind === "shower" || kind === "bathtub") next = fixture(kind, next);
    if (kind === "table" && typeof next.chairs === "string") next = { ...next, chairs: [next.chairs] };
    // true was two steps.
    if ((kind === "door" || kind === "opening") && (next.steps === true || next.steps === "true")) next = { ...next, steps: 2 };
    if (inPlot && ["pool", "carport", "building"].includes(kind)) next = placed(next, hashes);
    if (kind === "plan" || kind === "storey") next = movedIn(next);
    if (kind === "plan") next = levels(next);
    if (first) next = defaults(next, first);
    return [key, next];
  }));
}

/** The options' old words, in the notes of their groups, which stand in the plan, in a storey or in the plot. */
function withOptionWords(json: JsonObject, lost: readonly OptionWords[]): JsonObject {
  if (lost.length === 0) return json;
  const inside = (container: JsonObject): JsonObject => replaced(container, (field, value) => {
    if (!isObject(value)) return undefined;
    if (kindOf(field) === "storey") return [[field, inside(value)]];
    const words = kindOf(field) === "group" ? lost.filter(({ group }) => group === nameOf(field)) : [];
    return words.length > 0 ? [[field, noted(value, [...new Set(words.map(({ now, was }) => `${now}: ${was}`))].join(", "))]] : undefined;
  });
  return Object.fromEntries(Object.entries(json).map(([key, container]): [string, Json] => [key, isObject(container) ? inside(container) : container]));
}

/**
 * A plan's or plot's text in the final language, by its text alone: undefined when it is no JSON object, when nothing in
 * it is in the old form, or when it could mean two things. `hashes` has the new id of each building's plan, by the old.
 */
export function convertText(source: string, hashes: ReadonlyMap<string, string> = new Map()): ConvertedPlan | undefined {
  const { json, diagnostics } = readJson(source);
  if (!isObject(json as Json) || diagnostics.length > 0) return undefined;
  const old = json as JsonObject;
  try {
    const names = namesOf(old);
    const given = new Set(names.byText.values());
    const lost: OptionWords[] = [];
    const converted = withOptionWords(parts(renamed(old, names, given, lost), false, hashes), lost);
    if (JSON.stringify(converted) === JSON.stringify(old)) return undefined;
    return { source: formatPlan(converted), names: new Map([...names.byText].filter(([was, now]) => was !== now)) };
  } catch (error) {
    if (error instanceof Unclear) return undefined;
    throw error;
  }
}

/** A plan's text brought to the final language, or undefined when it stays as it is: it is right, or no conversion settles what is wrong. */
export function convertPlan(source: string): string | undefined {
  const wrong = (text: string): boolean => parsePlan(text).diagnostics.some(({ severity }) => severity === "error");
  return wrong(source) ? convertText(source)?.source : undefined;
}
