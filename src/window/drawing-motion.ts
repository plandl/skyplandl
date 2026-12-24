// The drawing in motion. The viewer has drawn the changed plan already, whole, before any of this: here the shapes of the
// two drawings are compared, and those that changed are animated by the browser over the ones that are there, which are
// never written to. When an animation ends, or is stopped at any moment, what is left is the viewer's own drawing.

import type { ResolvedPlan } from "@plandl/core";
import { between, compare, dropped, easeInOut, LONGEST, over, through } from "./motion.ts";
import type { Box, Span, Thing } from "./motion.ts";

type Point = { x: number; y: number };

/** A shape of the drawing, in millimetres of the plan or house it is in, y down as on the sheet. */
interface Mark extends Thing {
  element: SVGGraphicsElement;
  middle?: Point;
}

/** The shapes of the land, or of one house on it. */
interface Sheet {
  group: SVGGraphicsElement;
  marks: Mark[];
  /** Where a house is drawn on the land. */
  at: Point;
}

type Way = "grow" | "open" | "drop" | "swell" | "fade" | "glide";

interface Motion extends Span {
  way: Way;
  from?: Box;
}

interface Drawn {
  svg: SVGSVGElement;
  frame: Point;
  sheets: Map<string, Sheet>;
}

const NS = "http://www.w3.org/2000/svg";
/** easeInOut and easeOut of motion.ts as the browser has them, and a little past the end and back. */
const [IN_OUT, OUT, PAST] = ["cubic-bezier(0.65, 0, 0.35, 1)", "cubic-bezier(0.33, 1, 0.68, 1)", "cubic-bezier(0.34, 1.5, 0.64, 1)"];
/** A fall and its two bounces, in steps the browser draws straight lines between. */
const DROP = Array.from({ length: 17 }, (_, index) => ({ offset: index / 16, high: dropped(index / 16), opacity: Math.min(1, index / 5) }));
/** Groups of the land, whose shapes are each their own. */
const GROUNDS = new Set(["plandl-plot", "plandl-land", "plandl-beyond"]);
const PLANTS = new Set(["TREE", "BUSH", "FLOWERS"]);
const WALLS = new Set(["#2d3748", "#4a5568"]);

const matrixOf = (element: Element): [number, number, number, number, number, number] => {
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = (element.getAttribute("transform") ?? "").match(/-?[\d.]+/g)?.map(Number) ?? [];
  return [a, b, c, d, e, f];
};

/** The corners of a shape and all else about it, apart. A curve's own numbers stay with its looks. */
function read(element: Element, points: number[], looks: string[]): void {
  const get = (name: string): number => Number(element.getAttribute(name) ?? 0);
  const { tagName } = element;
  looks.push(tagName);
  const skip = new Set<string>();
  if (tagName === "polygon" || tagName === "polyline") {
    skip.add("points");
    for (const one of (element.getAttribute("points") ?? "").split(/[\s,]+/)) if (one !== "") points.push(Number(one));
  } else if (tagName === "line") {
    for (const name of ["x1", "y1", "x2", "y2"]) { skip.add(name); points.push(get(name)); }
  } else if (tagName === "rect" || tagName === "text") {
    for (const name of ["x", "y"]) { skip.add(name); points.push(get(name)); }
  } else if (tagName === "circle" || tagName === "ellipse") {
    for (const name of ["cx", "cy"]) { skip.add(name); points.push(get(name)); }
  } else if (tagName === "path") {
    skip.add("d");
    // M x y, L x y, C and Q pairs, and A rx ry turn large sweep x y.
    for (const [, letter, rest] of (element.getAttribute("d") ?? "").matchAll(/([A-Za-z])([^A-Za-z]*)/g)) {
      looks.push(letter!);
      const numbers = rest!.trim().split(/[\s,]+/).filter((one) => one !== "").map(Number);
      if (letter === "A") { looks.push(numbers.slice(0, 5).join(" ")); points.push(...numbers.slice(5, 7)); }
      else points.push(...numbers);
    }
  }
  for (const { name, value } of element.attributes) if (!skip.has(name)) looks.push(name, value);
  if (tagName === "text") looks.push(element.textContent ?? "");
  else for (const child of element.children) read(child, points, looks);
}

function markOf(element: SVGGraphicsElement, frame: Point): Mark | undefined {
  const { tagName } = element;
  const furniture = element.getAttribute("data-furniture");
  const points: number[] = [];
  const looks: string[] = [];
  if (furniture !== null) {
    // matrix(a b c d x y): its place is x and y, and its shape is drawn about its own corner.
    const [a, b, c, d, x, y] = matrixOf(element);
    points.push(x, y);
    looks.push([a, b, c, d].join(" "), element.innerHTML);
  } else read(element, points, looks);
  if (points.length < 2) return undefined;
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let index = 0; index + 1 < points.length; index += 2) {
    minX = Math.min(minX, points[index]!); maxX = Math.max(maxX, points[index]!);
    minY = Math.min(minY, points[index + 1]!); maxY = Math.max(maxY, points[index + 1]!);
  }
  const fill = element.getAttribute("fill") ?? "";
  const stroke = element.getAttribute("stroke") ?? "";
  const plain = (tagName === "polygon" && points.length === 8) || tagName === "line";
  const shape = `${looks.join(",")};${points.map((one, index) => Math.round(one - (index % 2 === 0 ? minX : minY))).join(" ")}`;
  return {
    element,
    kind: furniture ?? `${tagName} ${element.classList[0] ?? ""} ${fill} ${stroke}`,
    shape,
    box: { min: [minX - frame.x, minY - frame.y], max: [maxX - frame.x, maxY - frame.y] },
    ...(plain ? { elastic: true } : {})
  };
}

function readDrawing(svg: SVGSVGElement, frame: Point): Drawn {
  const sheets = new Map<string, Sheet>();
  const into = (group: SVGGraphicsElement, name: string, at: Point): void => {
    const sheet: Sheet = { group, marks: [], at };
    sheets.set(name, sheet);
    const walk = (parent: Element): void => {
      for (const child of parent.children as unknown as SVGGraphicsElement[]) {
        const look = child.classList[0];
        if (["title", "defs"].includes(child.tagName) || child.getAttribute("width") === "100%" || child.dataset.going !== undefined || look === "plandl-grid") continue;
        if (look !== undefined && GROUNDS.has(look)) walk(child);
        else if (look === "plandl-storey" || look === "plandl-plan") {
          const [x = 0, y = 0] = (child.getAttribute("transform") ?? "").match(/-?[\d.]+/g)?.map(Number) ?? [];
          into(child, `${name}/${child.dataset.storey ?? child.dataset.plan ?? ""}`, { x, y });
        } else {
          const mark = markOf(child, frame);
          if (mark) sheet.marks.push(mark);
        }
      }
    };
    walk(group);
  };
  into(svg, "", { x: 0, y: 0 });
  return { svg, frame, sheets };
}

const long = ({ box: { min, max } }: Mark): boolean => Math.max(max[0]! - min[0]!, max[1]! - min[1]!) > 2.2 * Math.min(max[0]! - min[0]!, max[1]! - min[1]!);
const isWall = ({ element, elastic }: Mark): boolean => element.tagName === "polygon" && elastic === true && WALLS.has(element.getAttribute("fill") ?? "");
const isFloor = ({ element, box: { min, max } }: Mark): boolean => element.tagName === "polygon" && Math.min(max[0]! - min[0]!, max[1]! - min[1]!) > 700;

export class DrawingMotion {
  private readonly box: HTMLElement;
  /** Where a plan's (0, 0) is on the drawing of it. */
  private readonly frameOf: (svg: SVGSVGElement, plan: ResolvedPlan) => Point | undefined;
  /** The drawing moves on the screen: what is laid over it has to follow. */
  private readonly follow: () => void;
  private drawn: Drawn | undefined;
  /** What is in motion, by what and where it will be. */
  private motions = new Map<string, Motion>();
  private animations = new Set<Animation>();
  private going: SVGGElement[] = [];
  private frame = 0;
  private until = 0;
  /** Until when the whole drawing goes to its new place. */
  private gliding = 0;

  constructor(box: HTMLElement, frameOf: (svg: SVGSVGElement, plan: ResolvedPlan) => Point | undefined, follow: () => void) {
    this.box = box;
    this.frameOf = frameOf;
    this.follow = follow;
    // Whoever takes hold of the drawing takes hold of it as it is.
    for (const type of ["pointerdown", "wheel", "dblclick"]) box.addEventListener(type, () => this.finish(), { capture: true, passive: true });
  }

  get moving(): boolean {
    return this.until > 0;
  }

  private get svg(): SVGSVGElement | undefined {
    const drawing = this.box.querySelector<HTMLElement>(".plandl-drawing");
    return drawing && !drawing.hidden ? drawing.querySelector<SVGSVGElement>(":scope > svg") ?? undefined : undefined;
  }

  /** Has the viewer show the changed plan, and sets what changed in motion. */
  play(was: ResolvedPlan | undefined, plan: ResolvedPlan | undefined, show: () => void): void {
    const old = this.svg;
    const before = old && was && this.read(old, was);
    const view = old?.getScreenCTM();
    show();
    const svg = this.svg;
    this.drawn = undefined;
    // Those of the drawing that is gone.
    this.animations.clear();
    if (!svg || !before || !plan || svg === old) return;
    const now = this.read(svg, plan);
    if (!now) return;
    // Before anything moves: asked where it is after that, the browser would lay the page out twice.
    const sheet = (one: Drawn): string => `${one.svg.getAttribute("viewBox")} ${one.frame.x} ${one.frame.y}`;
    if (view && (this.gliding > performance.now() || sheet(before) !== sheet(now))) this.glide(view, before.frame, svg, now.frame);
    this.set(before, now);
  }

  private read(svg: SVGSVGElement, plan: ResolvedPlan): Drawn | undefined {
    if (this.drawn?.svg === svg) return this.drawn;
    const frame = this.frameOf(svg, plan);
    return frame && readDrawing(svg, frame);
  }

  /** At once as it will be. */
  finish(): void {
    if (this.until === 0) return;
    this.until = 0;
    cancelAnimationFrame(this.frame);
    for (const animation of this.animations) animation.cancel();
    this.animations.clear();
    this.motions.clear();
    for (const group of this.going) group.remove();
    this.going = [];
    this.gliding = 0;
    this.follow();
  }

  private set(before: Drawn, now: Drawn): void {
    const at = performance.now();
    const past = this.motions;
    this.motions = new Map();
    const groups: SVGGElement[] = [];
    let last = Math.max(at, this.gliding);
    const moving: [Mark, Motion][] = [];
    for (const [name, sheet] of now.sheets) {
      const old = before.sheets.get(name);
      const key = (mark: Mark): string => `${name}|${mark.kind}|${mark.shape}|${mark.box.min.map(Math.round).join(" ")}`;
      const { same, moved, stretched, come, gone } = compare(old?.marks ?? [], sheet.marks);
      const start = (mark: Mark, motion: Motion): void => {
        this.motions.set(key(mark), motion);
        last = Math.max(last, motion.start + motion.lasts);
        moving.push([mark, motion]);
      };
      for (const pair of same) {
        const motion = past.get(key(old!.marks[pair.old]!));
        if (motion && !over(motion, at)) start(sheet.marks[pair.now]!, motion);
      }
      for (const pair of [...moved, ...stretched]) {
        const from = old!.marks[pair.old]!;
        const motion = past.get(key(from));
        // Taken up from where it is now, if it was still on its way.
        const seen = motion?.from && !over(motion, at) ? between(motion.from, from.box, easeInOut(through(motion, at))) : from.box;
        start(sheet.marks[pair.now]!, { way: "glide", from: seen, start: at, lasts: 420 });
      }
      this.bring(come.map((index) => sheet.marks[index]!), at, gone.length > 0, start);
      if (old && gone.length > 0) {
        const lasts = 240;
        groups.push(...this.send(gone.map((index) => old.marks[index]!), sheet, before.frame, now.frame, lasts));
        last = Math.max(last, at + lasts);
      }
      if (old && (old.at.x !== sheet.at.x || old.at.y !== sheet.at.y) && name !== "") {
        const shift = { x: old.at.x - sheet.at.x, y: old.at.y - sheet.at.y };
        this.run(sheet.group, [{ transform: `translate(${sheet.at.x + shift.x}px, ${sheet.at.y + shift.y}px)` }, { transform: `translate(${sheet.at.x}px, ${sheet.at.y}px)` }], { start: at, lasts: 450 }, IN_OUT);
        last = Math.max(last, at + 450);
      }
    }
    this.middles(moving.flatMap(([mark, { way }]) => (way === "drop" || way === "swell" ? [mark] : [])));
    for (const [mark, motion] of moving) this.animate(mark, motion, now.frame);
    this.going = groups;
    this.until = last;
    this.drawn = now;
    this.keep();
  }

  /** What is new: the floor shows, the walls are drawn along it, the doors and windows open in them, and the furniture drops in. */
  private bring(marks: readonly Mark[], at: number, replaces: boolean, start: (mark: Mark, motion: Motion) => void): void {
    if (marks.length === 0) return;
    const walls = marks.some(isWall);
    const furniture = marks.filter(({ element }) => element.dataset.furniture !== undefined);
    const [left, top] = [0, 1].map((axis) => Math.min(...marks.map(({ box }) => box.min[axis]!))) as [number, number];
    const [right, bottom] = [0, 1].map((axis) => Math.max(...marks.map(({ box }) => box.max[axis]!))) as [number, number];
    const across = Math.max(1, right - left + bottom - top);
    /** From the top left to the bottom right, 0 to 1. */
    const along = ({ box: { min } }: Mark): number => (min[0]! - left + min[1]! - top) / across;
    const first = at + (replaces && marks.length > 60 ? 90 : 0);
    const spread = Math.min(260, 40 + across / 60);
    for (const mark of marks) {
      const wait = first + (walls ? along(mark) * spread : 0);
      if (furniture.includes(mark)) {
        const lasts = 460;
        const after = walls ? 200 : 0;
        start(mark, { way: PLANTS.has(mark.element.dataset.furniture!) ? "swell" : "drop", start: Math.min(wait + after, at + LONGEST - lasts), lasts });
      } else if (isWall(mark)) start(mark, { way: long(mark) ? "grow" : "fade", start: wait, lasts: long(mark) ? 380 : 160 });
      else if (isFloor(mark)) start(mark, { way: "fade", start: wait, lasts: 260 });
      else if (mark.elastic) start(mark, { way: "open", start: wait + (walls ? 220 : 0), lasts: 300 });
      else start(mark, { way: "fade", start: wait + (walls ? 260 : 60), lasts: 260 });
    }
  }

  /** What is gone is seen a moment longer, over the new drawing, and its floors under it. */
  private send(marks: readonly Mark[], sheet: Sheet, was: Point, frame: Point, lasts: number): SVGGElement[] {
    const layer = (some: readonly Mark[], under: boolean): SVGGElement[] => {
      if (some.length === 0) return [];
      const group = document.createElementNS(NS, "g");
      group.dataset.going = "";
      group.setAttribute("transform", `translate(${frame.x - was.x} ${frame.y - was.y})`);
      group.append(...some.map(({ element }) => element));
      if (under) sheet.marks[0]?.element.before(group);
      else sheet.group.append(group);
      this.run(group, [{ opacity: 1 }, { opacity: 0 }], { start: performance.now(), lasts }, "linear", "both");
      return [group];
    };
    return [...layer(marks.filter(isFloor), true), ...layer(marks.filter((mark) => !isFloor(mark)), false)];
  }

  /** The middle of each piece of furniture that falls, asked for together: once anything moves, asking has the page laid out again. */
  private middles(marks: readonly Mark[]): void {
    for (const mark of marks) {
      const { x, y, width, height } = mark.element.getBBox();
      const [a, b, c, d, e, f] = matrixOf(mark.element);
      const [middle, across] = [x + width / 2, y + height / 2];
      mark.middle = { x: a * middle + c * across + e, y: b * middle + d * across + f };
    }
  }

  private animate(mark: Mark, motion: Motion, frame: Point): void {
    const { element, box } = mark;
    const [x0, y0, x1, y1] = [box.min[0]! + frame.x, box.min[1]! + frame.y, box.max[0]! + frame.x, box.max[1]! + frame.y];
    const own = element.dataset.furniture === undefined ? "" : ` matrix(${matrixOf(element).join(", ")})`;
    /** Scaled about a point, and moved. */
    const about = (x: number, y: number, sx: number, sy = sx, dx = 0, dy = 0): string => `translate(${x + dx}px, ${y + dy}px) scale(${sx}, ${sy}) translate(${-x}px, ${-y}px)${own}`;
    const wide = x1 - x0 > y1 - y0;
    const { x, y } = mark.middle ?? { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
    switch (motion.way) {
      case "glide": {
        const { min, max } = motion.from!;
        const ratio = (axis: 0 | 1): number => {
          const size = box.max[axis]! - box.min[axis]!;
          return size < 1 ? 1 : (max[axis]! - min[axis]!) / size;
        };
        return this.run(element, [{ transform: about(x0, y0, ratio(0), ratio(1), min[0]! - box.min[0]!, min[1]! - box.min[1]!) }, { transform: about(x0, y0, 1) }], motion, IN_OUT);
      }
      case "grow":
        return this.run(element, [{ transform: about(x0, y0, wide ? 0 : 1, wide ? 1 : 0) }, { transform: about(x0, y0, 1) }], motion, IN_OUT);
      case "open":
        return this.run(element, [{ transform: about(x, y, wide ? 0 : 1, wide ? 1 : 0) }, { transform: about(x, y, 1) }], motion, OUT);
      case "swell":
        return this.run(element, [{ transform: about(x, y, 0) }, { transform: about(x, y, 1) }], motion, PAST);
      case "drop":
        // Seen from above, what falls is larger the higher it is.
        return this.run(element, DROP.map(({ offset, high, opacity }) => ({ offset, opacity, transform: about(x, y, 1 + 0.7 * high, undefined, 0, -260 * high) })), motion);
      case "fade":
        return this.run(element, [{ opacity: 0 }, { opacity: 1 }], motion);
    }
  }

  /** Gives the browser a motion, begun when it began. Nothing of it is left on the shape when it is over. */
  private run(element: Element, frames: Keyframe[], { start, lasts }: Span, easing = "linear", fill: FillMode = "backwards"): void {
    const wait = start - performance.now();
    const animation = element.animate(frames, { duration: lasts, delay: Math.max(0, wait), easing, fill });
    if (wait < 0) animation.currentTime = -wait;
    this.animations.add(animation);
  }

  /** Until the last has ended: what is laid over the drawing follows it, and what is gone is taken away. */
  private keep(): void {
    cancelAnimationFrame(this.frame);
    const step = (): void => {
      if (performance.now() >= this.until) return this.finish();
      this.follow();
      this.frame = requestAnimationFrame(step);
    };
    this.frame = requestAnimationFrame(step);
    // Also in a window that is not seen, where no frames are drawn.
    setTimeout(() => { if (this.until > 0 && performance.now() >= this.until) this.finish(); }, this.until - performance.now() + 60);
  }

  /** The drawing is fitted to the window anew when the land grows: it goes there from where it was. */
  private glide(view: DOMMatrix, was: Point, svg: SVGSVGElement, frame: Point): void {
    const now = svg.getScreenCTM();
    const box = svg.parentElement!.getBoundingClientRect();
    if (!now || now.a === 0 || svg.style.transform !== "") return;
    const scale = view.a / now.a;
    // The plan's (0, 0) on the screen, before and after, from the corner the drawing is scaled about.
    const [from, to] = [new DOMPoint(was.x, was.y).matrixTransform(view), new DOMPoint(frame.x, frame.y).matrixTransform(now)];
    const style = getComputedStyle(svg.parentElement!);
    const corner = { x: box.x + svg.parentElement!.clientLeft + (Number.parseFloat(style.paddingLeft) || 0), y: box.y + svg.parentElement!.clientTop + (Number.parseFloat(style.paddingTop) || 0) };
    const shift = { x: from.x - corner.x - scale * (to.x - corner.x), y: from.y - corner.y - scale * (to.y - corner.y) };
    if (Math.abs(scale - 1) < 0.002 && Math.hypot(shift.x, shift.y) < 1) return;
    const at = performance.now();
    this.run(svg, [{ transform: `translate(${shift.x}px, ${shift.y}px) scale(${scale})` }, { transform: "translate(0px, 0px) scale(1)" }], { start: at, lasts: 450 }, IN_OUT);
    this.gliding = at + 450;
  }
}
