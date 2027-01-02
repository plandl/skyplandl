// Where to stand in a plan and what to look at there, and the way from room to room. Plan millimetres; headings in degrees
// anticlockwise from the drawing's +X, as @plandl/viewer's walkIn takes them, unless radians are said.

import { buildScene, WalkWorld } from "@plandl/3d";
import { allSpaces, groundStorey, storeyNames } from "@plandl/core";
import type { ResolvedPlan, ResolvedRoom } from "@plandl/core";
import type { FurnitureType, Point, RoomType } from "@plandl/core";
import { turnBetween } from "./flight.ts";
import { housesOf, isApartment } from "./house.ts";
import { evenly, Tiles, Ways } from "./way.ts";
import type { Step } from "./way.ts";

export interface Spot {
  storey: number;
  x: number;
  y: number;
  heading: number;
  /** On a plot, the building one stands in. */
  house?: string;
}

type Bounds = ResolvedRoom["bounds"];

/** The way into a room, where one stops in it, and the headings, radians, from which what it has is seen, the best first. */
export interface Arrival {
  path: Step[];
  looks: number[];
  /** Nobody can walk there: it is flown to in a straight line. */
  straight: boolean;
}

/** A window, a piece of furniture or a corner, and how much it is worth seeing. */
interface Sight extends Point {
  worth: number;
}

const DEGREES = 180 / Math.PI;
/** As far to each side as is seen at once, radians. */
const HALF_VIEW = 0.72;
/** Rooms no larger than this, mm², are looked into from by the door. */
const SMALL = 7e6;
const WORTH: Partial<Record<FurnitureType, number>> = { BED: 3, FIREPLACE: 3, SOFA: 2.5, ISLAND: 2, TABLE: 2, DESK: 2, BATHTUB: 2, SHOWER: 1.5, CABINET: 1, SINK: 1, COOKTOP: 1, WARDROBE: 1, CAR: 1 };
/** How much further off a kind of room seems when the next one of a tour is chosen, mm: the rooms one lives in come first. */
const LATER: Partial<Record<RoomType, number>> = { DINING: 1500, KITCHEN: 4000, BEDROOM: 9000, OFFICE: 9000, BATHROOM: 9000, WC: 10000, SAUNA: 10000, STORAGE: 12000, UTILITY: 12000, GARAGE: 16000 };
const OTHER_STOREY = 24000;
const BELOW_GROUND = 40000;
/** Rooms a tour of a house with more than so many others leaves out. */
const MINOR: ReadonlySet<RoomType | undefined> = new Set<RoomType>(["WC", "STORAGE", "UTILITY"]);
const ENOUGH = 6;

const contains = ({ minX, maxX, minY, maxY }: Bounds, x: number, y: number): boolean => x >= minX && x <= maxX && y >= minY && y <= maxY;
const normal = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const whole = (room: ResolvedRoom): string => room.compound || room.name;

interface Doorway {
  rooms: [string, string];
  storey: number;
  x: number;
  y: number;
  /** Nothing shuts it. */
  open: boolean;
}

export class Places {
  readonly plan: ResolvedPlan;
  private readonly world: WalkWorld;
  private readonly tiles: Tiles;
  private readonly ways: Ways;
  readonly indoors: (x: number, y: number) => boolean;
  private readonly elevations: number[];
  private readonly sights = new Map<string, Sight[]>();
  /** Where each room can be stood in, found once. */
  private readonly spots = new Map<ResolvedRoom, Spot | undefined>();
  /** The storeys of each house, lowest first, and the house a room is in. */
  private readonly storeys = new Map<string | undefined, string[]>();
  private readonly houses = new Map<ResolvedRoom, string | undefined>();
  private readonly main: { name: string | undefined; plan: ResolvedPlan } | undefined;
  readonly rooms: ResolvedRoom[];
  private readonly doorways: Doorway[] = [];

  constructor(plan: ResolvedPlan) {
    this.plan = plan;
    const scene = buildScene(plan);
    this.world = new WalkWorld(scene);
    this.elevations = scene.storeys.map(({ elevation }) => elevation);
    this.rooms = [];
    const indoors: Bounds[] = [];
    this.tiles = new Tiles(scene);
    this.indoors = (x, y) => indoors.some((bounds) => contains(bounds, x, y));
    this.ways = new Ways(this.tiles, this.indoors);
    // On a plot everything is where it is drawn: each house moved to its place on the land.
    for (const { name, plan: house, offset } of housesOf(plan)) {
      this.main ??= { name, plan: house };
      this.storeys.set(name, storeyNames(house));
      const spaces = allSpaces(house);
      for (const room of spaces) {
        const { minX, maxX, minY, maxY } = room.bounds;
        const bounds = { minX: minX + offset.x, maxX: maxX + offset.x, minY: minY + offset.y, maxY: maxY + offset.y };
        if (room.type !== "TERRACE") indoors.push(bounds);
        if (room.type !== "ROOM" && room.type !== "TERRACE") continue;
        const here = name === undefined ? room : { ...room, bounds };
        this.rooms.push(here);
        this.houses.set(here, name);
      }
      const parts = new Map(spaces.map((room) => [room.name, whole(room)]));
      for (const link of house.connections) {
        const opening = house.openings.find((one) => one.type !== "WINDOW" && one.location.line === link.location.line && one.storey === link.storey);
        if (!opening) continue;
        const rooms = link.rooms.map((one) => (one === "OUTSIDE" ? one : this.wholeIn(name, parts.get(one) ?? one))) as [string, string];
        const { start, end } = opening;
        this.doorways.push({ rooms, storey: this.index(name, link.storey), x: (start.x + end.x) / 2 + offset.x, y: (start.y + end.y) / 2 + offset.y, open: opening.type === "OPENING" });
      }
      const see = (part: string, points: readonly Point[], worth: number): void => {
        const key = this.wholeIn(name, parts.get(part) ?? part);
        const middle = { x: points.reduce((sum, { x }) => sum + x, 0) / points.length + offset.x, y: points.reduce((sum, { y }) => sum + y, 0) / points.length + offset.y };
        this.sights.set(key, [...(this.sights.get(key) ?? []), { ...middle, worth }]);
      };
      for (const { type, room, start, end, width } of house.openings) if (type === "WINDOW") see(room, [start, end], width >= 1800 ? 3 : 2);
      for (const { type, room, footprint } of house.furniture) see(room, footprint, WORTH[type] ?? 0.5);
    }
  }

  private wholeIn(house: string | undefined, room: string): string {
    return house === undefined ? room : `${house}/${room}`;
  }

  /** The space a part belongs to: a merged room's parts are one room. */
  private whole(room: ResolvedRoom): string {
    return this.wholeIn(this.houses.get(room), whole(room));
  }

  private index(house: string | undefined, storey: string | undefined): number {
    return storey === undefined ? 0 : Math.max(0, (this.storeys.get(house) ?? []).indexOf(storey));
  }

  /** The storey a room is on, lowest first. */
  storeyOf(room: ResolvedRoom): number {
    return this.index(this.houses.get(room), room.storey);
  }

  /** The room as it is in this plan, given as another one had it. */
  same(room: ResolvedRoom): ResolvedRoom | undefined {
    return this.rooms.find((one) => one.name === room.name && one.storey === room.storey) ?? this.rooms.find((one) => one.name === room.name);
  }

  get groundIndex(): number {
    return this.main ? this.index(this.main.name, groundStorey(this.main.plan)?.name) : 0;
  }

  /** The room someone means: by its name, its label or its type ("the living room"), on `storey` first. */
  find(words: string, storey?: number): ResolvedRoom | undefined {
    const wanted = normal(words.replace(/^\s*(the|my|our|a)\s+/i, ""));
    if (wanted === "") return undefined;
    const bare = wanted.replace(/room$/, "");
    const score = (room: ResolvedRoom): number => {
      // What an apartment's file calls a terrace is a balcony or a loggia.
      const others = room.type === "TERRACE" && isApartment(this.plan) ? ["balcony", "loggia", "terrace"] : [];
      const names = [room.name, room.label ?? "", room.roomType ?? "", ...others].map(normal).filter(Boolean);
      if (names.slice(0, 2).includes(wanted)) return 4;
      if (names.includes(wanted) || names.some((name) => name.replace(/room$/, "") === bare)) return 3;
      return bare.length >= 3 && names.some((name) => name.includes(bare) || bare.includes(name)) ? 1 : 0;
    };
    const best = this.rooms
      .map((room) => ({ room, points: score(room) * 2 + (storey !== undefined && this.storeyOf(room) === storey ? 1 : 0) }))
      .filter(({ points }) => points >= 2)
      .sort((a, b) => b.points - a.points || b.room.area - a.room.area);
    return best[0]?.room;
  }

  /** The room a point is in. */
  at(x: number, y: number, storey: number): ResolvedRoom | undefined {
    return this.rooms.find((room) => this.storeyOf(room) === storey && contains(room.bounds, x, y));
  }

  /** Whether someone can stand at a point. */
  clear(x: number, y: number, storey: number): boolean {
    return this.world.standAt(x, y, storey) !== undefined;
  }

  /** The best place to stand in a room: open, and near its middle. */
  spotIn(room: ResolvedRoom, from?: { x: number; y: number }): Spot | undefined {
    const { minX, maxX, minY, maxY } = room.bounds;
    const storey = this.storeyOf(room);
    const middle = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
    let best: { x: number; y: number; z: number; points: number } | undefined;
    const steps = 8;
    for (let i = 1; i < steps; i += 1) {
      for (let j = 1; j < steps; j += 1) {
        const x = minX + ((maxX - minX) * i) / steps;
        const y = minY + ((maxY - minY) * j) / steps;
        const world = this.tiles.at(x, y);
        const z = world.standAt(x, y, storey);
        if (z === undefined) continue;
        const points = world.clearance(x, y, z, 700) - 0.15 * Math.hypot(x - middle.x, y - middle.y);
        if (!best || points > best.points) best = { x, y, z, points };
      }
    }
    if (!best) return undefined;
    // Coming in, one looks on into the room; put down in it, along its longest view.
    const ahead = from && Math.hypot(best.x - from.x, best.y - from.y) > 800 ? Math.atan2(middle.y - from.y, middle.x - from.x) : this.world.viewFrom(best.x, best.y, best.z);
    const house = this.houses.get(room);
    return { storey, x: best.x, y: best.y, heading: ahead * DEGREES, ...(house === undefined ? {} : { house }) };
  }

  /** The nearest place to a point where one can stand, within `reach`, in the same room if it can be. */
  nearest(spot: Spot, reach = 2500): Spot | undefined {
    if (this.clear(spot.x, spot.y, spot.storey)) return spot;
    const room = this.at(spot.x, spot.y, spot.storey);
    let fallback: Spot | undefined;
    for (let far = 150; far <= reach; far += 150) {
      for (let turn = 0; turn < 16; turn += 1) {
        const x = spot.x + far * Math.cos((turn * Math.PI) / 8);
        const y = spot.y + far * Math.sin((turn * Math.PI) / 8);
        if (!this.clear(x, y, spot.storey)) continue;
        if (this.at(x, y, spot.storey) === room) return { ...spot, x, y };
        fallback ??= { ...spot, x, y };
      }
    }
    return fallback;
  }

  /** In front of the way in, facing the house. */
  outside(): Spot | undefined {
    const walker = this.world.entrance(this.main?.name);
    return walker && { storey: this.groundIndex, x: walker.x, y: walker.y, heading: walker.heading * DEGREES };
  }

  /** Whether a point is in the building's corridor, at an apartment's front door. */
  inCorridor(x: number, y: number): boolean {
    return this.world.inCorridor(x, y);
  }

  /** An apartment's largest balcony, and where to stand on it, looking away from the building; undefined where there is none. */
  balcony(): { room: ResolvedRoom; spot: Spot } | undefined {
    const terraces = this.rooms.filter((room) => room.type === "TERRACE").sort((a, b) => b.area - a.area);
    for (const room of terraces) {
      const spot = this.middle(room);
      if (spot) return { room, spot: { ...spot, heading: this.outwards(room) } };
    }
    return undefined;
  }

  /** The way one looks from a terrace to have no room of its storey in front: over its nearest such edge, degrees. */
  private outwards(room: ResolvedRoom): number {
    const { minX, maxX, minY, maxY } = room.bounds;
    const [x, y] = [(minX + maxX) / 2, (minY + maxY) / 2];
    const storey = this.storeyOf(room);
    const others = this.rooms.filter((one) => one.type === "ROOM" && this.storeyOf(one) === storey).map(({ bounds }) => bounds);
    const ways = [
      { heading: 0, far: maxX - x, blocked: (one: Bounds) => one.maxX > maxX && one.minY < y && one.maxY > y },
      { heading: 90, far: maxY - y, blocked: (one: Bounds) => one.maxY > maxY && one.minX < x && one.maxX > x },
      { heading: 180, far: x - minX, blocked: (one: Bounds) => one.minX < minX && one.minY < y && one.maxY > y },
      { heading: 270, far: y - minY, blocked: (one: Bounds) => one.minY < minY && one.minX < x && one.maxX > x }
    ];
    return ways.filter(({ blocked }) => !others.some(blocked)).sort((a, b) => a.far - b.far)[0]?.heading ?? this.middle(room)!.heading;
  }

  /** In the largest room with a window, looking out of it. */
  window(): Spot | undefined {
    for (const room of this.stops().sort((a, b) => b.area - a.area)) {
      const { plan, parts } = this.homeOf(room);
      const [widest] = plan.openings.filter((one) => one.type === "WINDOW" && parts.has(one.room) && one.storey === room.storey).sort((a, b) => b.width - a.width);
      const spot = widest && this.middle(room);
      if (!spot) continue;
      const at = { x: (widest.start.x + widest.end.x) / 2, y: (widest.start.y + widest.end.y) / 2 };
      return { ...spot, heading: Math.atan2(at.y - spot.y, at.x - spot.x) * DEGREES };
    }
    return undefined;
  }

  /** The height of the floor at a spot. */
  private feet({ x, y, storey }: Spot): Step {
    const level = this.elevations[storey] ?? 0;
    const floor = this.world.standAt(x, y, storey) ?? this.world.floorAt(x, y, level);
    return { x, y, z: Number.isFinite(floor) ? floor : level };
  }

  /** The spot in a room to go to when nothing more is known of it. */
  private middle(room: ResolvedRoom): Spot | undefined {
    if (!this.spots.has(room)) this.spots.set(room, this.spotIn(room));
    return this.spots.get(room);
  }

  /** Where to stand in a room to see the most of it, the best first, for someone who comes in at `door`. */
  private views(room: ResolvedRoom, door?: Point): (Step & { looks: number[] })[] {
    const { minX, maxX, minY, maxY } = room.bounds;
    const storey = this.storeyOf(room);
    const [width, depth] = [maxX - minX, maxY - minY];
    const corners = [[minX, minY], [minX, maxY], [maxX, minY], [maxX, maxY]].map(([x, y]) => ({ x: x!, y: y!, worth: 0.6 }));
    const sights = [...(this.sights.get(this.whole(room)) ?? []), ...corners];
    const small = room.area <= SMALL;
    const [columns, rows] = [Math.max(4, Math.min(12, Math.round(width / 450))), Math.max(4, Math.min(12, Math.round(depth / 450)))];
    const found: (Step & { looks: number[]; points: number })[] = [];
    for (let i = 1; i < columns; i += 1) {
      for (let j = 1; j < rows; j += 1) {
        const [x, y] = [minX + (width * i) / columns, minY + (depth * j) / rows];
        const world = this.tiles.at(x, y);
        const z = world.standAt(x, y, storey);
        if (z === undefined) continue;
        const clear = world.clearance(x, y, z, 600);
        if (clear < 220) continue;
        const seen = sights.map((sight) => {
          const far = Math.hypot(sight.x - x, sight.y - y);
          // What is at one's feet is not seen, nor much of what is beside one.
          return { heading: Math.atan2(sight.y - y, sight.x - x), worth: sight.worth * Math.max(0, Math.min(1, (far - 500) / 1700)) };
        });
        const { heading, worth, left } = best(seen);
        const looks = [heading];
        let points = worth;
        if (!small) {
          const more = best(left);
          // Another look is worth it for more than a corner.
          if (more.worth > 1 && Math.abs(turnBetween(heading, more.heading)) > 0.6) { looks.push(more.heading); points += more.worth * 0.5; }
        }
        points += clear / 1500 - (door ? (Math.hypot(door.x - x, door.y - y) / 1000) * (small ? 0.7 : 0.15) : 0);
        found.push({ x, y, z, looks, points });
      }
    }
    return found.sort((a, b) => b.points - a.points);
  }

  /** The best place to see a room from, looking at the best of it, for someone put down there. */
  viewOf(room: ResolvedRoom): Spot | undefined {
    const view = this.views(room)[0];
    if (!view) return this.middle(room);
    const house = this.houses.get(room);
    return { storey: this.storeyOf(room), x: view.x, y: view.y, heading: view.looks[0]! * DEGREES, ...(house === undefined ? {} : { house }) };
  }

  /** On foot to a spot, where there is a way. */
  wayTo(from: Spot, to: Spot): Step[] | undefined {
    return this.ways.find(this.feet(from), [this.feet(to)])?.path;
  }

  /** From where one stands into a room: on foot where there is a way, indoors if there is a fair one there. */
  arrive(from: Spot, room: ResolvedRoom): Arrival | undefined {
    const middle = this.middle(room);
    if (!middle) return undefined;
    const start = this.feet(from);
    const way = this.ways.find(start, [this.feet(middle)])?.path;
    const door = way?.find((step) => this.holds(room, step));
    const views = this.views(room, door);
    if (way) {
      for (const view of views.slice(0, 3)) {
        const path = this.ways.find(start, [view])?.path;
        if (path) return { path, looks: view.looks, straight: false };
      }
      return { path: way, looks: [middle.heading / DEGREES], straight: false };
    }
    // What stands in the room may leave only a part of it to walk to: from there, then.
    const some = this.ways.find(start, views.slice(0, 60).map((view, index) => ({ ...view, extra: index * 200 })));
    if (some) return { path: some.path, looks: views[some.goal]!.looks, straight: false };
    // Something stands in its door, or it has none: as near to it as one gets, and straight on.
    const view = views[0] ?? { ...this.feet(middle), looks: [middle.heading / DEGREES] };
    const doors = this.doorways.filter((one) => one.storey === this.storeyOf(room) && one.rooms.includes(this.whole(room))).map(({ x, y }) => ({ x, y, z: view.z }));
    const near = doors.length > 0 ? this.ways.find(start, doors, 900)?.path.slice(0, -1) : undefined;
    return { path: near && near.length > 1 ? [...near, ...this.straight(near.at(-1)!, view).slice(1)] : this.straight(start, view), looks: view.looks, straight: true };
  }

  /** Straight to a spot near by, through whatever is between. */
  straightTo(from: Spot, to: Spot): Step[] {
    return this.straight(this.feet(from), this.feet(to));
  }

  private straight(from: Step, { x, y, z }: Step): Step[] {
    return evenly([from, { x, y, z }], 100);
  }

  private holds(room: ResolvedRoom, { x, y, z }: Step): boolean {
    return contains(room.bounds, x, y) && Math.abs(z - (this.elevations[this.storeyOf(room)] ?? 0)) < 900;
  }

  /** The rooms a way goes through. */
  along(path: readonly Step[]): ResolvedRoom[] {
    return this.rooms.filter((room) => path.some((step) => this.holds(room, step)));
  }

  /** Whether a way found before the plan changed can still be gone. */
  allows(path: readonly Step[]): boolean {
    return this.ways.holds(path);
  }

  /** What a room is known by while the plan changes. */
  keyOf(room: ResolvedRoom): string {
    return `${this.storeyOf(room)} ${this.whole(room)}`;
  }

  /** The rooms a tour stops in, and those it leaves out of a large house. */
  onTour(storey?: number): { shown: ResolvedRoom[]; left: ResolvedRoom[] } {
    const all = this.stops(storey);
    const rooms = all.filter((room) => !MINOR.has(room.roomType));
    if (rooms.filter((room) => room.roomType !== "CIRCULATION").length <= ENOUGH) return { shown: all, left: [] };
    return { shown: rooms, left: all.filter((room) => MINOR.has(room.roomType)) };
  }

  /** The rooms that can be stood in, each merged one once, on one storey or on all. */
  stops(storey?: number): ResolvedRoom[] {
    const largest = new Map<string, ResolvedRoom>();
    for (const room of this.rooms) {
      if (room.type !== "ROOM" || (storey !== undefined && this.storeyOf(room) !== storey)) continue;
      const key = this.keyOf(room);
      if ((largest.get(key)?.area ?? 0) < room.area) largest.set(key, room);
    }
    return [...largest.values()].filter((room) => this.middle(room) !== undefined);
  }

  /**
   * The room a tour goes to next: the nearest on foot not seen yet, the ones to live in before the ones to sleep in and
   * those before a store, and one storey before another. A passage is not a stop but where one comes in.
   */
  next(from: Spot, seen: ReadonlySet<string>, storey?: number): ResolvedRoom | undefined {
    const all = this.onTour(storey).shown.filter((room) => !seen.has(this.keyOf(room)));
    const rooms = all.filter((room) => room.roomType !== "CIRCULATION" || seen.size === 0);
    if (rooms.length === 0) return seen.size === 0 ? all[0] : undefined;
    const ground = this.groundIndex;
    const extra = (room: ResolvedRoom): number => {
      const level = this.storeyOf(room);
      return (LATER[room.roomType ?? "LIVING"] ?? 0) + (level === from.storey ? 0 : OTHER_STOREY) + (level < ground ? BELOW_GROUND : 0);
    };
    const goals = rooms.map((room) => ({ ...this.feet(this.middle(room)!), extra: extra(room) }));
    const found = this.ways.find(this.feet(from), goals);
    if (found) return rooms[found.goal];
    return rooms.sort((a, b) => extra(a) - extra(b))[0];
  }

  /** What a room is open to, and what its doors lead to. */
  beside(room: ResolvedRoom): { room: ResolvedRoom; open: boolean }[] {
    const [here, storey] = [this.whole(room), this.storeyOf(room)];
    return this.doorways.flatMap(({ rooms, storey: level, open }) => {
      if (level !== storey || !rooms.includes(here)) return [];
      const other = this.rooms.find((one) => this.storeyOf(one) === storey && this.whole(one) === (rooms[0] === here ? rooms[1] : rooms[0]));
      return other && other !== room ? [{ room: other, open }] : [];
    });
  }

  /** The plan a room is in, and its name there. */
  homeOf(room: ResolvedRoom): { plan: ResolvedPlan; parts: ReadonlySet<string> } {
    const name = this.houses.get(room);
    const plan = housesOf(this.plan).find((house) => house.name === name)!.plan;
    return { plan, parts: new Set(this.rooms.filter((one) => this.houses.get(one) === name && this.keyOf(one) === this.keyOf(room)).map((one) => one.name)) };
  }
}

/** The heading that takes in the most, and what it leaves out. */
function best(sights: readonly { heading: number; worth: number }[]): { heading: number; worth: number; left: { heading: number; worth: number }[] } {
  let found = { heading: 0, worth: -1, left: [] as { heading: number; worth: number }[] };
  for (let turn = 0; turn < 24; turn += 1) {
    const heading = (turn * Math.PI) / 12;
    // What is in the middle of the view counts for more than what is at its edge.
    const share = (one: { heading: number }): number => { const off = Math.abs(turnBetween(heading, one.heading)); return off > HALF_VIEW ? 0 : 1 - 0.3 * (off / HALF_VIEW); };
    const worth = sights.reduce((sum, one) => sum + one.worth * share(one), 0);
    if (worth > found.worth) found = { heading, worth, left: sights.filter((one) => share(one) === 0) };
  }
  return found;
}
