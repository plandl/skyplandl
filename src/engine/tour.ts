// What is said of a room on a tour: two short sentences of what the plan has there, and nothing it does not have.

import type { FurnitureType, ResolvedRoom } from "@plandl/core";
import { list, metresOf, spoken } from "./describe.ts";
import { homeWord, isApartment } from "./house.ts";
import type { Places } from "./places.ts";

const PIECES: [FurnitureType, string, string][] = [
  ["FIREPLACE", "a fireplace", "fireplaces"], ["BED", "a bed", "beds"], ["COT", "a cot", "cots"], ["SOFA", "a sofa", "sofas"], ["ISLAND", "an island", "islands"], ["TABLE", "a table", "tables"], ["DESK", "a desk", "desks"],
  ["BATHTUB", "a bathtub", "bathtubs"], ["SHOWER", "a shower", "showers"], ["WARDROBE", "a wardrobe", "wardrobes"], ["WASHER", "a washing machine", "washing machines"], ["CAR", "a car", "cars"]
];
const NUMBERS = ["no", "one", "two", "three", "four", "five", "six"];
const POINTS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];

const count = (number: number): string => NUMBERS[number] ?? String(number);

/** "the living room", "bedroom 2". */
export function called(room: ResolvedRoom): string {
  const name = (room.label ?? spoken(room.name)).toLowerCase().replace(/^bath(?= \d|$)/, "bathroom");
  return /\d$/.test(name) ? name : `the ${name}`;
}

/** The windows of a room: how they are, and where they face if the plot says where north is. */
function windowsOf(places: Places, room: ResolvedRoom): string | undefined {
  const { plan, parts } = places.homeOf(room);
  const windows = plan.openings.filter((one) => one.type === "WINDOW" && parts.has(one.room) && one.storey === room.storey);
  if (windows.length === 0) return undefined;
  const sides = [...new Set(windows.map(({ side }) => side))];
  if (sides.length > 1) return `windows on ${count(sides.length)} sides`;
  const north = places.plan.plot?.north;
  const turned = { TOP: 0, RIGHT: 90, BOTTOM: 180, LEFT: 270 }[sides[0] as string];
  const faces = north === undefined || turned === undefined ? "" : ` facing ${POINTS[Math.round((((turned - north) % 360) + 360) / 45) % 8]}`;
  if (windows.length > 1) return `${count(windows.length)} windows${faces}`;
  const [{ width, tall }] = windows as [(typeof windows)[number]];
  return `a ${width >= 1800 ? "wide " : ""}window${tall ? " down to the floor" : ""}${faces}`;
}

export interface Before {
  /** Nothing was seen before it. */
  first: boolean;
  /** The storey come from. */
  storey: number;
}

export function wordsOn(places: Places, room: ResolvedRoom, { first, storey }: Before): string {
  const { plan, parts } = places.homeOf(room);
  const level = places.storeyOf(room);
  const where = level === storey ? "" : level > storey ? "Upstairs, " : "Downstairs, ";
  const size = room.innerDimensions && parts.size === 1 ? room.innerDimensions.map(metresOf).join(" by ") + " metres" : `${Math.round(room.area / 1e6)} square metres`;
  const beside = places.beside(room);
  const open = [...new Set(beside.filter((one) => one.open && one.room.type === "ROOM" && one.room.roomType !== "CIRCULATION").map((one) => called(one.room)))];
  const opening = first && room.roomType === "CIRCULATION" ? `We come in through ${called(room)}` : `${where ? `${where}this` : "This"} is ${called(room)}`;
  const furniture = plan.furniture.filter((one) => parts.has(one.room) && one.storey === room.storey);
  const pieces = PIECES.flatMap(([type, one, more]) => {
    const some = furniture.filter((piece) => piece.type === type).length;
    return some === 0 ? [] : [some === 1 ? one : `${count(some)} ${more}`];
  }).slice(0, 3);
  const out = beside.find((one) => one.room.type === "TERRACE")?.room;
  const terrace = out && `a door to ${isApartment(places.plan) ? (/terrace/i.test(out.label ?? out.name) ? "the balcony" : called(out)) : "the terrace"}`;
  const has = [...pieces, windowsOf(places, room), terrace].filter((one) => one !== undefined);
  return `${opening}, ${size}${open.length > 0 ? `, open to ${list(open)}` : ""}.${has.length > 0 ? ` It has ${list(has)}.` : ""}`;
}

/** At the end of a tour, of what there was to see. */
export function wordsAtEnd(places: Places, storey?: number): string {
  const { left } = places.onTour(storey);
  const what = storey === undefined ? `the ${homeWord(places.plan)}` : "this storey";
  if (left.length === 0) return `That was the whole of ${what}.`;
  const names = left.length > 3 ? `${count(left.length)} small rooms` : list(left.map(called));
  return `That was ${what}. I left out ${names}.`;
}
