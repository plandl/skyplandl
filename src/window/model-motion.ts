// The 3D model as this app shows it: its changes in motion, and what is selected in it (model-marks.ts).
//
// The viewer shows the changed model whole, as it always does; then, for less than a second, the
// corners of what changed are drawn where they are on their way. At the end, or at anything else that is done with the
// model, they are put back bit for bit as the viewer had them, so what is left is the viewer's own.
//
// It is the viewer of @plandl/3d with its show() added to. What is used here that the viewer does not offer is its
// three.js scene, its camera and its doors: when they cannot be had, the model is shown without motion or marks.

import type { Scene3D, Solid } from "@plandl/3d";
import { PlanViewer3D } from "@plandl/3d/viewer";
import type { ViewOptions } from "@plandl/3d/viewer";
import { BufferAttribute, BufferGeometry, Group, Mesh, Scene } from "three";
import type { Object3D } from "three";
import type { Pose } from "../engine/flight.ts";
import { ModelMarks } from "./model-marks.ts";
import { model as shared } from "./motion.ts";
import { arrivals, blocksOf, compare, departure, Finder, glide, holds, over, pose, put, runsOf, seen, Triangles } from "./solids.ts";
import type { Block, Motion, Run } from "./solids.ts";
import { WalkFlight } from "./walk-flight.ts";

/** One of the viewer's meshes, and what of it moves. */
interface Part {
  mesh: Mesh;
  /** Its corners as the viewer has them. */
  base: Float32Array;
  runs: Run[];
  /** Only on its way out: not the viewer's. */
  leaving?: boolean;
}

/** A door is a group of its own, which the viewer turns on its hinge; its leaf moves inside the group. */
interface Leaf {
  group: Object3D;
  owner: number;
}

/** A house of more solids than this goes at once: drawing it and the one that comes in its place would take too long. */
const MOST_LEAVING = 300;

const isDrawn = (one: Object3D): one is Mesh => one instanceof Mesh && one.userData.material !== undefined;
const positionsOf = (mesh: Mesh): Float32Array => (mesh.geometry as BufferGeometry).getAttribute("position").array as Float32Array;

export class MovingViewer extends PlanViewer3D {
  private blocks: Block[] = [];
  private motions: Motion[] = [];
  private parts: Part[] = [];
  private leaves: Leaf[] = [];
  private mirrors: Object3D[] = [];
  /** What is still on its way, by what and where it will be, for a change that comes meanwhile. */
  private going = new Map<string, Motion>();
  private ticking = 0;
  private until = 0;
  private stepped = 0;
  private showing = false;
  private readonly marks: ModelMarks;
  private readonly guided: WalkFlight;

  constructor(...args: ConstructorParameters<typeof PlanViewer3D>) {
    super(...args);
    const [container] = args;
    shared.moving = () => this.until > 0;
    shared.drawn = () => this.drawn();
    const parts = this as unknown as Record<string, unknown>;
    this.guided = new WalkFlight(container, { walker: () => (this["walking"]?.arriving ? undefined : this["walking"]?.walker), put: (pose) => this.put(pose) });
    shared.glide = (flight, signal) => this.guided.glide(flight, signal);
    shared.eye = () => { const { x, y, z } = this["camera"].position; return { x, y, z }; };
    this.marks = new ModelMarks(container, {
      part: (name) => parts[name],
      blocks: () => this.blocks,
      rest: () => this.settle(true),
      render: () => this.render()
    });
  }

  /** On the steps of a stair one is indoors too: the viewer knows only the floors, and would say "Outdoors" there. */
  override get isOutdoors(): boolean {
    const walking = this["walking"];
    if (!super.isOutdoors || !walking) return false;
    const { x, y, z } = walking.walker;
    return !(walking.world.scene.solids as Solid[]).some(({ kind, id, top, footprint }) => {
      // On the way the height goes evenly from step to step: to within one of them.
      if (kind !== "stair" || !/(^|\/)stair:/.test(id) || Math.abs(top - z) > 250) return false;
      const [xs, ys] = [footprint.map((point) => point.x), footprint.map((point) => point.y)];
      return x >= Math.min(...xs) && x <= Math.max(...xs) && y >= Math.min(...ys) && y <= Math.max(...ys);
    });
  }

  /** All that is drawn, as one word, for the checks: the same for the same picture. */
  private drawn(): string {
    let [hash, count] = [0, 0];
    this.world?.updateMatrixWorld(true);
    this.world?.traverse((one) => {
      if (!isDrawn(one)) return;
      const positions = positionsOf(one);
      const bits = new Uint32Array(positions.buffer, positions.byteOffset, positions.length);
      for (const bit of [...one.matrixWorld.elements.map((at) => Math.round(at * 1e6)), ...(one.visible ? [1] : [0])]) hash = Math.imul(hash ^ bit, 0x5bd1e995) ^ (hash >>> 15);
      for (const bit of bits) hash = Math.imul(hash ^ bit, 0x5bd1e995) ^ (hash >>> 15);
      count += bits.length / 9;
    });
    return `${count} ${hash >>> 0}`;
  }

  private get world(): Scene | undefined {
    const scene: unknown = this["scene"];
    return scene instanceof Scene ? scene : undefined;
  }

  /** Puts the walker down, whatever else was moving them. */
  private put(pose: Pose): void {
    const walking = this["walking"];
    if (!walking) return;
    this["cancelFlight"]();
    walking.switching = false;
    walking.target = walking.nudge = undefined;
    walking.walker = { ...pose };
    this["place"]();
  }

  override show(model: Scene3D, options?: ViewOptions, resetCamera?: boolean): void {
    shared.shows += 1;
    // The viewer's own movement, up from the drawing or into a turn, ends first: it has the meshes elsewhere.
    this.endTransition();
    const { world } = this;
    const past = this.going;
    this.settle();
    const before = shared.moves && world && this.blocks.length > 0 ? this.blocks : undefined;
    const was = before && world!.children.filter(isDrawn).map((mesh) => ({ mesh, base: positionsOf(mesh), material: mesh.material }));
    this.showing = true;
    const walker = this.guided.on ? this["walking"]?.walker : undefined;
    try {
      super.show(model, options, resetCamera);
    } finally {
      this.showing = false;
    }
    // On a stair, or where a wall was just drawn, the viewer would begin the walk anew in the largest room.
    if (walker) this.put(walker);
    this.blocks = [];
    if (!world) return;
    this.blocks = blocksOf(model);
    this.marks.shown(model);
    if (before && was) this.begin(world, model, before, was, past);
  }

  override set(options: ViewOptions, animated?: boolean): void {
    if (!this.showing) this.settle();
    super.set(options, animated);
    this.marks.cut();
  }

  // The viewer moves the whole model in these, from where it has it.
  override assemble(...args: Parameters<PlanViewer3D["assemble"]>): Promise<void> {
    this.settle();
    return super.assemble(...args);
  }

  override liftToPaper(...args: Parameters<PlanViewer3D["liftToPaper"]>): ReturnType<PlanViewer3D["liftToPaper"]> {
    this.settle();
    return super.liftToPaper(...args);
  }

  override dispose(): void {
    this.settle();
    this.guided.finish("cut");
    this.marks.dispose();
    super.dispose();
  }

  private begin(world: Scene, model: Scene3D, before: readonly Block[], was: readonly { mesh: Mesh; base: Float32Array; material: Mesh["material"] }[], past: ReadonlyMap<string, Motion>): void {
    const at = performance.now();
    const now = this.blocks;
    const key = ({ kind, shape, box }: Block): string => `${kind}|${shape}|${box.min.map(Math.round).join(" ")}`;
    const { same, moved, stretched, come, gone } = compare(before, now);
    const owners: Block[] = [];
    const add = (block: Block, motion: Motion): void => {
      owners.push(block);
      this.motions.push(motion);
      this.going.set(key(block), motion);
    };
    let still = false;
    if (past.size > 0) {
      for (const pair of same) {
        const motion = past.get(key(before[pair.old]!));
        if (motion && !over(motion, at)) { add(now[pair.now]!, motion); still = true; }
      }
    }
    for (const pair of [...moved, ...stretched]) {
      const from = before[pair.old]!;
      add(now[pair.now]!, glide(now[pair.now]!.box, seen(past.get(key(from)), from.box, at), at));
    }
    const fresh = come.map((index) => now[index]!);
    const out = gone.length > MOST_LEAVING ? [] : gone.map((index) => before[index]!);
    arrivals(fresh, model, at, out.length > 0).forEach((motion, index) => add(fresh[index]!, motion));
    if (owners.length === 0 && out.length === 0) return;

    const [had, finder] = [new Triangles(was.map(({ base }) => base)), new Finder(owners.map(({ box }) => box))];
    const drawn = world.children.filter(isDrawn);
    for (const mesh of drawn) {
      const positions = positionsOf(mesh);
      // What was still on its way was drawn before as well.
      const runs = runsOf(positions, finder, still ? () => true : (hash) => !had.has(hash));
      if (runs.length > 0) this.parts.push({ mesh, base: positions.slice(), runs });
    }
    if (out.length > 0) this.sendOff(world, out, was, drawn, at);
    this.takeDoors(world, model, owners);
    for (const { mesh } of this.parts) mesh.frustumCulled = false;
    this.until = Math.max(...this.motions.map(({ start, lasts }) => start + lasts));
    this.step(at);
    const tick = (): void => {
      if (this.until === 0) return;
      const time = performance.now();
      if (time >= this.until) return this.settle(true);
      this.step(time);
      this.ticking = requestAnimationFrame(tick);
    };
    this.ticking = requestAnimationFrame(tick);
    // Also in a window that is not seen, where no frames are drawn.
    setTimeout(() => { if (this.until > 0 && performance.now() >= this.until) this.settle(true); }, this.until - at + 60);
  }

  /** What is gone is drawn a moment longer, in meshes of its own. */
  private sendOff(world: Scene, out: readonly Block[], was: readonly { mesh: Mesh; base: Float32Array; material: Mesh["material"] }[], drawn: readonly Mesh[], at: number): void {
    const first = this.motions.length;
    for (const block of out) this.motions.push(departure(block, at));
    const [has, finder] = [new Triangles(drawn.map(positionsOf)), new Finder(out.map(({ box }) => box))];
    for (const { mesh, base, material } of was) {
      const runs = runsOf(base, finder, (hash) => !has.has(hash));
      const count = runs.reduce((sum, { from, to }) => sum + to - from, 0);
      if (count === 0) continue;
      const geometry = new BufferGeometry();
      for (const [name, attribute] of Object.entries((mesh.geometry as BufferGeometry).attributes)) {
        const { array, itemSize } = attribute as BufferAttribute;
        const some = new Float32Array((count / 3) * itemSize);
        let filled = 0;
        for (const { from, to } of runs) {
          const piece = array.subarray((from / 3) * itemSize, (to / 3) * itemSize);
          some.set(piece, filled);
          filled += piece.length;
        }
        geometry.setAttribute(name, new BufferAttribute(some, itemSize));
      }
      const ghost = new Mesh(geometry, material);
      ghost.castShadow = mesh.castShadow;
      ghost.receiveShadow = mesh.receiveShadow;
      ghost.visible = mesh.visible;
      world.add(ghost);
      let filled = 0;
      const own = runs.map(({ from, to, owner }) => ({ from: filled, to: (filled += to - from), owner: first + owner }));
      this.parts.push({ mesh: ghost, base: positionsOf(ghost).slice(), runs: own, leaving: true });
    }
  }

  /**
   * What the viewer draws on its own. The doors that open are groups in the order of their solids, a garage's with a
   * second one, of it raised; then the flames of the fires. The reflections in mirrors wait for the mirrors to be in place.
   */
  private takeDoors(world: Scene, model: Scene3D, owners: readonly Block[]): void {
    const groups = world.children.filter((one) => one instanceof Group && one.children.some(isDrawn));
    const places = new Map(owners.map(({ solid }, index) => [solid, index]));
    let next = 0;
    for (const solid of model.solids) {
      if (!solid.open || !solid.parts || !solid.grip) continue;
      const count = solid.hinge || solid.slide ? 1 : 2;
      const owner = places.get(solid);
      if (owner !== undefined) for (const group of groups.slice(next, next + count)) this.leaves.push({ group, owner });
      next += count;
    }
    for (const solid of model.solids) {
      if (!solid.fire) continue;
      const owner = places.get(solid);
      if (owner !== undefined) for (const group of groups.slice(next, next + 1)) this.leaves.push({ group, owner });
      next += 1;
    }
    // Not as expected: they stand still.
    if (next !== groups.length) this.leaves = [];
    this.mirrors = world.children.filter(({ userData, position: { x, y, z } }) => userData.reflection === true && owners.some(({ box }) => holds(box, [x, y, z])));
    for (const mirror of this.mirrors) mirror.scale.setScalar(0.0001);
  }

  private step(time: number): void {
    // What waits for its turn, or is already in place, is left as the last step drew it.
    const poses = this.motions.map((motion) => (motion.start + motion.lasts > this.stepped && (motion.start < time || this.stepped === 0) ? pose(motion, time) : undefined));
    this.stepped = time;
    for (const { mesh, base, runs } of this.parts) {
      const changed = put(base, positionsOf(mesh), runs, poses);
      if (!changed) continue;
      const position = (mesh.geometry as BufferGeometry).getAttribute("position") as BufferAttribute;
      // Added to what a frame not drawn yet has still to send.
      position.addUpdateRange(changed.from, changed.to - changed.from);
      position.needsUpdate = true;
    }
    for (const { group, owner } of this.leaves) {
      const now = poses[owner];
      if (!now) continue;
      const { at, scale, shift } = now;
      const { position: hinge, rotation, scale: own } = group;
      // In the group's own coordinates, turned as it is.
      const [cos, sin] = [Math.cos(rotation.z), Math.sin(rotation.z)];
      const [dx, dy] = [at[0] - at[0] * scale[0] + shift[0] + hinge.x * (scale[0] - 1), at[1] - at[1] * scale[1] + shift[1] + hinge.y * (scale[1] - 1)];
      const up = (at[2] - at[2] * scale[2] + shift[2] + hinge.z * (scale[2] - 1)) / (own.z || 1);
      for (const child of group.children) {
        child.scale.set(scale[0], scale[1], scale[2]);
        child.position.set(cos * dx + sin * dy, cos * dy - sin * dx, up);
      }
    }
    this.render();
  }

  /** Everything where the viewer has it. */
  private settle(draws = false): void {
    if (this.until === 0) return;
    this.until = 0;
    this.stepped = 0;
    cancelAnimationFrame(this.ticking);
    for (const { mesh, base, leaving } of this.parts) {
      const geometry = mesh.geometry as BufferGeometry;
      if (leaving) {
        this.world?.remove(mesh);
        geometry.dispose();
        continue;
      }
      const position = geometry.getAttribute("position") as BufferAttribute;
      (position.array as Float32Array).set(base);
      position.clearUpdateRanges();
      position.needsUpdate = true;
      mesh.frustumCulled = true;
    }
    for (const { group } of this.leaves) {
      for (const child of group.children) {
        child.scale.set(1, 1, 1);
        child.position.set(0, 0, 0);
      }
    }
    for (const mirror of this.mirrors) mirror.scale.setScalar(1);
    this.parts = [];
    this.leaves = [];
    this.mirrors = [];
    this.motions = [];
    this.going = new Map();
    if (draws) this.render();
  }
}
