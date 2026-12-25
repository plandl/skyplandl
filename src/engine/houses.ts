// A file of ready-made house plans, and a faceted search in it: filters go in, and out come how many houses match, how
// many have each other property and size, and the best few in a line each. The plans themselves never go to the model.

import { formatPlan } from "@plandl/core";
import { convertPlan } from "./convert-plan.ts";
import { isObject } from "./plan.ts";
import type { Json } from "./plan.ts";

/** The form of the file this app reads. */
const VERSION = 1;
const BEST = 5;

export interface HousePlan {
  id: string;
  name: string;
  description: string;
  style: string;
  storeys: number;
  bedrooms: number;
  bathrooms: number;
  /** Net floor area of all storeys, m². */
  area: number;
  shape: string;
  features: string[];
  /** Where the living room's glass looks, against the front door; left and right are one, since a plan can be mirrored. */
  living: string | undefined;
  warnings: number;
  /** The ground it takes, its terraces included, m: the shorter side and the longer. */
  ground: [number, number];
  /** The plan alone: {"version":...,"plan:House":{...}}. */
  plandl: Json;
}

/** The land as it is now, m. */
export type Land = readonly [width: number, depth: number];

/** What is kept free between a house and the fence, m, for it to count as fitting the land. */
const MARGIN = 1;

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter(isText) : isText(value) ? [value] : []);

/**
 * The ground a plan takes, m, from its grid: compiling hundreds of plans for it would take many seconds. The outer walls
 * stand past the grid's outer lines by all but half an inner wall, and terraces reach about as far.
 */
function groundOf({ grid, default: walls }: Json): [number, number] | undefined {
  if (!isObject(grid)) return undefined;
  const thickness = (key: string, usual: number): number => (isObject(walls) && isNumber(walls[key]) ? walls[key] : usual);
  const past = 2 * thickness("outer_thickness", 200) - thickness("inner_thickness", 100);
  const [width, depth] = (["lines_x", "lines_y"] as const).map((key) => (Array.isArray(grid[key]) ? grid[key].at(-1) : undefined));
  if (!isNumber(width) || !isNumber(depth)) return undefined;
  return [(Math.min(width, depth) + past) / 1000, (Math.max(width, depth) + past) / 1000];
}

export const planOf = (plandl: Json): Json | undefined => {
  const key = Object.keys(plandl).find((one) => one.startsWith("plan:"));
  return key !== undefined && isObject(plandl[key]) ? plandl[key] : undefined;
};

/** The plan of a house in the language as it is: a person's own file may be from before. It takes a moment, so only one that is placed is looked at. */
export function inThisLanguage(plandl: Json): Json {
  const now = convertPlan(formatPlan(plandl));
  return now === undefined ? plandl : (JSON.parse(now) as Json);
}

function housePlan(entry: unknown): HousePlan | undefined {
  if (!isObject(entry) || !isObject(entry.properties) || !isObject(entry.plandl)) return undefined;
  const { id, name, description, style, plandl, properties: about } = entry;
  const plan = planOf(plandl);
  const ground = plan && groundOf(plan);
  const { storeys, bedrooms, bathrooms, area, shape, orientation, check } = about;
  if (!ground || !isText(id) || !isText(name) || !isNumber(storeys) || !isNumber(bedrooms) || !isNumber(bathrooms) || !isNumber(area)) return undefined;
  const looks = isObject(orientation) ? texts(orientation.living)[0] : undefined;
  return {
    id, name, storeys, bedrooms, bathrooms, area, ground, plandl,
    description: isText(description) ? description : "",
    style: isText(style) ? style : "other",
    shape: isText(shape) ? shape : "other",
    features: texts(about.features),
    living: looks === "left" || looks === "right" ? "side" : looks,
    warnings: isObject(check) && isNumber(check.warnings) ? check.warnings : 0
  };
}

export type HousesRead = { houses: Houses; problem?: string } | { houses?: undefined; problem: string };

/** Reads the file. What is wrong with it is said in words fit to show, and never stops the app. */
export function readHouses(text: string): HousesRead {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    return { problem: "The file of house plans is damaged, so the app works without it." };
  }
  if (!isObject(file) || !isNumber(file.version) || !Array.isArray(file.plans)) return { problem: "The file of house plans is not one, so the app works without it." };
  if (file.version > VERSION) return { problem: "The file of house plans was made for a newer SkyPlanDL. Until the app is updated it works without it." };
  const plans = new Map(file.plans.map(housePlan).filter((plan) => plan !== undefined).map((plan) => [plan.id, plan]));
  if (plans.size === 0) return { problem: "There is no plan to use in the file of house plans, so the app works without it." };
  const lost = file.plans.length - plans.size;
  return { houses: new Houses([...plans.values()]), ...(lost > 0 ? { problem: `${lost} of the ${file.plans.length} plans in the file of house plans cannot be used.` } : {}) };
}

/** Least and most; either may be open. */
type Range = readonly [number, number];

const COUNTS = ["storeys", "bedrooms", "bathrooms"] as const;
const KINDS = ["style", "shape", "living"] as const;
type Facet = (typeof COUNTS)[number] | (typeof KINDS)[number];

type Test = (plan: HousePlan) => boolean;

/** Ends of the ranges that sizes are counted in. */
const SIZES = {
  area: [75, 100, 125, 150, 200, 250, 300],
  short: [8, 10, 12, 14, 16, 20],
  long: [10, 12, 14, 16, 20, 25]
} as const;

/** "[3,4]", "[null,120]" and a number alone, which is exact. */
function rangeOf(value: unknown): Range | undefined {
  if (isNumber(value)) return [value, value];
  if (!Array.isArray(value) || !value.some(isNumber)) return undefined;
  const [least, most] = value as unknown[];
  return [isNumber(least) ? least : -Infinity, isNumber(most) ? most : Infinity];
}

const within = (value: number, [least, most]: Range): boolean => value >= least && value <= most;
/** Whether a house stands on so much ground, turned if need be. */
const fits = ({ ground: [short, long] }: HousePlan, [width, depth]: Range): boolean => short <= Math.min(width, depth) && long <= Math.max(width, depth);

export const landSpace = ([width, depth]: Land): Range => [width - 2 * MARGIN, depth - 2 * MARGIN];

export class Houses {
  readonly plans: readonly HousePlan[];
  /** Every value the plans have of what can be asked for by name. */
  readonly values: { style: string[]; shape: string[]; living: string[]; features: string[] };

  constructor(plans: readonly HousePlan[]) {
    this.plans = plans;
    const all = (read: (plan: HousePlan) => readonly (string | undefined)[]): string[] => [...new Set(plans.flatMap(read))].filter(isText).sort();
    this.values = { style: all(({ style }) => [style]), shape: all(({ shape }) => [shape]), living: all(({ living }) => [living]), features: all(({ features }) => features) };
  }

  get(id: string): HousePlan | undefined {
    return this.plans.find((plan) => plan.id === id);
  }

  /** What the model reads as the answer to its search. `land` is the plot now. */
  search(args: Json, land?: Land): string {
    const tests = new Map<string, Test>();
    for (const name of COUNTS) {
      const range = rangeOf(args[name]);
      if (range) tests.set(name, (plan) => within(plan[name], range));
    }
    const area = rangeOf(args.area);
    if (area) tests.set("area", (plan) => within(plan.area, area));
    if (Array.isArray(args.fits) && args.fits.some(isNumber)) {
      // The plans the model writes are in millimetres, and so at times is this.
      const [width, depth] = args.fits.map((length: unknown) => (isNumber(length) && length >= 1000 ? length / 1000 : length));
      const space: Range = [isNumber(width) ? width : Infinity, isNumber(depth) ? depth : Infinity];
      tests.set("fits", (plan) => fits(plan, space));
    }
    for (const name of KINDS) {
      const asked = texts(args[name]);
      const unknown = asked.find((one) => !this.values[name].includes(one));
      if (unknown !== undefined) return `${name} is one of: ${this.values[name].join(", ")}. There is no "${unknown}".`;
      if (asked.length > 0) tests.set(name, (plan) => asked.includes(plan[name] ?? ""));
    }
    for (const [name, has] of [["features", true], ["without", false]] as const) {
      for (const feature of texts(args[name])) {
        if (!this.values.features.includes(feature)) return `${name} are among: ${this.values.features.join(", ")}. There is no "${feature}".`;
        tests.set(`${name} ${feature}`, (plan) => plan.features.includes(feature) === has);
      }
    }
    // Each property is counted among the houses that match everything else, so the model sees what another choice of it gives.
    const matching = (but?: string): HousePlan[] => this.plans.filter((plan) => [...tests].every(([name, test]) => name === but || test(plan)));
    const found = matching();
    const lines = [`${found.length} of ${this.plans.length} houses match.`];
    if (found.length === 0 && tests.size > 0) {
      const without = [...tests.keys()].map((name) => [name, matching(name).length] as const).filter(([, count]) => count > 0);
      lines.push(without.length > 0 ? `Without one wish there would be: ${without.map(([name, count]) => `without ${name} ${count}`).join(", ")}` : "No single wish is to blame: ask for less.");
      return lines.join("\n");
    }
    lines.push(tests.size > 0 ? "How many there would be with each value, all other wishes kept:" : "How many have each value:");
    const put = (name: string, counts: [string, number][]): void => {
      const there = counts.filter(([, count]) => count > 0);
      if (there.length > 0) lines.push(`${name}: ${there.map(([value, count]) => `${value} ${count}`).join(", ")}`);
    };
    const count = (plans: readonly HousePlan[], read: (plan: HousePlan) => string | number | undefined): [string, number][] => {
      const counts = new Map<string | number, number>();
      for (const plan of plans) {
        const value = read(plan);
        if (value !== undefined) counts.set(value, (counts.get(value) ?? 0) + 1);
      }
      return [...counts].sort(([a], [b]) => (a < b ? -1 : 1)).map(([value, many]) => [isNumber(value) ? `${value}:` : value, many]);
    };
    const NAMES: Record<Facet, string> = { storeys: "storeys", bedrooms: "bedrooms", bathrooms: "bathrooms and toilets", style: "style", shape: "shape", living: "living room looks to the" };
    for (const facet of [...COUNTS, ...KINDS]) put(NAMES[facet], count(matching(facet), (plan) => plan[facet]));
    put("features", this.values.features.map((feature) => [feature, found.filter(({ features }) => features.includes(feature)).length]));
    const sized = (ends: readonly number[], plans: readonly HousePlan[], read: (plan: HousePlan) => number): [string, number][] =>
      [...ends, Infinity].map((most, index) => {
        const least = ends[index - 1] ?? 0;
        return [most === Infinity ? `over ${least}:` : `${least}-${most}:`, plans.filter((plan) => read(plan) > least && read(plan) <= most).length];
      });
    put("floor area, m2", sized(SIZES.area, matching("area"), (plan) => plan.area));
    put("shorter side with terraces, m", sized(SIZES.short, matching("fits"), ({ ground }) => ground[0]));
    put("longer side, m", sized(SIZES.long, matching("fits"), ({ ground }) => ground[1]));
    if (land) lines.push(`fit the land as it is, ${land.map(short).join(" x ")} m: ${found.filter((plan) => fits(plan, landSpace(land))).length}`);

    const skip = isNumber(args.skip) ? Math.max(0, Math.round(args.skip)) : 0;
    const best = this.ranked(found, texts(args.words).join(" "), area, land).slice(skip, skip + BEST);
    lines.push(best.length > 0 ? `BEST${skip > 0 ? `, after the first ${skip}` : ""}` : "There are no more.", ...best.map((plan) => `- ${lineOf(plan, land)}`));
    return lines.join("\n");
  }

  /** The best first: what the words name, a floor area in the middle of what was asked, room on the land, few warnings. */
  private ranked(plans: readonly HousePlan[], words: string, area: Range | undefined, land: Land | undefined): HousePlan[] {
    const asked = words.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 2);
    const middle = area?.every(Number.isFinite) ? (area[0] + area[1]) / 2 : undefined;
    const score = (plan: HousePlan): number => {
      const text = `${plan.name} ${plan.description}`.toLowerCase();
      const named = asked.length > 0 ? asked.filter((word) => text.includes(word)).length / asked.length : 0;
      return 3 * named - (middle ? Math.abs(plan.area - middle) / middle : 0) - (land && !fits(plan, landSpace(land)) ? 1 : 0) - Math.min(plan.warnings, 20) / 40;
    };
    const scores = new Map(plans.map((plan) => [plan, score(plan)]));
    return [...plans].sort((a, b) => scores.get(b)! - scores.get(a)!);
  }
}

const short = (metres: number): string => String(Math.round(metres * 10) / 10);
const many = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;

function lineOf(plan: HousePlan, land: Land | undefined): string {
  const { id, name, storeys, bedrooms, area, ground, style, shape, features } = plan;
  const about = [many(storeys, "storey"), many(bedrooms, "bedroom"), `${Math.round(area)} m2`, `${ground.map(short).join(" x ")} m`, style, shape === "other" ? "" : shape, ...features];
  return `${id}: ${name}; ${about.filter(Boolean).join(", ")}${land && !fits(plan, landSpace(land)) ? "; too large for the land" : ""}`;
}

/** The house in a few words, for the voice: "a one-storey house with 3 bedrooms and 112 square metres". */
export function houseInWords({ name, storeys, bedrooms, area }: HousePlan): string {
  const high = ["one", "two", "three"][storeys - 1] ?? String(storeys);
  return `${name}, ${high} ${storeys === 1 ? "storey" : "storeys"}, ${many(bedrooms, "bedroom")}, ${Math.round(area)} square metres`;
}
