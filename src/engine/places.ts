// Where to stand in a plan, and the way from room to room through its doors. Plan millimetres; headings in degrees
// anticlockwise from the drawing's +X, as @plandl/viewer's walkIn takes them.

import { buildScene, WalkWorld } from "@plandl/3d";
import { allSpaces, groundStorey, storeyNames } from "@plandl/core";
import type { ResolvedPlan, ResolvedRoom } from "@plandl/core";
import { housesOf } from "./house.ts";

export interface Spot {
  storey: number;
  x: number;
  y: number;
  heading: number;
  /** On a plot, the building one stands in. */
  house?: string;
}

type Bounds = ResolvedRoom["bounds"];

const DEGREES = 180 / Math.PI;
/** How far from a doorway's middle one stops before and after it, mm. */
const DOOR_STEP = 700;

const contains = ({ minX, maxX, minY, maxY }: Bounds, x: number, y: number): boolean => x >= minX && x <= maxX && y >= minY && y <= maxY;
const normal = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const whole = (room: ResolvedRoom): string => room.compound || room.name;

interface Doorway {
  rooms: [string, string];
  storey: number;
  x: number;
  y: number;
}

export class Places {
  readonly plan: ResolvedPlan;
  private readonly world: WalkWorld;
  /** The storeys of each house, lowest first, and the house a room is in. */
  private readonly storeys = new Map<string | undefined, string[]>();
  private readonly houses = new Map<ResolvedRoom, string | undefined>();
  private readonly main: { name: string | undefined; plan: ResolvedPlan } | undefined;
  readonly rooms: ResolvedRoom[];
  private readonly doorways: Doorway[] = [];

  constructor(plan: ResolvedPlan) {
    this.plan = plan;
    this.world = new WalkWorld(buildScene(plan));
    this.rooms = [];
    // On a plot everything is where it is drawn: each house moved to its place on the land.
    for (const { name, plan: house, offset } of housesOf(plan)) {
      this.main ??= { name, plan: house };
      this.storeys.set(name, storeyNames(house));
      const spaces = allSpaces(house);
      for (const room of spaces) {
        if (room.type !== "ROOM" && room.type !== "TERRACE") continue;
        const { minX, maxX, minY, maxY } = room.bounds;
        const here = name === undefined ? room : { ...room, bounds: { minX: minX + offset.x, maxX: maxX + offset.x, minY: minY + offset.y, maxY: maxY + offset.y } };
        this.rooms.push(here);
        this.houses.set(here, name);
      }
      const parts = new Map(spaces.map((room) => [room.name, whole(room)]));
      for (const link of house.connections) {
        const opening = house.openings.find((one) => one.type !== "WINDOW" && one.location.line === link.location.line && one.storey === link.storey);
        if (!opening) continue;
        const rooms = link.rooms.map((one) => (one === "OUTSIDE" ? one : this.wholeIn(name, parts.get(one) ?? one))) as [string, string];
        const { start, end } = opening;
        this.doorways.push({ rooms, storey: this.index(name, link.storey), x: (start.x + end.x) / 2 + offset.x, y: (start.y + end.y) / 2 + offset.y });
      }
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
      const names = [room.name, room.label ?? "", room.roomType ?? ""].map(normal).filter(Boolean);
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
        const z = this.world.standAt(x, y, storey);
        if (z === undefined) continue;
        const points = this.world.clearance(x, y, z, 900) - 0.15 * Math.hypot(x - middle.x, y - middle.y);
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

  /** The spots to pass from where one stands to a room: up to each doorway, through it, and into the room. */
  route(from: Spot, to: ResolvedRoom): Spot[] {
    const storey = this.storeyOf(to);
    const here = this.at(from.x, from.y, from.storey);
    const start = here ? this.whole(here) : "OUTSIDE";
    const goal = this.whole(to);
    const spots: Spot[] = [];
    let at = { x: from.x, y: from.y };
    if (from.storey === storey && start !== goal) {
      for (const { doorway, into } of this.doorsBetween(start, goal, storey)) {
        const sides = this.sidesOf(doorway, into);
        if (!sides) continue;
        const heading = Math.atan2(sides.after.y - sides.before.y, sides.after.x - sides.before.x) * DEGREES;
        if (Math.hypot(sides.before.x - at.x, sides.before.y - at.y) > 900) spots.push({ storey, ...sides.before, heading });
        spots.push({ storey, ...sides.after, heading });
        at = sides.after;
      }
    }
    const last = this.spotIn(to, at);
    if (last) spots.push(last);
    return spots;
  }

  private doorsBetween(start: string, goal: string, storey: number): { doorway: Doorway; into: string }[] {
    const came = new Map<string, { doorway: Doorway; from: string } | undefined>([[start, undefined]]);
    const queue = [start];
    while (queue.length > 0) {
      const at = queue.shift()!;
      if (at === goal) break;
      for (const doorway of this.doorways) {
        if (doorway.storey !== storey || !doorway.rooms.includes(at)) continue;
        const next = doorway.rooms[0] === at ? doorway.rooms[1] : doorway.rooms[0];
        if (came.has(next)) continue;
        came.set(next, { doorway, from: at });
        queue.push(next);
      }
    }
    const path: { doorway: Doorway; into: string }[] = [];
    for (let at = goal; came.get(at); at = came.get(at)!.from) path.unshift({ doorway: came.get(at)!.doorway, into: at });
    return path;
  }

  /** The spots before and after a doorway, going into the space `into`. */
  private sidesOf({ x, y, storey }: Doorway, into: string): { before: { x: number; y: number }; after: { x: number; y: number } } | undefined {
    const inside = (point: { x: number; y: number }): boolean => {
      const room = this.at(point.x, point.y, storey);
      return into === "OUTSIDE" ? room === undefined : room !== undefined && this.whole(room) === into;
    };
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const after = { x: x + dx * DOOR_STEP, y: y + dy * DOOR_STEP };
      const before = { x: x - dx * DOOR_STEP, y: y - dy * DOOR_STEP };
      if (inside(after) && !inside(before)) return { before, after };
    }
    return undefined;
  }

  /** The rooms in the order a tour takes them: from the way in, room after room, storey after storey. */
  tour(): ResolvedRoom[] {
    const order: ResolvedRoom[] = [];
    const seen = new Set<string>();
    const visit = (name: string, storey: number): void => {
      if (seen.has(name)) return;
      seen.add(name);
      const room = this.rooms.filter((one) => this.whole(one) === name).sort((a, b) => b.area - a.area)[0];
      if (room?.type === "ROOM") order.push(room);
      for (const { rooms, storey: on } of this.doorways) {
        if (on === storey && rooms.includes(name)) visit(rooms[0] === name ? rooms[1] : rooms[0], storey);
      }
    };
    const levels = [...new Set(this.rooms.map((room) => this.storeyOf(room)))].sort((a, b) => a - b);
    const ground = this.groundIndex;
    for (const level of [...levels.filter((one) => one >= ground), ...levels.filter((one) => one < ground).reverse()]) {
      seen.delete("OUTSIDE");
      visit("OUTSIDE", level);
      for (const room of this.rooms) if (this.storeyOf(room) === level) visit(this.whole(room), level);
    }
    return order;
  }
}
