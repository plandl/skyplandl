// What is looked at: the plan, the model, a walk through it. It keeps a walk where it is while the plan changes round it.

import type { ResolvedPlan } from "@plandl/core";
import type { PlanViewState } from "@plandl/viewer";
import { spoken } from "./describe.ts";
import { housesOf } from "./house.ts";
import { Places } from "./places.ts";
import type { Spot } from "./places.ts";

/** The part of @plandl/viewer's handle used here, so that a test can stand in for it. */
export interface Viewer {
  state(): PlanViewState;
  apply(state: Partial<PlanViewState>): Promise<void>;
  setSource(source: string): void;
  walkIn(spot: Spot): Promise<void>;
}

export const VIEWS = ["plan", "3d", "outside", "walk", "tour", "stop_tour"] as const;
export type View = (typeof VIEWS)[number];

export interface ViewCommand {
  view: View;
  room?: string;
  storey?: string;
}

export interface DirectorOptions {
  /** Waits, unless the signal is aborted. */
  sleep?: (ms: number) => Promise<void>;
  /** The clock, ms. */
  now?: () => number;
  /** A tour has come into a room. */
  onRoom?: (name: string) => void;
  onTourEnd?: () => void;
}

/** How long a tour stays in a room, ms. */
const STAY = 2200;
/** A flight takes 2 seconds at most; the first one waits for the model to load as well. */
const FLIGHT_LIMIT = 4000;
const NEAR = 60;

const asleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

export class Director {
  private readonly viewer: Viewer;
  private readonly options: DirectorOptions;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private places: Places | undefined;
  private plan: ResolvedPlan | undefined;
  /** Counts the walks: a newer one stops the older. */
  private walk = 0;
  private touring = false;

  constructor(viewer: Viewer, options: DirectorOptions = {}) {
    this.viewer = viewer;
    this.options = options;
    this.sleep = options.sleep ?? asleep;
    this.now = options.now ?? (() => performance.now());
  }

  private find(): Places | undefined {
    if (!this.plan) return undefined;
    return (this.places ??= new Places(this.plan));
  }

  /** Where the walker stands, while walking. */
  private standing(): Spot | undefined {
    const walk = this.viewer.state().walk;
    return walk && { storey: walk.storey, x: walk.x, y: walk.y, heading: walk.heading };
  }

  get walking(): boolean {
    return this.standing() !== undefined;
  }

  /** What is on the screen, for the model. */
  describe(): string {
    const { mode, look } = this.viewer.state();
    const at = this.standing();
    if (at) {
      const room = this.find()?.at(at.x, at.y, at.storey);
      return `walking ${room ? `in ${room.name}` : "outside"}${this.touring ? ", on a tour" : ""}`;
    }
    return mode === "2d" ? "the plan, 2D" : look === "outside" ? "the 3D model from outside" : "the 3D model from above, roofs off";
  }

  /**
   * Shows a changed plan. A walk goes on from the same place: the same spot of the same room, if the room moved, or the
   * nearest clear one if something now stands there.
   */
  async update(source: string, plan: ResolvedPlan): Promise<void> {
    const at = this.standing();
    const old = at && this.find()?.at(at.x, at.y, at.storey);
    this.plan = plan;
    this.places = undefined;
    this.viewer.setSource(source);
    if (!at) return;
    const places = this.find()!;
    const room = old && places.same(old);
    const wanted = { ...at };
    if (old && room) {
      wanted.storey = places.storeyOf(room);
      wanted.x += room.bounds.minX - old.bounds.minX;
      wanted.y += room.bounds.minY - old.bounds.minY;
      // Past the wall of a room made smaller: back inside it.
      wanted.x = Math.max(room.bounds.minX + 250, Math.min(room.bounds.maxX - 250, wanted.x));
      wanted.y = Math.max(room.bounds.minY + 250, Math.min(room.bounds.maxY - 250, wanted.y));
    }
    const spot = places.nearest(wanted) ?? (room && places.spotIn(room));
    const now = this.standing();
    if (!spot || this.touring) return;
    if (now && now.storey === spot.storey && Math.hypot(now.x - spot.x, now.y - spot.y) < NEAR) return;
    await this.viewer.walkIn(spot);
  }

  /** The view goes back to an empty plan. */
  async reset(): Promise<void> {
    this.stop();
    this.plan = undefined;
    this.places = undefined;
    await this.viewer.apply({ mode: "2d" });
  }

  /** Stops a tour or a walk to a room where it is. */
  stop(): void {
    this.walk += 1;
    this.touring = false;
  }

  /**
   * Shows what a command asks. Says at once what will be seen, or why it cannot be; `done` resolves when the camera has
   * arrived, or for a tour when it has ended.
   */
  show(command: ViewCommand): { ok: boolean; said: string; done: Promise<void> } {
    const done = Promise.resolve();
    const places = this.find();
    if (command.view === "stop_tour") {
      this.stop();
      return { ok: true, said: "stopped the walk here", done };
    }
    if (!places) return { ok: false, said: "there is no plan yet to show", done };
    const storey = command.storey && housesOf(this.plan!).flatMap(({ plan }) => plan.storeys ?? []).find((one) => normalName(one.name) === normalName(command.storey!))?.name;
    if (command.view === "plan" || command.view === "3d" || command.view === "outside") {
      this.stop();
      const state: Partial<PlanViewState> = command.view === "plan" ? { mode: "2d" } : { mode: "3d", look: command.view === "3d" ? "top" : "outside" };
      if (storey) state.storey = storey;
      const said = { plan: "showing the plan", "3d": "showing the model in 3D", outside: "showing the house from outside" }[command.view];
      return { ok: true, said, done: this.viewer.apply(state) };
    }
    if (command.view === "tour") {
      if (places.tour().length === 0) return { ok: false, said: "there are no rooms to walk through yet", done };
      this.stop();
      return { ok: true, said: "starting a walk through the house", done: this.runTour() };
    }
    const from = this.standing();
    const room = command.room ? places.find(command.room, from?.storey) : undefined;
    if (command.room && !room) return { ok: false, said: `there is no ${spoken(command.room)} in the plan`, done };
    this.stop();
    const target = room ?? places.tour()[0];
    if (!target) return { ok: false, said: "there are no rooms to walk in yet", done };
    if (from) return { ok: true, said: `walking to the ${roomName(target)}`, done: this.go(places.route(from, target), this.walk).then(() => undefined) };
    const spot = places.spotIn(target);
    if (!spot) return { ok: false, said: `there is nowhere to stand in the ${roomName(target)}`, done };
    return { ok: true, said: `walking in the ${roomName(target)}`, done: this.viewer.walkIn(spot) };
  }

  /** Walks from spot to spot; false when something else was asked meanwhile. */
  private async go(spots: readonly Spot[], walk: number): Promise<boolean> {
    for (const spot of spots) {
      if (walk !== this.walk) return false;
      await this.viewer.walkIn(spot);
      // By the clock: a system that saves power may make each sleep last a second.
      for (const began = this.now(); this.now() - began < FLIGHT_LIMIT; await this.sleep(50)) {
        const at = this.standing();
        if (walk !== this.walk) return false;
        if (at && at.storey === spot.storey && Math.hypot(at.x - spot.x, at.y - spot.y) < NEAR && this.now() - began >= 1000) break;
      }
    }
    return walk === this.walk;
  }

  private async runTour(): Promise<void> {
    const walk = this.walk;
    this.touring = true;
    const seen = new Set<string>();
    const outside = this.find()?.outside();
    if (outside && !this.standing()) await this.go([outside], walk);
    // The plan may change on the way: the rooms still to see are asked for again each time.
    while (walk === this.walk) {
      const places = this.find();
      const room = places?.tour().find((one) => !seen.has(one.name));
      if (!places || !room) break;
      seen.add(room.name);
      const from = this.standing() ?? places.spotIn(room);
      if (!from || !(await this.go(places.route(from, room), walk))) continue;
      this.options.onRoom?.(room.name);
      await this.sleep(STAY);
    }
    if (walk !== this.walk) return;
    this.touring = false;
    this.options.onTourEnd?.();
  }
}

const normalName = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const roomName = (room: { name: string; label?: string }): string => (room.label ?? spoken(room.name)).toLowerCase();
