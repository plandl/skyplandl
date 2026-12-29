// Selecting in the 3D model, from above, from outside and on a walk. A click that turns nothing selects what it meets, and
// a door or a fire is opened or lit by it as well, as the viewer has it. On a walk a click on the floor or a stair is a
// step and selects nothing; one on anything else selects, and the walker stays. What is selected is drawn round in the
// model, faintly where something stands before it.
//
// @plandl/3d has no way to ask what is under a point: this looks through the viewer's own scene. Where a part of it is not
// as expected, a click selects nothing, or a walk goes on as the viewer has it.

import type { Scene3D, Solid } from "@plandl/3d";
import { BufferAttribute, BufferGeometry, DoubleSide, Group, Mesh, MeshBasicMaterial, PerspectiveCamera, Raycaster, Scene, Vector2, Vector3 } from "three";
import type { Object3D } from "three";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import type { Hit, Mark } from "../engine/select.ts";
import { model as shared } from "./motion.ts";
import { Finder } from "./solids.ts";
import type { Block } from "./solids.ts";

/** What the viewer lends. */
export interface Lender {
  /** One of its parts, by its name there. */
  part(name: string): unknown;
  blocks(): readonly Block[];
  /** Puts what is in motion in its place. */
  rest(): void;
  render(): void;
}

/** Further than this between press and release, px, is a drag, as the viewer has it. */
const DRAG = 4;
const M = 1000;
const COLOUR = "#0a84ff";
/** The marks stand this far off what they are round, mm, so the two do not flicker. */
const OFF = 12;
const FLOOR = new Set(["slab", "stair", "mat"]);

export class ModelMarks {
  private readonly box: HTMLElement;
  private readonly from: Lender;
  private readonly rays = new Raycaster();
  private readonly drawn = new Group();
  private readonly fill = new MeshBasicMaterial({ color: COLOUR, transparent: true, opacity: 0.2, depthWrite: false, side: DoubleSide });
  /** Seen whole, and through what stands before it. */
  private readonly lines = [{ depthTest: true, opacity: 1 }, { depthTest: false, opacity: 0.35 }].map((look) => new LineMaterial({ color: COLOUR, linewidth: 2.5, transparent: true, depthWrite: false, ...look }));
  private finder: { blocks: readonly Block[]; finder: Finder } | undefined;
  private model: Scene3D | undefined;
  private press: { x: number; y: number; moved: boolean } | undefined;
  /** The click that is being let go of is not to be walked to. */
  private stays = false;

  constructor(box: HTMLElement, from: Lender) {
    this.box = box;
    this.from = from;
    // Before the viewer's own, which open a door: what was clicked is looked for as it stood.
    box.addEventListener("pointerdown", this.down, { capture: true });
    box.addEventListener("pointermove", this.move, { capture: true });
    box.addEventListener("pointerup", this.up, { capture: true });
    box.addEventListener("pointerup", this.after);
    shared.mark = () => { this.draw(); this.from.render(); };
    shared.marked = () => this.drawn.children.filter(({ visible }) => visible).length;
    shared.spot = (id, face) => this.spot(id, face);
  }

  dispose(): void {
    this.box.removeEventListener("pointerdown", this.down, { capture: true });
    this.box.removeEventListener("pointermove", this.move, { capture: true });
    this.box.removeEventListener("pointerup", this.up, { capture: true });
    this.box.removeEventListener("pointerup", this.after);
    this.clear();
    for (const material of [this.fill, ...this.lines]) material.dispose();
    shared.mark = () => {};
    shared.spot = () => undefined;
    shared.marked = () => 0;
  }

  /** Another model is shown. */
  shown(model: Scene3D): void {
    this.model = model;
    this.draw();
  }

  /** Other storeys are shown. */
  cut(): void {
    const { storey } = (this.from.part("options") ?? {}) as { storey?: number };
    for (const one of this.drawn.children) one.visible = this.walker !== undefined || storey === undefined || one.userData.storey <= storey;
  }

  // ---- What is clicked

  private readonly down = (event: PointerEvent): void => {
    this.press = event.button === 0 && event.isPrimary && event.target instanceof HTMLCanvasElement ? { x: event.clientX, y: event.clientY, moved: false } : undefined;
  };

  private readonly move = ({ clientX, clientY }: PointerEvent): void => {
    if (this.press && Math.hypot(clientX - this.press.x, clientY - this.press.y) >= DRAG) this.press.moved = true;
  };

  private readonly up = (event: PointerEvent): void => {
    const { press } = this;
    this.press = undefined;
    this.stays = false;
    if (!press || press.moved || Math.hypot(event.clientX - press.x, event.clientY - press.y) >= DRAG) return;
    // The camera is on its way, or the model.
    if (this.from.part("flight") !== undefined || this.from.part("transition") !== undefined || this.walker?.arriving) return;
    this.from.rest();
    const hit = this.under(event);
    if (!hit) return;
    const { solid, facing } = hit;
    if (this.walker && facing.z > -0.5 && (hit.ground || (solid && FLOOR.has(solid.kind)))) return;
    this.stays = this.walker !== undefined;
    shared.clicked(hit);
  };

  private readonly after = (): void => {
    const { walker } = this;
    if (this.stays && walker) walker.target = undefined;
    this.stays = false;
  };

  private get walker(): { target?: unknown; arriving?: unknown } | undefined {
    return this.from.part("walking") as { target?: unknown; arriving?: unknown } | undefined;
  }

  private get world(): Scene | undefined {
    const scene = this.from.part("scene");
    return scene instanceof Scene ? scene : undefined;
  }

  /** What a point of the window shows; nothing at all is the sky. */
  private under({ clientX, clientY }: { clientX: number; clientY: number }): (Hit & { ground: boolean }) | undefined {
    const [{ world }, camera, canvas, ground] = [this, this.from.part("camera"), this.box.querySelector("canvas"), this.from.part("ground")];
    if (!world || !canvas || !(camera instanceof PerspectiveCamera)) return undefined;
    const { left, top, width, height } = canvas.getBoundingClientRect();
    this.rays.setFromCamera(new Vector2(((clientX - left) / width) * 2 - 1, 1 - ((clientY - top) / height) * 2), camera);
    const meshes: Mesh[] = [];
    world.traverseVisible((one) => { if (one === ground || isSeen(one)) meshes.push(one as Mesh); });
    const found = this.rays.intersectObjects(meshes, false).find(({ distance, face }) => Number.isFinite(distance) && face);
    if (!found) return { solid: undefined, at: { x: 0, y: 0, z: 0 }, facing: { x: 0, y: 0, z: 1 }, ground: false };
    const facing = found.face!.normal.clone().transformDirection(found.object.matrixWorld);
    // A face is seen from both its sides.
    if (facing.dot(this.rays.ray.direction) > 0) facing.negate();
    const at = { x: found.point.x * M, y: found.point.y * M, z: found.point.z * M };
    return { solid: found.object === ground ? undefined : this.solidOf(found.object as Mesh, found.faceIndex ?? 0), at, facing, ground: found.object === ground };
  }

  /** The viewer draws the doors apart, and all else in one mesh for each material, where the triangle tells whose it is. */
  private solidOf(mesh: Mesh, face: number): Solid | undefined {
    const doors = this.from.part("doors");
    const door = Array.isArray(doors) && (doors as { solid?: Solid; meshes?: Mesh[] }[]).find(({ meshes }) => meshes?.includes(mesh));
    if (door) return door.solid;
    const blocks = this.from.blocks();
    if (this.finder?.blocks !== blocks) this.finder = { blocks, finder: new Finder(blocks.map(({ box }) => box)) };
    const geometry = mesh.geometry as BufferGeometry;
    if (geometry.index) return undefined;
    // A ceiling lies on its walls, so a wall's top is in the box of both: only what the mesh is of counts.
    const buckets = this.from.part("buckets");
    const bucket = Array.isArray(buckets) ? (buckets as { mesh?: Mesh; storey?: number; ceiling?: boolean }[]).find((one) => one.mesh === mesh) : undefined;
    const may = (index: number): boolean => !bucket || (blocks[index]!.solid.storey === bucket.storey && (blocks[index]!.solid.ceiling === true) === bucket.ceiling);
    return blocks[this.finder.finder.find(geometry.getAttribute("position").array as Float32Array, face * 9, may)]?.solid;
  }

  /** For the checks: a point of the window where a click meets such a solid first. */
  private spot(id: RegExp, face?: "top" | "side"): { x: number; y: number } | undefined {
    const [camera, canvas] = [this.from.part("camera"), this.box.querySelector("canvas")];
    if (!canvas || !(camera instanceof PerspectiveCamera)) return undefined;
    const { left, top, width, height } = canvas.getBoundingClientRect();
    const meets = (x: number, y: number): boolean => {
      const hit = document.elementFromPoint(x, y) === canvas ? this.under({ clientX: x, clientY: y }) : undefined;
      return hit?.solid !== undefined && id.test(hit.solid.id) && (!face || (face === "top") === hit.facing.z > 0.7);
    };
    const seen: { x: number; y: number }[] = [];
    for (const { solid, box: { min, max } } of this.from.blocks()) {
      if (!id.test(solid.id)) continue;
      for (const up of [0.5, 0.8, 0.2, 1]) for (const along of [0.5, 0.3, 0.7, 0.1, 0.9]) for (const deep of [0.5, 0, 1]) {
        const point = new Vector3(...[along, deep, up].map((share, axis) => (min[axis]! + (max[axis]! - min[axis]!) * share) / M) as [number, number, number]).project(camera);
        if (Math.abs(point.x) > 0.95 || Math.abs(point.y) > 0.95 || point.z > 1) continue;
        const [x, y] = [left + ((point.x + 1) / 2) * width, top + ((1 - point.y) / 2) * height];
        if (meets(x, y)) return { x, y };
        if (up === 0.5 && along === 0.5 && deep === 0.5) seen.push({ x, y });
      }
    }
    // A door that stands open is beside its place.
    for (const { x, y } of seen) for (let dx = -40; dx <= 40; dx += 4) for (let dy = -40; dy <= 40; dy += 4) if (meets(x + dx, y + dy)) return { x: x + dx, y: y + dy };
    // Large ones reach past the window: whatever of them is seen.
    for (let index = 0; index < 280; index += 1) {
      const [x, y] = [left + (((index % 20) + 0.5) / 20) * width, top + ((Math.floor(index / 20) + 0.5) / 14) * height];
      if (meets(x, y)) return { x, y };
    }
    return undefined;
  }

  // ---- What is selected

  private clear(): void {
    for (const one of this.drawn.children) (one as Mesh).geometry.dispose();
    this.drawn.clear();
    this.drawn.removeFromParent();
  }

  private draw(): void {
    this.clear();
    const marks = this.model && this.world ? shared.marks?.(this.model) ?? [] : [];
    if (marks.length === 0) return;
    for (const mark of marks) {
      const { corners, edges } = shapeOf(mark);
      const sides = new BufferGeometry().setAttribute("position", new BufferAttribute(new Float32Array(corners), 3));
      const outline = new LineSegmentsGeometry().setPositions(edges);
      this.add(new Mesh(sides, this.fill), mark, 10);
      this.lines.forEach((line, index) => this.add(new LineSegments2(index === 0 ? outline : outline.clone(), line), mark, 11 + index));
    }
    this.world!.add(this.drawn);
    this.cut();
  }

  private add(one: Mesh, { storey }: Mark, order: number): void {
    one.renderOrder = order;
    one.userData.storey = storey;
    this.drawn.add(one);
  }
}

/** Drawn as it is: not cut away with only its shadow left, not a box that catches clicks, not a reflection. */
const isSeen = (one: Object3D): boolean => {
  if (!(one instanceof Mesh) || one.userData.material === undefined || one.userData.reflection === true) return false;
  const { visible, colorWrite } = one.material as { visible: boolean; colorWrite: boolean };
  return visible && colorWrite;
};

/** The triangles round a block and its edges, m. A flat one has only its top. */
function shapeOf({ footprint, bottom, top }: Mark): { corners: number[]; edges: number[] } {
  const flat = top - bottom < 1;
  const middle = { x: footprint.reduce((sum, { x }) => sum + x, 0) / footprint.length, y: footprint.reduce((sum, { y }) => sum + y, 0) / footprint.length };
  const ring = footprint.map(({ x, y }) => (flat ? [x / M, y / M] : [(x + Math.sign(x - middle.x) * OFF) / M, (y + Math.sign(y - middle.y) * OFF) / M]) as [number, number]);
  const [low, high] = [(bottom + (flat ? OFF : 2)) / M, (top + OFF) / M];
  const corners: number[] = [];
  const edges: number[] = [];
  const hub = [middle.x / M, middle.y / M] as const;
  // An outline of many corners, as a tree's crown has, is round: its corners are no edges.
  const round = ring.length > 10;
  ring.forEach(([ax, ay], index) => {
    const [bx, by] = ring[(index + 1) % ring.length]!;
    corners.push(...hub, high, ax, ay, high, bx, by, high);
    edges.push(ax, ay, high, bx, by, high);
    if (flat) return;
    corners.push(ax, ay, low, bx, by, low, bx, by, high, ax, ay, low, bx, by, high, ax, ay, high);
    edges.push(ax, ay, low, bx, by, low);
    if (!round || index % Math.ceil(ring.length / 6) === 0) edges.push(ax, ay, low, ax, ay, high);
  });
  return { corners, edges };
}
