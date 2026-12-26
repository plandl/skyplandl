// Moving things on the drawing with the pointer. It lies over the viewer: it knows what is drawn where, takes the presses
// that hit something it can move, and leaves the others, to move the drawing, to the viewer. While something is held the
// drawing shows the plan as it would be; the plan itself changes once, when it is let go. The model may change the plan
// meanwhile: what is held is then moved in the changed plan, so both go together.

import { changesOf } from "@plandl/core";
import type { ResolvedPlan } from "@plandl/core";
import { dimensionText, renderSvg } from "@plandl/svg";
import type { ViewerHandle } from "@plandl/viewer";
import { describeChanges, named, roomName, sizeOf } from "../engine/describe.ts";
import { centreOf, endsOf, houses, lineAt, moveLine, moveTo, placedIn, read, resizeWindow, sameKeys, spacesIn } from "../engine/hand.ts";
import type { Move, Point } from "../engine/hand.ts";
import { middleOf, moveLand, moveOutdoor, outdoors } from "../engine/hand-plot.ts";
import type { Box } from "../engine/hand-plot.ts";
import type { Picked } from "../engine/builder.ts";
import type { Cause, PlanStore } from "../engine/plan.ts";
import { fromSegment, idOf, same, Selection } from "../engine/select.ts";
import type { Held } from "../engine/select.ts";
import { linesOf } from "./size-lines.ts";

interface Thing {
  held: Held;
  /** Its shape on the plan's own coordinates: an outline, a line of two points, or one point. */
  shape: Point[];
  round?: boolean;
  cursor: "grab" | "ew-resize" | "ns-resize" | "move";
  /** The storey it is on, in a plan of several. */
  storey?: string;
  /** Where it is taken to be: the point that follows the pointer. */
  at: Point;
  /** It is hit no further than this from its point, mm: the ends of a small window leave its middle free. */
  reach?: number;
  /** A handle beside the thing instead of the thing. */
  handle?: Point;
  /** What its width and depth are measured over, shown beside it while it is selected. */
  sized?: Box;
}

/** A drawing of a storey, or of the whole plan: from the plan's coordinates to the screen's. */
interface Panel {
  storey: string | undefined;
  out(point: Point): Point;
  in(point: Point): Point;
  /** Pixels in a millimetre. */
  scale: number;
}

interface Drag {
  pointer: number;
  held: Held;
  storey: string | undefined;
  from: Point;
  now: Point;
  /** From the pointer to the point that follows it, mm. */
  grip: Point;
  started: boolean;
  move?: Move;
  /** Where the drawing stood on the screen when it was taken hold of, to keep it there. */
  still: { box: string; width: string | null; height: string | null; client: Point; point: Point };
}

export interface EditorHost {
  store: PlanStore;
  viewer: ViewerHandle;
  /** Something was moved: what, in plain words, and the step it was. */
  moved(what: string, step: number): void;
  /** What is selected now, in plain words. */
  selected(name: string | undefined): void;
  /** What to point out in the 3D model: the selected thing, there or in a changed plan. */
  pointOut(held: Held | undefined): void;
  /** Where the thing being dragged is on the screen, or nothing any more. */
  held(box: DOMRect | undefined): void;
}

const NEAR = 6;
const START = 3;
const HANDLE = 13;
const SVG = "http://www.w3.org/2000/svg";

const metres = (length: number): string => `${(Math.round(length / 10) / 100).toFixed(2)} m`;
/** What is held, under the keys it has once it is moved: a door slid along its wall is written in a room then. */
function heldIn(held: Held, move: Move | undefined): Held {
  const went = held.kind === "placed" ? move?.edits.find((edit) => edit.kind === "rehomed" && sameKeys(edit.keys, held.keys)) : undefined;
  return went?.kind === "rehomed" ? { ...held, keys: went.to } as Held : held;
}
/** What is selected by a press on it: an end of a window is the window. */
const whole = (held: Held): Held => (held.kind === "end" ? { kind: "placed", house: held.house, keys: held.keys } : held);

function inside(outline: readonly Point[], { x, y }: Point): boolean {
  let within = false;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i, i += 1) {
    const [a, b] = [outline[i]!, outline[j]!];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) within = !within;
  }
  return within;
}

const size = (outline: readonly Point[]): number => Math.abs(outline.reduce((sum, a, index) => {
  const b = outline[(index + 1) % outline.length]!;
  return sum + a.x * b.y - b.x * a.y;
}, 0));

export class Editor {
  private readonly box: HTMLElement;
  private readonly host: EditorHost;
  private readonly marks: SVGSVGElement;
  private readonly tag: HTMLElement;
  private over: Held | undefined;
  private readonly selection = new Selection();
  private drag: Drag | undefined;
  /** A press the viewer may move the drawing with. Let go of where it was, it selects the room there, or nothing. */
  private tap: { held: Held | undefined; from: Point } | undefined;
  private name: string | undefined;
  private waiting = false;
  private things: { plan: ResolvedPlan; all: Thing[] } | undefined;
  private frames = new WeakMap<SVGSVGElement, Point | undefined>();
  private shown = "";
  private wasHeld = false;
  private pointedOut: { held: Held | undefined; plan: ResolvedPlan | undefined } | undefined;

  constructor(box: HTMLElement, host: EditorHost) {
    this.box = box;
    this.host = host;
    this.marks = document.createElementNS(SVG, "svg");
    this.marks.classList.add("marks");
    this.marks.setAttribute("aria-hidden", "true");
    this.tag = document.createElement("div");
    this.tag.className = "tag";
    this.tag.hidden = true;
    box.append(this.marks, this.tag);
    // Before the viewer's own, which move the drawing.
    box.addEventListener("pointerdown", (event) => this.press(event), { capture: true });
    box.addEventListener("pointermove", (event) => this.moveOver(event), { capture: true });
    box.addEventListener("pointerup", (event) => this.letGo(event), { capture: true });
    box.addEventListener("pointercancel", () => this.cancel(), { capture: true });
    box.addEventListener("pointerleave", () => { if (!this.drag) this.hover(undefined); });
    // The marks go with the drawing: zoomed, moved, turned to 3D, or in a window of another size.
    let asked = false;
    const follow = (): void => {
      if (asked) return;
      asked = true;
      requestAnimationFrame(() => { asked = false; this.draw(); });
    };
    new MutationObserver((changes) => {
      if (changes.some(({ target }) => !this.marks.contains(target) && !this.tag.contains(target) && target !== box)) follow();
    }).observe(box, { subtree: true, childList: true, attributes: true, attributeFilter: ["viewBox", "transform", "style", "hidden", "width", "height"] });
    new ResizeObserver(follow).observe(box);
  }

  get dragging(): boolean {
    return this.drag?.started ?? false;
  }

  private get chosen(): Held | undefined {
    return this.selection.held;
  }

  private set chosen(held: Held | undefined) {
    this.selection.choose(held, this.host.store.plan, this.host.store.json);
  }

  /** What was clicked in another view, or nothing. */
  select(held: Held | undefined): void {
    if (this.drag) return;
    this.chosen = held && this.find(held) ? held : undefined;
    this.draw();
  }

  /** What the person has selected or is holding, for the model. */
  picked(): Picked | undefined {
    const held = this.drag?.started ? this.drag.held : this.chosen;
    return held && this.find(held) ? { id: JSON.stringify(whole(held)), now: () => this.describe(held) } : undefined;
  }

  /** The keys to a thing, what it is, and how it is now. */
  private describe(held: Held): string | undefined {
    if (!this.find(held)) return undefined;
    const { plan, json } = this.host.store;
    const house = "house" in held && plan ? houses(plan, json).find((one) => idOf(one) === held.house) : undefined;
    const pointer = "keys" in held ? `/${held.keys.join("/")}` : held.kind === "line" ? `/${house?.key}/grid ${held.axis} line ${held.index}` : `/plot ${held.kind} ${held.index + 1}`;
    const now = held.kind === "line" ? `, at ${house && lineAt(house.plan, held)} mm` : held.kind === "room" || !("keys" in held) ? "" : `, now ${JSON.stringify(read(json, held.keys))}`;
    const size = held.kind === "room" && sizeOf(plan, held.keys.at(-1)!.replace(/^\w+:/, ""));
    return `${pointer} (${this.nameOf(held)}${size ? `, ${size}` : ""})${now}${this.drag?.started && same(this.drag.held, held) ? `, being ${held.kind === "end" ? "resized" : "moved"} right now` : ""}`;
  }

  /** The plan changed under it, by the model or by undo, or is another one. */
  changed(cause: Cause): void {
    const { plan, json } = this.host.store;
    this.things = undefined;
    if (cause === "other") this.chosen = undefined;
    if (this.drag?.started) this.preview();
    else this.selection.follow(plan, json, (held) => this.find(held) !== undefined, cause === "history");
    this.draw();
  }

  /** Lets go without moving anything, or of what was picked; says whether there was anything to let go of. */
  cancel(): boolean {
    const { drag } = this;
    if (drag) {
      this.drag = undefined;
      delete this.box.dataset.holding;
      if (drag.started) this.host.viewer.setSource(this.host.store.text);
      this.things = undefined;
      this.draw();
      return true;
    }
    if (!this.chosen) return false;
    this.chosen = undefined;
    this.draw();
    return true;
  }

  // ---- What is drawn where

  private get sheet(): SVGSVGElement | undefined {
    if (this.host.viewer.state().mode !== "2d") return undefined;
    const drawing = this.box.querySelector<HTMLElement>(".plandl-drawing");
    return drawing && !drawing.hidden ? drawing.querySelector<SVGSVGElement>(":scope > svg") ?? undefined : undefined;
  }

  /** Where the plan's (0, 0) is on the sheet, from the lines of its grid, or of the same drawing's with the grid on. */
  frame(svg: SVGSVGElement, plan: ResolvedPlan): Point | undefined {
    if (this.frames.has(svg)) return this.frames.get(svg);
    let grid: Element | null = svg.querySelector("g.plandl-grid");
    if (!grid) {
      const drawn = document.createElement("div");
      drawn.innerHTML = renderSvg(plan, { grid: true, keepGridSpace: true, gridLabels: "dimensions", labels: false });
      grid = drawn.querySelector("g.plandl-grid");
    }
    const lines = grid ? [...grid.querySelectorAll(":scope > line")] : [];
    const [across, up] = [lines[0], lines[plan.grid?.x.length ?? 0]];
    const frame = plan.grid && across && up ? { x: Number(across.getAttribute("x1")) - plan.grid.x[0]!, y: Number(up.getAttribute("y1")) + plan.grid.y[0]! } : undefined;
    this.frames.set(svg, frame);
    return frame;
  }

  private panels(plan: ResolvedPlan): Panel[] {
    const svg = this.sheet;
    const frame = svg && plan.grid && this.frame(svg, plan);
    if (!svg || !frame) return [];
    const groups: SVGGraphicsElement[] = [...svg.querySelectorAll<SVGGElement>(":scope > g.plandl-storey")];
    if (groups.length === 0) groups.push(svg);
    return groups.flatMap((group): Panel[] => {
      const matrix = group.getScreenCTM();
      if (!matrix || matrix.a === 0) return [];
      const back = matrix.inverse();
      return [{
        storey: group.getAttribute("data-storey") ?? undefined,
        scale: Math.hypot(matrix.a, matrix.b),
        out: ({ x, y }) => new DOMPoint(x + frame.x, frame.y - y).matrixTransform(matrix),
        in: ({ x, y }) => {
          const at = new DOMPoint(x, y).matrixTransform(back);
          return { x: at.x - frame.x, y: frame.y - at.y };
        }
      }];
    });
  }

  private get plan(): ResolvedPlan | undefined {
    return this.drag?.move?.plan ?? this.host.store.plan;
  }

  private all(): Thing[] {
    const { plan } = this;
    if (!plan) return [];
    if (this.things?.plan === plan) return this.things.all;
    const json = this.drag?.move?.json ?? this.host.store.json;
    const all: Thing[] = [];
    const rooms: Thing[] = [];
    // The first that is hit is taken: the small before the large, and what lies in a wall before the wall.
    for (const house of houses(plan, json)) {
      const id = idOf(house);
      const placed = placedIn(house, json);
      const ways: Thing[] = [];
      for (const one of placed.filter(({ kind }) => kind === "opening")) {
        const { start, end, faces } = one.item as Extract<typeof one.item, { start: Point }>;
        const upright = Math.abs(start.x - end.x) < 1;
        const half = Math.max(faces.inside, faces.outside, 60);
        const [dx, dy] = upright ? [half, 0] : [0, half];
        const corners = [{ x: start.x - dx, y: start.y - dy }, { x: end.x - dx, y: end.y - dy }, { x: end.x + dx, y: end.y + dy }, { x: start.x + dx, y: start.y + dy }];
        const storey = one.item.storey ? { storey: one.item.storey } : {};
        if (one.item.type === "WINDOW") {
          const ends = endsOf(one.item as Extract<typeof one.item, { start: Point }>);
          for (const end of ["low", "high"] as const) {
            const point = house.out(ends[end]);
            const across = Math.abs(house.out(ends.low).x - house.out(ends.high).x) > 1;
            ways.push({ held: { kind: "end", house: id, keys: one.keys, end }, shape: [point], at: point, cursor: across ? "ew-resize" : "ns-resize", reach: one.item.width / 4, ...storey });
          }
        }
        all.push({ held: { kind: "placed", house: id, keys: one.keys }, shape: corners.map(house.out), at: house.out(centreOf(one.item)), cursor: "grab", ...storey });
      }
      all.unshift(...ways);
      const pieces = placed.filter(({ kind }) => kind === "furniture").map((one): Thing => {
        const { footprint } = one.item as Extract<typeof one.item, { footprint: Point[] }>;
        return { held: { kind: "placed", house: id, keys: one.keys }, shape: footprint.map(house.out), at: house.out(centreOf(one.item)), cursor: "grab", ...(one.item.storey ? { storey: one.item.storey } : {}) };
      });
      all.push(...pieces.sort((a, b) => size(a.shape) - size(b.shape)));
      rooms.push(...spacesIn(house, json).map(({ keys, room }): Thing => {
        const { minX, maxX, minY, maxY } = room.bounds;
        const shape = [{ x: minX, y: minY }, { x: maxX, y: minY }, { x: maxX, y: maxY }, { x: minX, y: maxY }].map(house.out);
        return { held: { kind: "room", house: id, keys }, shape, at: house.out({ x: (minX + maxX) / 2, y: (minY + maxY) / 2 }), cursor: "grab", ...(room.storey ? { storey: room.storey } : {}) };
      }));
      const { grid } = house.plan;
      if (!grid) continue;
      const around = grid.outerBounds ?? { minX: grid.x[0]!, maxX: grid.x.at(-1)!, minY: grid.y[0]!, maxY: grid.y.at(-1)! };
      const turned = house.placement ? house.placement.rotate % 180 !== 0 : false;
      for (const axis of ["x", "y"] as const) {
        grid[axis].forEach((at, index) => {
          const ends = axis === "x" ? [{ x: at, y: Math.min(around.minY, grid.y[0]!) }, { x: at, y: Math.max(around.maxY, grid.y.at(-1)!) }] : [{ x: Math.min(around.minX, grid.x[0]!), y: at }, { x: Math.max(around.maxX, grid.x.at(-1)!), y: at }];
          const shape = ends.map(house.out);
          all.push({ held: { kind: "line", house: id, axis, index }, shape, at: shape[0]!, cursor: (axis === "x") !== turned ? "ew-resize" : "ns-resize" });
        });
      }
    }
    if (plan.plot) {
      const outside = outdoors(plan, json);
      for (const one of outside.filter(({ kind }) => kind === "building")) {
        const building = one.keys[1]!.startsWith("building");
        const corner = { x: Math.max(...one.outline.map(({ x }) => x)), y: Math.max(...one.outline.map(({ y }) => y)) };
        all.unshift({ held: { kind: "outdoor", keys: one.keys }, shape: one.outline, at: middleOf(one), cursor: "move", ...(building ? { handle: corner } : {}), ...(one.sized ? { sized: one.sized } : {}) });
      }
      const garden = outside.filter(({ kind }) => kind !== "building").map((one): Thing => ({ held: { kind: "outdoor", keys: one.keys }, shape: one.outline, round: one.round, at: middleOf(one), cursor: "grab" }));
      all.push(...garden.sort((a, b) => size(a.shape) - size(b.shape)));
      plan.plot.points.forEach((point, index) => all.unshift({ held: { kind: "corner", index }, shape: [point], at: point, cursor: "move" }));
      plan.plot.edges.forEach(({ start, end }, index) => all.push({ held: { kind: "edge", index }, shape: [start, end], at: start, cursor: Math.abs(end.y - start.y) > Math.abs(end.x - start.x) ? "ew-resize" : "ns-resize" }));
    }
    // Under all that stands in them.
    all.push(...rooms.sort((a, b) => size(a.shape) - size(b.shape)));
    this.things = { plan, all };
    return all;
  }

  private find(held: Held): Thing | undefined {
    return this.all().find((one) => same(one.held, held));
  }

  /** What is under a point of the screen, and the panel it is on. */
  private under(client: Point): { thing: Thing; panel: Panel; point: Point } | undefined {
    const { plan } = this;
    if (!plan) return undefined;
    for (const panel of this.panels(plan)) {
      const point = panel.in(client);
      const near = NEAR / panel.scale;
      for (const thing of this.all()) {
        if (thing.storey !== undefined && panel.storey !== undefined && thing.storey !== panel.storey) continue;
        const { shape } = thing;
        const hit = thing.handle
          ? Math.hypot(client.x - this.handleAt(thing, panel).x, client.y - this.handleAt(thing, panel).y) <= HANDLE
          : shape.length === 1
            ? Math.hypot(point.x - shape[0]!.x, point.y - shape[0]!.y) <= Math.min(near * 1.6, thing.reach ?? Infinity)
            : shape.length === 2
              ? fromSegment(shape[0]!, shape[1]!, point) <= near
              : thing.round
                ? Math.hypot(point.x - thing.at.x, point.y - thing.at.y) <= Math.max(near, Math.sqrt(size(shape) / 2) / 2)
                : inside(shape, point) || shape.some((corner, index) => fromSegment(corner, shape[(index + 1) % shape.length]!, point) <= near / 3);
        if (hit) return { thing, panel, point };
      }
    }
    return undefined;
  }

  /** A house is taken by a handle at its corner: a press inside it is for its rooms. */
  private handleAt({ handle }: Thing, panel: Panel): Point {
    const { x, y } = panel.out(handle!);
    return { x: x + HANDLE, y: y - HANDLE };
  }

  // ---- The pointer

  private get walkArmed(): boolean {
    return this.box.querySelector(".plandl-walk-armed") !== null;
  }

  private press(event: PointerEvent): void {
    if (event.button !== 0 || !event.isPrimary || this.drag || this.walkArmed) return;
    if (!(event.target as Element).closest(".plandl-drawing")) return;
    const client = { x: event.clientX, y: event.clientY };
    const found = this.under(client);
    if (!found || found.thing.held.kind === "room") {
      this.tap = { held: found?.thing.held, from: client };
      return;
    }
    // Not the viewer's to move the drawing with.
    event.preventDefault();
    event.stopPropagation();
    if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) document.activeElement.blur();
    this.box.setPointerCapture(event.pointerId);
    const { thing, panel, point } = found;
    const svg = this.sheet!;
    this.drag = {
      pointer: event.pointerId,
      held: thing.held,
      storey: panel.storey,
      from: client,
      now: client,
      grip: { x: thing.at.x - point.x, y: thing.at.y - point.y },
      started: false,
      still: { box: svg.getAttribute("viewBox")!, width: svg.getAttribute("width"), height: svg.getAttribute("height"), client: panel.out(point), point }
    };
    this.over = thing.held;
    this.draw();
  }

  private moveOver(event: PointerEvent): void {
    const client = { x: event.clientX, y: event.clientY };
    const { drag } = this;
    if (!drag) {
      if (event.buttons === 0) this.hover(this.walkArmed || !(event.target as Element).closest?.(".plandl-drawing") ? undefined : this.under(client)?.thing);
      return;
    }
    if (event.pointerId !== drag.pointer) return;
    event.stopPropagation();
    drag.now = client;
    if (!drag.started && Math.hypot(client.x - drag.from.x, client.y - drag.from.y) < START) return;
    if (!drag.started) {
      drag.started = true;
      this.chosen = whole(drag.held);
      this.box.dataset.holding = "";
    }
    if (this.waiting) return;
    this.waiting = true;
    requestAnimationFrame(() => {
      this.waiting = false;
      if (this.drag?.started) this.preview();
    });
  }

  private letGo(event: PointerEvent): void {
    const { drag, tap } = this;
    this.tap = undefined;
    if (!drag && tap && Math.hypot(event.clientX - tap.from.x, event.clientY - tap.from.y) < START) {
      this.chosen = tap.held;
      this.draw();
    }
    if (!drag || event.pointerId !== drag.pointer) return;
    event.stopPropagation();
    if (!drag.started) {
      // A press alone selects it, for "make this wider".
      this.drag = undefined;
      this.chosen = whole(drag.held);
      this.draw();
      return;
    }
    drag.now = { x: event.clientX, y: event.clientY };
    this.preview();
    const { move } = drag;
    if (!move) {
      this.cancel();
      return;
    }
    const what = this.told(drag.held, move);
    this.drag = undefined;
    this.things = undefined;
    delete this.box.dataset.holding;
    const step = this.host.store.move(move, what);
    this.host.moved(what, step);
    this.draw();
  }

  private hover(under: Thing | undefined): void {
    const thing = under?.held.kind === "room" ? undefined : under;
    this.over = thing?.held;
    if (thing) this.box.dataset.over = thing.cursor;
    else delete this.box.dataset.over;
    this.draw();
  }

  /** Shows the plan as it would be with the thing where the pointer has it. */
  private preview(): void {
    const drag = this.drag!;
    const { store, viewer } = this.host;
    const { plan, json } = store;
    if (!plan) return;
    // The pointer's place is counted from where the drawing stood, whatever has been drawn since.
    const { scale } = this.panels(this.plan!).find(({ storey }) => storey === drag.storey) ?? this.panels(this.plan!)[0] ?? { scale: 0 };
    if (scale === 0) return;
    const target = {
      x: drag.still.point.x + (drag.now.x - drag.still.client.x) / scale + drag.grip.x,
      y: drag.still.point.y - (drag.now.y - drag.still.client.y) / scale + drag.grip.y
    };
    const move = this.moved(plan, json, drag.held, target);
    drag.move = move;
    this.things = undefined;
    viewer.setSource(move?.text ?? store.text);
    this.keepStill(drag, move?.plan ?? plan, move?.shift ?? { x: 0, y: 0 });
    this.draw();
  }

  private moved(plan: ResolvedPlan, json: PlanStore["json"], held: Held, target: Point): Move | undefined {
    if (held.kind === "room") return undefined;
    if (held.kind === "placed" || held.kind === "line" || held.kind === "end") {
      const house = houses(plan, json).find((one) => idOf(one) === held.house);
      if (!house) return undefined;
      const point = house.in(target);
      if (held.kind === "end") return resizeWindow(house, json, held.keys, held.end, point);
      return held.kind === "placed" ? moveTo(house, json, held.keys, point) : moveLine(house, json, held, point[held.axis]);
    }
    if (held.kind === "outdoor") return moveOutdoor(plan, json, held.keys, target);
    const from = plan.plot?.points[held.index];
    return from && moveLand(plan, json, held.index, held.kind === "edge", { x: target.x - from.x, y: target.y - from.y });
  }

  /** The drawing is fitted to the sheet anew each time; while something is held it has to stay where it is. */
  private keepStill({ still, storey }: Drag, plan: ResolvedPlan, shift: Point): void {
    const svg = this.sheet;
    if (!svg) return;
    svg.style.overflow = "visible";
    svg.setAttribute("viewBox", still.box);
    for (const side of ["width", "height"] as const) if (still[side] !== null) svg.setAttribute(side, still[side]);
    const panel = this.panels(plan).find((one) => one.storey === storey) ?? this.panels(plan)[0];
    if (!panel) return;
    const now = panel.out({ x: still.point.x + shift.x, y: still.point.y + shift.y });
    const [x, y, width, height] = still.box.split(/[\s,]+/).map(Number) as [number, number, number, number];
    svg.setAttribute("viewBox", `${x + (now.x - still.client.x) / panel.scale} ${y + (now.y - still.client.y) / panel.scale} ${width} ${height}`);
  }

  // ---- In words

  private nameOf(held: Held): string {
    const { json } = this.host.store;
    if (held.kind === "corner" || held.kind === "edge") return held.kind === "corner" ? "a corner of the land" : "a fence of the land";
    if (held.kind === "line") return this.wallName(held);
    if (held.keys.at(-1)!.startsWith("building:")) return `the ${held.keys.at(-1)!.slice("building:".length).toLowerCase()}`;
    return `the ${named(json, held.keys)}${roomName(json, held.keys)}`;
  }

  /** A wall by the rooms it stands between. */
  private wallName({ house: id, axis, index }: Extract<Held, { kind: "line" }>): string {
    const { plan, json } = this.host.store;
    const house = plan && houses(plan, json).find((one) => idOf(one) === id);
    const at = house && lineAt(house.plan, { kind: "line", axis, index });
    if (!house || at === undefined) return "a wall";
    const [low, high] = axis === "x" ? (["minX", "maxX"] as const) : (["minY", "maxY"] as const);
    const beside = (side: typeof low | typeof high): string[] => spacesIn(house, json).filter(({ room }) => Math.abs(room.bounds[side] - at) < 1).map(({ keys }) => named(json, keys));
    const names = [beside(high), beside(low)].filter((side) => side.length > 0).map((side) => `the ${[...new Set(side)].slice(0, 3).join(", ")}`);
    return names.length === 2 ? `the wall between ${names.join(" and ")}` : names.length === 1 ? `the outer wall of ${names[0]}` : "a wall";
  }

  private told(held: Held, move: Move): string {
    const { json, plan } = this.host.store;
    if (held.kind === "end") return `made ${this.nameOf(held)} ${((read(move.json, held.keys) as { width: number }).width / 1000).toFixed(2).replace(/0$/, "")} metres wide`;
    if (held.kind === "corner" || held.kind === "edge") {
      const { minX, maxX, minY, maxY } = move.plan.plot!.bounds;
      return `made the land ${(maxX - minX) / 1000} by ${(maxY - minY) / 1000} metres`;
    }
    if (held.kind !== "line") return `moved ${this.nameOf(held)}`;
    const rooms = describeChanges(changesOf(json, move.json), json, move.json, move.plan, plan).filter((one) => / is (larger|smaller), now /.test(one)).map((one) => one.replace(/ is (larger|smaller), now /, " is now "));
    return `moved a wall${rooms.length > 0 ? `: ${rooms.slice(0, 3).join(", ")}` : ""}`;
  }

  /** The lengths that change while a thing is moved. */
  private measure(held: Held): string {
    const { plan } = this;
    const json = this.drag?.move?.json ?? this.host.store.json;
    if (!plan) return "";
    if (held.kind === "edge" || held.kind === "corner") {
      const { minX, maxX, minY, maxY } = plan.plot!.bounds;
      return `${metres(maxX - minX)} × ${metres(maxY - minY)}`;
    }
    if (held.kind === "outdoor" || held.kind === "room") return "";
    if (held.kind === "end") return metres((read(json, held.keys) as { width: number }).width);
    const house = houses(plan, json).find((one) => idOf(one) === held.house);
    if (!house) return "";
    if (held.kind === "line") {
      const at = lineAt(house.plan, held)!;
      const lines = house.plan.grid![held.axis];
      return [lines[held.index - 1], lines[held.index + 1]].filter((one) => one !== undefined).map((one) => metres(Math.abs(one - at))).join(" | ");
    }
    const placed = placedIn(house, json).find(({ keys }) => keys.join("/") === held.keys.join("/"));
    const room = placed && [...house.plan.rooms, ...house.plan.terraces].find(({ name, storey }) => name === placed.item.room && storey === placed.item.storey);
    const length = room?.wallLengths?.[placed!.item.side];
    if (!placed || length === undefined) return "";
    return `${metres(placed.item.offset)} | ${metres(Math.max(0, length - placed.item.offset - placed.item.width))}`;
  }

  /** The width and the depth of a building, written along it as the land's are along the land. */
  private sizeMarks(sized: Box, shape: readonly Point[], panel: Panel, box: DOMRect): string {
    const drawing = this.sheet!.parentElement!;
    const { paddingTop, paddingRight, paddingBottom, paddingLeft } = getComputedStyle(drawing);
    const onScreen = (points: readonly Point[]): Box => {
      const out = points.map((point) => panel.out(point));
      const [xs, ys] = [out.map(({ x }) => x - box.left), out.map(({ y }) => y - box.top)];
      return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
    };
    const boxesOf = (what: string): Box[] => [...drawing.querySelectorAll(`:scope > svg ${what}`)].map((one) => one.getBoundingClientRect()).map(({ left, right, top, bottom }) => ({ minX: left - box.left, maxX: right - box.left, minY: top - box.top, maxY: bottom - box.top }));
    const { units } = this.host.viewer.state();
    return linesOf({
      sized: onScreen([{ x: sized.minX, y: sized.minY }, { x: sized.maxX, y: sized.maxY }]),
      ground: onScreen(shape),
      // The part of the window that nothing lies over.
      clear: { minX: parseFloat(paddingLeft), maxX: box.width - parseFloat(paddingRight), minY: parseFloat(paddingTop), maxY: box.height - parseFloat(paddingBottom) },
      taken: boxesOf(".plandl-dimensions"),
      names: boxesOf("> text"),
      width: dimensionText(sized.maxX - sized.minX, units),
      depth: dimensionText(sized.maxY - sized.minY, units)
    }).map(({ axis, path, text, x, y }) => `<g class="size" data-axis="${axis}"><path d="${path}"/><text transform="translate(${x.toFixed(1)} ${y.toFixed(1)})${axis === "y" ? " rotate(-90)" : ""}">${text}</text></g>`).join("");
  }

  // ---- The marks over the drawing

  draw(): void {
    const { plan } = this;
    const held = this.drag?.started ? heldIn(this.drag.held, this.drag.move) : undefined;
    const marks: string[] = [];
    let tag = "";
    let place: Point | undefined;
    const box = this.box.getBoundingClientRect();
    const panels = plan ? this.panels(plan) : [];
    const mark = (which: Held, look: string): void => {
      const thing = this.find(which);
      const panel = thing && (panels.find(({ storey }) => storey === thing.storey) ?? panels[0]);
      if (!thing || !panel) return;
      const points = thing.shape.map((point) => panel.out(point)).map(({ x, y }) => ({ x: x - box.left, y: y - box.top }));
      const list = points.map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
      if (points.length === 1) marks.push(`<circle class="${look} knob" cx="${points[0]!.x.toFixed(1)}" cy="${points[0]!.y.toFixed(1)}" r="${thing.reach === undefined ? 6 : Math.max(2.5, Math.min(5, thing.reach * panel.scale)).toFixed(1)}"/>`);
      else if (points.length === 2) marks.push(`<polyline class="${look} line" points="${list}"/>`);
      else if (thing.round) {
        const at = panel.out(thing.at);
        marks.push(`<circle class="${look}" cx="${(at.x - box.left).toFixed(1)}" cy="${(at.y - box.top).toFixed(1)}" r="${((Math.sqrt(size(thing.shape) / 2) / 2) * panel.scale).toFixed(1)}"/>`);
      } else marks.push(`<polygon class="${look}" points="${list}"/>`);
      if (which === held) {
        tag = this.measure(which);
        place = { x: this.drag!.now.x - box.left, y: this.drag!.now.y - box.top };
      }
    };
    const [chosen, over] = [this.chosen, this.over && whole(this.over)];
    if (chosen && !held) mark(chosen, "chosen");
    if (held) {
      if (held.kind === "end") mark(whole(held), "chosen");
      mark(held, "held");
    } else if (over && !same(over, chosen)) mark(over, "over");
    const measured = held ?? chosen;
    const thing = measured && this.find(measured);
    if (thing?.sized && panels[0]) marks.push(this.sizeMarks(thing.sized, thing.shape, panels[0], box));
    // The ends a window is made wider by, on the one that is selected or under the pointer.
    if (!held) {
      for (const thing of this.all()) {
        if (thing.held.kind === "end" && (same(whole(thing.held), chosen) || same(whole(thing.held), over))) mark(thing.held, same(thing.held, this.over) ? "end on" : "end");
      }
    }
    // The handles a house is moved by, while the pointer is about the drawing or it is being moved.
    if (panels[0] && !this.walkArmed) {
      for (const thing of this.all()) {
        if (!thing.handle || (held && !same(thing.held, held))) continue;
        const { x, y } = this.handleAt(thing, panels[0]);
        marks.push(`<g class="grip${same(thing.held, this.over) || same(thing.held, held) ? " on" : ""}" transform="translate(${(x - box.left).toFixed(1)} ${(y - box.top).toFixed(1)})"><circle r="${HANDLE - 2}"/><path d="M0-6V6M-6 0H6M-2-4 0-6 2-4M-2 4 0 6 2 4M-4-2-6 0-4 2M4-2 6 0 4 2"/></g>`);
      }
    }
    const name = held ? this.nameOf(held) : chosen && this.find(chosen) ? this.nameOf(chosen) : undefined;
    if (name !== this.name) {
      this.name = name;
      this.host.selected(name);
    }
    const { plan: stored } = this.host.store;
    if (!held && (!this.pointedOut || this.pointedOut.plan !== stored || !same(this.pointedOut.held, chosen))) {
      this.pointedOut = { held: chosen, plan: stored };
      this.host.pointOut(chosen);
    }
    const markup = marks.join("");
    if (markup !== this.shown) {
      this.shown = markup;
      this.marks.innerHTML = markup;
    }
    if (held || this.wasHeld) this.host.held(held && this.marks.querySelector(".held")?.getBoundingClientRect());
    this.wasHeld = held !== undefined;
    this.tag.hidden = tag === "";
    if (tag !== "" && place) {
      this.tag.textContent = tag;
      this.tag.style.transform = `translate(${Math.min(place.x + 16, box.width - 150)}px, ${Math.max(8, place.y - 38)}px)`;
    }
  }
}
