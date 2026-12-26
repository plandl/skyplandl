// The way on foot from one point to another: through the doors, round the furniture and up the stairs, as WalkWorld of
// @plandl/3d has them. It is looked for on a fine grid laid over the plan, and then drawn out into an easy line.

import { WalkWorld } from "@plandl/3d";
import type { Scene3D, Solid } from "@plandl/3d";

/** Where the feet are, plan millimetres; `z` is the floor's height. */
export interface Step {
  x: number;
  y: number;
  z: number;
}

/** A place to go to; `extra` is added to the way there, mm, when the nearest of several is looked for. */
export interface Goal extends Step {
  extra?: number;
}

interface Cell extends Step {
  key: number;
  /** What each millimetre here counts for: more beside a wall, and much more out of doors. */
  cost: number;
}

/** The grid, mm: fine enough for the way through any door a person fits through. */
const GRID = 150;
/** Within this of a wall it is better to be further off, mm. */
const ROOMY = 600;
const BESIDE_WALL = 2.5;
/** Out one door and in at another is the way only where there is no fair one indoors. */
const OUT_OF_DOORS = 6;
/** So many points are looked at before a way is given up. */
const MOST = 24_000;
/** Between the points of the finished line, mm, and how often it is drawn tighter. */
const SPACING = 100;
const ROUNDS = 60;
const AROUND = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const;

const apart = (a: Step, b: Step): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** The one with the least first. */
class Queue {
  private readonly items: { at: number; cell: Cell }[] = [];

  get size(): number {
    return this.items.length;
  }

  add(at: number, cell: Cell): void {
    const { items } = this;
    let index = items.push({ at, cell }) - 1;
    while (index > 0) {
      const above = (index - 1) >> 1;
      if (items[above]!.at <= items[index]!.at) return;
      [items[above], items[index]] = [items[index]!, items[above]!];
      index = above;
    }
  }

  take(): { at: number; cell: Cell } {
    const { items } = this;
    const first = items[0]!;
    const last = items.pop()!;
    if (items.length === 0) return first;
    items[0] = last;
    for (let index = 0; ;) {
      let least = index;
      for (const below of [2 * index + 1, 2 * index + 2]) if (below < items.length && items[below]!.at < items[least]!.at) least = below;
      if (least === index) return first;
      [items[least], items[index]] = [items[index]!, items[least]!];
      index = least;
    }
  }
}

/** The side of a square of the plan, mm, and how far past it things are still in the way there. */
const TILE = 2400;
const PAST = 700;

/** The world in squares, each with only what stands near it: a plot has thousands of solids, and a point is near few. */
export class Tiles {
  private readonly scene: Scene3D;
  private readonly tiles = new Map<string, WalkWorld>();
  private readonly boxes: { solid: Solid; minX: number; maxX: number; minY: number; maxY: number }[];

  constructor(scene: Scene3D) {
    this.scene = scene;
    const boxed = scene.solids.map((solid) => {
      const [xs, ys] = [solid.footprint.map(({ x }) => x), solid.footprint.map(({ y }) => y)];
      return { solid, minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
    });
    const stairs = boxed.filter(({ solid }) => solid.kind === "stair");
    this.boxes = boxed.flatMap((box) => {
      const { solid } = box;
      // What is under a stair may stand up through it in the model, up to the ceiling: a cupboard, its walls and their
      // capping. So may the wall between two flights over their landing. A stair is there to be climbed: it is cut off.
      if (/(^|\/)stair:[^/]*:wall:/.test(solid.id)) return [];
      if (!/^(wall|post|door|furniture|roof)$/.test(solid.kind)) return [box];
      const [x, y] = [(box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2];
      const steps = stairs.filter((stair) => x >= stair.minX && x <= stair.maxX && y >= stair.minY && y <= stair.maxY);
      if (solid.kind === "roof") return solid.material === "inner-wall" && steps.length > 0 ? [] : [box];
      if (!steps.some((stair) => stair.solid.bottom > solid.bottom)) return [box];
      const over = stairs.filter((stair) => stair.minX < box.maxX && stair.maxX > box.minX && stair.minY < box.maxY && stair.maxY > box.minY && stair.solid.bottom > solid.bottom).map((stair) => stair.solid.top);
      return [{ ...box, solid: { ...solid, top: Math.min(solid.top, ...over) } }];
    });
  }

  at(x: number, y: number): WalkWorld {
    const [column, row] = [Math.floor(x / TILE), Math.floor(y / TILE)];
    const key = `${column} ${row}`;
    const known = this.tiles.get(key);
    if (known) return known;
    const [left, low] = [column * TILE - PAST, row * TILE - PAST];
    const [right, high] = [left + TILE + 2 * PAST, low + TILE + 2 * PAST];
    const near = this.boxes.filter(({ minX, maxX, minY, maxY }) => maxX >= left && minX <= right && maxY >= low && minY <= high).map(({ solid }) => solid);
    // A stair is climbed as a whole: how low its flight hangs is told from its first step.
    const solids = near.some(({ kind }) => kind === "stair") ? [...near.filter(({ kind }) => kind !== "stair"), ...this.scene.solids.filter(({ kind }) => kind === "stair")] : near;
    const world = new WalkWorld({ ...this.scene, solids });
    this.tiles.set(key, world);
    return world;
  }
}

export class Ways {
  private readonly tiles: Tiles;
  private readonly indoors: (x: number, y: number) => boolean;
  /** What was found of the grid's points, by the point and the height come from. */
  private readonly cells = new Map<string, Cell | undefined>();
  private readonly known = new Map<string, Cell>();

  constructor(tiles: Tiles, indoors: (x: number, y: number) => boolean) {
    this.tiles = tiles;
    this.indoors = indoors;
  }

  /** The grid's point, stepped onto from a floor at `z`; undefined where one cannot stand. */
  private cell(column: number, row: number, z: number): Cell | undefined {
    const from = `${column} ${row} ${Math.round(z)}`;
    if (this.cells.has(from)) return this.cells.get(from);
    const [x, y] = [column * GRID, row * GRID];
    const floor = this.floor(x, y, z);
    let cell: Cell | undefined;
    if (floor !== undefined) {
      const place = `${column} ${row} ${Math.round(floor)}`;
      cell = this.known.get(place);
      if (!cell) {
        const tight = 1 - this.tiles.at(x, y).clearance(x, y, floor, ROOMY) / ROOMY;
        cell = { x, y, z: floor, key: this.known.size, cost: (1 + BESIDE_WALL * tight * tight) * (this.indoors(x, y) ? 1 : OUT_OF_DOORS) };
        this.known.set(place, cell);
      }
    }
    this.cells.set(from, cell);
    return cell;
  }

  /** The floor one stands on at a point, come from a floor at `z`. */
  private floor(x: number, y: number, z: number): number | undefined {
    const world = this.tiles.at(x, y);
    if (!world.inYard(x, y)) return undefined;
    const floor = world.floorAt(x, y, z);
    // No further down than up: the way back is a way too.
    return Math.abs(floor - z) > 300 || world.blocked(x, y, floor) ? undefined : floor;
  }

  /** The grid's points beside one that is on none, no further off than `reach`. */
  private beside({ x, y, z }: Step, reach = 300): Cell[] {
    const found: Cell[] = [];
    const steps = Math.ceil(reach / GRID);
    for (let column = Math.floor(x / GRID) - steps; column <= Math.floor(x / GRID) + steps + 1; column += 1) {
      for (let row = Math.floor(y / GRID) - steps; row <= Math.floor(y / GRID) + steps + 1; row += 1) {
        const cell = this.cell(column, row, z);
        if (cell) found.push(cell);
      }
    }
    return found.sort((a, b) => apart(a, { x, y, z }) - apart(b, { x, y, z })).slice(0, reach > 300 ? 60 : 4);
  }

  /** The way to the goal that is the nearest on foot, or to within `reach` of it; undefined where there is none to any. */
  find(from: Step, goals: readonly Goal[], reach?: number): { goal: number; path: Step[] } | undefined {
    const ends = new Map<number, { goal: number; extra: number }[]>();
    goals.forEach((goal, index) => {
      for (const cell of this.beside(goal, reach)) ends.set(cell.key, [...(ends.get(cell.key) ?? []), { goal: index, extra: (goal.extra ?? 0) + apart(cell, goal) }]);
    });
    if (ends.size === 0) return undefined;
    const only = goals.length === 1 ? goals[0] : undefined;
    const ahead = (cell: Cell): number => (only ? apart(cell, only) : 0);
    const reached = new Map<number, { far: number; from: Cell | undefined; done?: true }>();
    const queue = new Queue();
    for (const cell of this.beside(from)) {
      const far = apart(cell, from);
      reached.set(cell.key, { far, from: undefined });
      queue.add(far + ahead(cell), cell);
    }
    let best: { goal: number; far: number; cell: Cell } | undefined;
    for (let looked = 0; queue.size > 0 && looked < MOST;) {
      const { at, cell } = queue.take();
      if (best && at >= best.far) break;
      const here = reached.get(cell.key)!;
      if (here.done) continue;
      here.done = true;
      looked += 1;
      for (const { goal, extra } of ends.get(cell.key) ?? []) if (!best || here.far + extra < best.far) best = { goal, far: here.far + extra, cell };
      const [column, row] = [Math.round(cell.x / GRID), Math.round(cell.y / GRID)];
      for (const [dx, dy] of AROUND) {
        const next = this.cell(column + dx, row + dy, cell.z);
        if (!next) continue;
        // Not across a corner.
        if (dx !== 0 && dy !== 0 && (!this.cell(column + dx, row, cell.z) || !this.cell(column, row + dy, cell.z))) continue;
        const far = here.far + apart(cell, next) * ((cell.cost + next.cost) / 2);
        const known = reached.get(next.key);
        if (known && known.far <= far) continue;
        reached.set(next.key, { far, from: cell });
        queue.add(far + ahead(next), next);
      }
    }
    if (!best) return undefined;
    const path: Step[] = [goals[best.goal]!];
    for (let cell: Cell | undefined = best.cell; cell; cell = reached.get(cell.key)!.from) path.push(cell);
    path.push(from);
    return { goal: best.goal, path: this.drawnOut(path.reverse()) };
  }

  /** The grid's corners taken out of a way, and its steps made a slope. */
  private drawnOut(path: readonly Step[]): Step[] {
    let line = evenly(this.straightened(path), SPACING);
    const last = line.length - 1;
    for (let round = 0; round < ROUNDS; round += 1) {
      line = line.map((here, index) => {
        if (index === 0 || index === last) return here;
        const [before, after] = [line[index - 1]!, line[index + 1]!];
        const [x, y] = [(before.x + after.x) / 2, (before.y + after.y) / 2];
        const floor = this.floor(x, y, here.z);
        return floor === undefined ? here : { x, y, z: floor };
      });
    }
    // The eyes go up a stair evenly, not from step to step.
    for (let round = 0; round < 30; round += 1) line = line.map((here, index) => (index === 0 || index === last ? here : { ...here, z: (line[index - 1]!.z + 2 * here.z + line[index + 1]!.z) / 4 }));
    return evenly(line, SPACING);
  }

  /** Straight on where nothing is near the line, on one floor. */
  private straightened(path: readonly Step[]): Step[] {
    const kept = [path[0]!];
    for (let at = 0; at < path.length - 1;) {
      let next = at + 1;
      for (let step = Math.min(path.length - 1, at + 60); step > next; step -= 6) if (this.open(path[at]!, path[step]!)) next = step;
      kept.push(path[next]!);
      at = next;
    }
    return kept;
  }

  private open(from: Step, to: Step): boolean {
    if (Math.abs(from.z - to.z) > 1) return false;
    const count = Math.ceil(apart(from, to) / 150);
    for (let step = 1; step < count; step += 1) {
      const [x, y] = [from.x + ((to.x - from.x) * step) / count, from.y + ((to.y - from.y) * step) / count];
      const world = this.tiles.at(x, y);
      if (world.floorAt(x, y, from.z) !== from.z || world.blocked(x, y, from.z) || world.clearance(x, y, from.z, 350) < 350) return false;
    }
    return true;
  }

  /** Whether a way found in another plan can be gone in this one. */
  holds(path: readonly Step[]): boolean {
    // Between its points the line may pass a door's jamb a little nearer than a person does.
    const slack = [[0, 0], [60, 0], [-60, 0], [0, 60], [0, -60]] as const;
    return path.every(({ x, y, z }, index) => index === 0 || slack.some(([dx, dy]) => this.floor(x + dx, y + dy, z) !== undefined));
  }
}

/** The same line with its points so far apart. */
export function evenly(line: readonly Step[], spacing: number): Step[] {
  const even = [line[0]!];
  let left = spacing;
  for (let index = 1; index < line.length; index += 1) {
    const [from, to] = [line[index - 1]!, line[index]!];
    const length = apart(from, to);
    let at = left;
    for (; at < length; at += spacing) {
      const share = at / length;
      even.push({ x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share, z: from.z + (to.z - from.z) * share });
    }
    left = at - length;
  }
  const end = line.at(-1)!;
  if (even.length > 1 && apart(even.at(-1)!, end) < spacing / 2) even.pop();
  even.push(end);
  return even;
}
