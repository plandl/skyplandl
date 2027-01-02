// What is looked at: the plan, the model, a walk through it. On a walk it takes the camera from room to room on foot, and
// on a tour through the house; and it keeps a walk where it is while the plan changes round it.

import type { ResolvedPlan } from "@plandl/core";
import type { PlanViewState, SunView } from "@plandl/viewer";
import { spoken } from "./describe.ts";
import { along, round } from "./flight.ts";
import type { Flight, Pose } from "./flight.ts";
import { homeWord, housesOf, isApartment } from "./house.ts";
import { Places } from "./places.ts";
import type { Spot } from "./places.ts";
import { momentOf, sunWords } from "./season.ts";
import type { Asked, Hour } from "./season.ts";
import { wordsAtEnd, wordsOn } from "./tour.ts";
import type { Step } from "./way.ts";

/** How the viewer's Sun strip is. A day or an hour chosen in it lights the model with the strip shut as well. */
export interface SunStrip {
  shown: boolean;
  open: boolean;
  chosen: boolean;
}

/** The part of @plandl/viewer's handle used here, so that a test can stand in for it. */
export interface Viewer {
  state(): PlanViewState;
  apply(state: Partial<PlanViewState>): Promise<void>;
  setSource(source: string): void;
  walkIn(spot: Spot): Promise<void>;
  /**
   * Takes the walker along a flight. "there" when it has ended; "cut" when the signal ended it, or another flight, or the
   * walk is over; "taken" when the person took the walk into their own hands.
   */
  glide(flight: Flight, signal: AbortSignal): Promise<Glided>;
  sunStrip(): SunStrip;
  /** Opens the Sun strip, if the sun is not shown, with the place and the north it keeps, and gives what it shows. */
  openSun(): SunView;
  /** Forgets the day and the hour chosen in the strip, as its Reset does. */
  resetSun(): void;
}

export type Glided = "there" | "cut" | "taken";

export const VIEWS = ["plan", "3d", "outside", "walk", "tour", "stop_tour", "go_on"] as const;
export type View = (typeof VIEWS)[number];

export interface ViewCommand {
  view: View;
  room?: string;
  storey?: string;
}

/** What came of an order to show something. */
export interface Shown {
  ok: boolean;
  said: string;
  /** What the person might wonder at. */
  note?: string;
  /** Resolves when it is seen. */
  done: Promise<void>;
}

export interface DirectorOptions {
  /** Waits, unless the signal is aborted. */
  sleep?: (ms: number) => Promise<void>;
  /** The clock, ms. */
  now?: () => number;
  /** A tour is coming into a room: what there is to say of it. */
  onRoom?: (words: string) => void;
  onTourEnd?: (words: string) => void;
  /** Somebody speaks, or something is being done: a tour waits in the room it is in. */
  busy?: () => boolean;
}

/** How long a tour stays in a room at least once it has looked round, ms. */
const STAY = 1300;
/** It does not wait for ever for words that never end. */
const LONGEST_WAIT = 60_000;
/** After the person has moved by hand, a tour goes on when they have been still for so long. */
const HANDS_OFF = 3000;
/** The viewer's own way in, from the drawing or from outside, takes 2 seconds at most; the first one waits for the model as well. */
const FLIGHT_LIMIT = 4000;
const NEAR = 60;
/** How fast it goes, mm a second: told to go somewhere, and on a tour; a longer way is gone faster, to be there in so many seconds. */
const PACE = { walk: { speed: 2600, within: 7 }, tour: { speed: 1800, within: 9 } };
const RADIANS = Math.PI / 180;

/** How far a tour has got. */
interface Tour {
  seen: Set<string>;
  storey: number | undefined;
}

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
  touring = false;
  /** The tour that is on, or was stopped and can go on. */
  private tour: Tour | undefined;
  /** What moves the camera now, and the way it goes. */
  private flying: { stop: AbortController; path: readonly Step[] } | undefined;
  /** The person does not want to stay in this room, or go to it. */
  private skip = false;
  /**
   * What there was before another day or hour was asked for: the Sun strip, open or not, with a day or an hour chosen in it
   * or not, and whether the view was taken from the plan to the house for it: in an apartment, to where one looks out.
   */
  private before: { sun: SunView; open: boolean; chosen: boolean; fromPlan: boolean; looksOut?: Spot } | undefined;
  /** Counts the changes of light: what is left to do for an older one is not done. */
  private lights = 0;
  /** The hour asked for that goes by the sun, and the time it was. */
  private hour: { hour: Hour; minutes: number } | undefined;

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
  private standing(): (Spot & { pitch: number }) | undefined {
    const walk = this.viewer.state().walk;
    return walk && { storey: walk.storey, x: walk.x, y: walk.y, heading: walk.heading, pitch: walk.pitch };
  }

  get walking(): boolean {
    return this.standing() !== undefined;
  }

  /** Whether "go on" is said of a tour: of one that is on, or of one that was stopped here. */
  get tourWaits(): boolean {
    return this.touring || (this.tour !== undefined && this.walking);
  }

  /** What is on the screen, for the model. */
  describe(): string {
    const { mode, look, sun } = this.viewer.state();
    const at = this.standing();
    const light = sun ? `; the sun and the season of ${sunWords(sun)}` : "";
    if (at) {
      const room = this.find()?.at(at.x, at.y, at.storey);
      return `walking ${room ? `in ${room.name}` : this.find()?.inCorridor(at.x, at.y) ? "in the building's corridor, at the front door" : "outside"}${this.touring ? ", on a tour" : this.tour ? ", a tour stopped on the way" : ""}${light}`;
    }
    return `${mode === "2d" ? "the plan, 2D" : look === "outside" ? "the 3D model from outside" : "the 3D model from above, roofs off"}${light}`;
  }

  /**
   * Shows a changed plan. A walk goes on from the same place: the same spot of the same room, if the room moved, or the
   * nearest clear one if something now stands there.
   */
  async update(source: string, plan: ResolvedPlan): Promise<void> {
    const at = this.standing();
    const { flying } = this;
    const old = at && this.find()?.at(at.x, at.y, at.storey);
    this.plan = plan;
    this.places = undefined;
    this.viewer.setSource(source);
    if (!at) return;
    const places = this.find()!;
    if (flying) {
      // On its way it goes on, if the way is still there; else it finds another from where it is.
      if (!places.allows(flying.path)) flying.stop.abort();
      return;
    }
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
    await this.fly(along(places.straightTo(at, spot), poseOf(at), at.heading * RADIANS, PACE.walk.speed), []);
  }

  /** The view goes back to an empty plan. */
  async reset(): Promise<void> {
    this.plan = undefined;
    this.places = undefined;
    await this.begin();
  }

  /** Another plan is looked at from the start: drawn, and not in the season asked for the last one. */
  async begin(): Promise<void> {
    this.stop();
    this.tour = undefined;
    if (this.before && this.viewer.state().sun) void this.lightBack(this.before);
    this.before = undefined;
    await this.viewer.apply({ mode: "2d" });
  }

  /** Whether another day or hour was asked for, and is still shown. */
  get lit(): boolean {
    return this.before !== undefined && this.viewer.state().sun !== undefined;
  }

  /**
   * Shows the house on another day or at another hour. It is a way of looking, as the views are: nothing in the plan
   * changes. A season is seen in the garden, so from the drawing the view goes outside; elsewhere it stays. From an
   * apartment it is seen in the city, from its balcony or out of a window.
   */
  light(asked: Asked): Shown {
    if (!this.plan) return { ok: false, said: "there is no plan yet to show", done: Promise.resolve() };
    this.lights += 1;
    const { mode } = this.viewer.state();
    const { shown, open, chosen } = this.viewer.sunStrip();
    const held = this.viewer.openSun();
    // Moved in the strip since, the time is the person's own.
    const hour = shown && this.hour?.minutes === held.minutes ? this.hour.hour : undefined;
    const moment = momentOf(asked, held, shown, this.plan, hour);
    if (!shown || !this.before) this.before = { sun: held, open, chosen, fromPlan: false };
    this.hour = moment.hour && { hour: moment.hour, minutes: moment.sun.minutes };
    const outside = mode === "2d";
    if (outside) this.before.fromPlan = true;
    if (outside && isApartment(this.plan)) {
      const places = this.find()!;
      const spot = places.balcony()?.spot ?? places.window();
      if (spot) {
        this.before.looksOut = spot;
        const done = this.viewer.apply({ sun: moment.sun, mode: "3d", look: "top" }).then(() => this.viewer.walkIn(spot));
        return { ok: true, said: moment.said, ...(moment.note ? { note: moment.note } : {}), done };
      }
    }
    const done = this.viewer.apply({ sun: moment.sun, ...(outside ? { mode: "3d", look: "outside" } : {}) });
    return { ok: true, said: moment.said, ...(moment.note ? { note: moment.note } : {}), done };
  }

  /** Back to how it was before that. */
  unlight(): Shown {
    const { sun, mode, look } = this.viewer.state();
    const { before } = this;
    this.before = undefined;
    if (!sun) return { ok: true, said: "it is shown as usual", done: Promise.resolve() };
    const [at, out] = [this.standing(), before?.looksOut];
    // Still where one was put to look out, or nearly.
    const there = out ? at !== undefined && at.storey === out.storey && Math.hypot(at.x - out.x, at.y - out.y) < 1000 : look === "outside" && !at;
    const toPlan = before?.fromPlan && mode === "3d" && there && !this.touring;
    let done = this.lightBack(before);
    if (toPlan) done = this.viewer.apply({ mode: "2d" });
    return { ok: true, said: toPlan ? "back to the plan as it was shown before" : "back to the usual light", done };
  }

  /** The day and the hour there were; the place and the north stay as they are now. */
  private async lightBack(before: { sun: SunView; open: boolean; chosen: boolean } | undefined): Promise<void> {
    const { sun } = this.viewer.state();
    this.hour = undefined;
    this.lights += 1;
    const { lights } = this;
    let done = Promise.resolve();
    if (sun && before) done = this.viewer.apply({ sun: { ...sun, dayOfYear: before.sun.dayOfYear, minutes: before.sun.minutes } });
    if (!before?.open) done = this.viewer.apply({ sun: undefined });
    await done;
    // Shown so, they count as chosen, and would go on lighting the model.
    if (!before?.chosen && lights === this.lights) this.viewer.resetSun();
  }

  /** Stops a tour or a walk to a room where it is. */
  stop(): void {
    this.walk += 1;
    this.touring = false;
    this.skip = false;
    this.flying?.stop.abort();
  }

  /**
   * Shows what a command asks. Says at once what will be seen, or why it cannot be; `done` resolves when the camera has
   * arrived, or for a tour when it has ended.
   */
  show(command: ViewCommand): Shown {
    const done = Promise.resolve();
    // From here on the view is the one asked for.
    if (this.before && command.view !== "stop_tour") this.before.fromPlan = false;
    const places = this.find();
    if (command.view === "stop_tour") {
      this.stop();
      return { ok: true, said: "stopped the walk here", done };
    }
    if (!places) return { ok: false, said: "there is no plan yet to show", done };
    const storey = command.storey && housesOf(this.plan!).flatMap(({ plan }) => plan.storeys ?? []).find((one) => normalName(one.name) === normalName(command.storey!))?.name;
    if (command.view === "outside" && isApartment(this.plan)) return this.goOut(places);
    if (command.view === "plan" || command.view === "3d" || command.view === "outside") {
      this.stop();
      const state: Partial<PlanViewState> = command.view === "plan" ? { mode: "2d" } : { mode: "3d", look: command.view === "3d" ? "top" : "outside" };
      if (storey) state.storey = storey;
      const said = { plan: "showing the plan", "3d": "showing the model in 3D", outside: "showing the house from outside" }[command.view];
      return { ok: true, said, done: this.viewer.apply(state) };
    }
    const level = storey === undefined ? undefined : places.rooms.map((room) => ({ room, at: places.storeyOf(room) })).find(({ room }) => room.storey === storey)?.at;
    if (command.view === "go_on" && this.touring) {
      this.skip = true;
      this.flying?.stop.abort();
      return { ok: true, said: "going on to the next room", done };
    }
    if (command.view === "tour" || command.view === "go_on") {
      const goesOn = command.view === "go_on" ? this.tour : undefined;
      if (command.view === "go_on" && !goesOn) return { ok: false, said: "there is no tour to go on with", done };
      if (places.stops(level).length === 0) return { ok: false, said: "there are no rooms to walk through yet", done };
      this.stop();
      this.tour = goesOn ?? { seen: new Set(), storey: level };
      return { ok: true, said: goesOn ? "going on with the tour" : `starting a tour of the ${homeWord(this.plan)}`, done: this.runTour(this.tour) };
    }
    const from = this.standing();
    const room = command.room ? places.find(command.room, from?.storey) : undefined;
    if (command.room && !room) return { ok: false, said: `there is no ${spoken(command.room)} in the plan`, done };
    const target = room ?? places.stops(level).sort((a, b) => b.area - a.area)[0];
    if (!target) return { ok: false, said: "there are no rooms to walk in yet", done };
    const spot = places.viewOf(target);
    if (!spot) return { ok: false, said: `there is nowhere to stand in the ${roomName(target)}`, done };
    this.stop();
    if (from) return { ok: true, said: `walking to the ${roomName(target)}`, done: this.travel(places.keyOf(target), this.walk).then(() => undefined) };
    return { ok: true, said: `walking in the ${roomName(target)}`, done: this.viewer.walkIn(spot) };
  }

  /** Out of an apartment there is no house to go round: one goes onto its balcony, or else into the corridor at its door. */
  private goOut(places: Places): Shown {
    const balcony = places.balcony();
    const spot = balcony?.spot ?? places.outside();
    if (!spot) return { ok: false, said: "an apartment is not seen from outside, and this one has no balcony or front door yet", done: Promise.resolve() };
    this.stop();
    const { walk } = this;
    const at = this.standing();
    const said = balcony ? "going out onto the balcony: an apartment is seen from inside its building" : "going out into the building's corridor: this apartment has no balcony";
    if (!at) return { ok: true, said, done: this.viewer.walkIn(spot) };
    const heading = spot.heading * RADIANS;
    if (balcony) return { ok: true, said, done: this.travel(places.keyOf(balcony.room), walk, undefined, heading).then(() => undefined) };
    const path = places.wayTo(at, spot);
    const done = path ? this.fly(along(path, poseOf(at), heading, PACE.walk.speed), path).then(() => undefined) : this.viewer.walkIn(spot);
    return { ok: true, said, done };
  }

  private async fly(flight: Flight, path: readonly Step[]): Promise<Glided> {
    const mine = { stop: new AbortController(), path };
    this.flying?.stop.abort();
    this.flying = mine;
    try {
      return await this.viewer.glide(flight, mine.stop.signal);
    } finally {
      if (this.flying === mine) this.flying = undefined;
    }
  }

  /** Walks in where the viewer does, from the drawing or from outside, and waits until it has landed. */
  private async land(spot: Spot, walk: number): Promise<boolean> {
    await this.viewer.walkIn(spot);
    // By the clock: a system that saves power may make each sleep last a second.
    for (const began = this.now(); this.now() - began < FLIGHT_LIMIT && walk === this.walk && !this.standing();) await this.sleep(50);
    return walk === this.walk && this.standing() !== undefined;
  }

  /**
   * On foot into a room, wherever the plan has it by then. Gives what else there is to look at from there; undefined when
   * something else was asked meanwhile, the walk was ended, or the person took it into their own hands, which a tour
   * waits out. With `faces`, radians, it comes to rest looking that way.
   */
  private async travel(key: string, walk: number, tour?: Before, faces?: number): Promise<number[] | undefined> {
    // Each change of the plan on the way may ask for another way.
    for (let tries = 0; tries < 12 && walk === this.walk && !this.skip; tries += 1) {
      const [at, places] = [this.standing(), this.find()];
      if (!at || !places) return undefined;
      // A terrace is no stop of a tour, but one can be sent there.
      const room = [...places.stops(), ...places.rooms].find((one) => places.keyOf(one) === key);
      const arrival = room && places.arrive(at, room);
      if (!arrival) return undefined;
      const { path } = arrival;
      const looks = faces === undefined ? arrival.looks : [faces];
      if (tour) {
        // Passed through is seen.
        for (const one of places.along(path)) if (one.roomType === "CIRCULATION") this.tour?.seen.add(places.keyOf(one));
        // The look it comes in with first, and then the others.
        const [last, before] = [path.at(-1)!, path[Math.max(0, path.length - 8)]!];
        const way = Math.atan2(last.y - before.y, last.x - before.x);
        looks.sort((a, b) => Math.cos(b - way) - Math.cos(a - way));
      }
      const { speed, within } = tour ? PACE.tour : PACE.walk;
      const flight = along(path, poseOf(at), looks[0]!, Math.max(speed, (path.length * 100) / within));
      const flown = this.fly(flight, path);
      if (tour) {
        // It is told of as it is come into.
        let enters = 0;
        while (enters < flight.lasts - 1500 && places.at(flight.at(enters).x, flight.at(enters).y, places.storeyOf(room)) !== room) enters += 200;
        let flying = true;
        void flown.then(() => { flying = false; });
        for (const began = this.now(); flying && this.now() - began < enters;) await this.sleep(50);
        if (flying || (await flown) === "there") this.tell(wordsOn(places, room, tour), tour, walk);
      }
      const result = await flown;
      if (walk !== this.walk || !this.standing()) return undefined;
      if (result === "there") return looks.slice(1);
      if (result === "taken" && !(tour && (await this.handsOff(walk)))) return undefined;
    }
    return undefined;
  }

  private tell(words: string, tour: Before, walk: number): void {
    if (tour.told || walk !== this.walk || this.skip) return;
    tour.told = true;
    this.options.onRoom?.(words);
  }

  /** Waits until the person has stopped moving about; false when the walk is over. */
  private async handsOff(walk: number): Promise<boolean> {
    let last = this.standing();
    for (let since = this.now(); this.now() - since < HANDS_OFF;) {
      await this.sleep(200);
      const at = this.standing();
      if (walk !== this.walk || !at) return false;
      if (at.x !== last!.x || at.y !== last!.y || at.heading !== last!.heading) since = this.now();
      last = at;
    }
    return true;
  }

  private async runTour(tour: Tour): Promise<void> {
    const walk = this.walk;
    this.touring = true;
    const begin = this.find()!;
    if (!this.standing()) {
      // From in front of the house; to a storey of its own, on that storey.
      const first = begin.stops(tour.storey).find((room) => room.roomType === "CIRCULATION") ?? begin.stops(tour.storey)[0]!;
      const spot = (tour.storey === undefined || tour.storey === begin.groundIndex ? begin.outside() : undefined) ?? begin.viewOf(first);
      if (!spot || !(await this.land(spot, walk))) return this.over(walk);
    }
    // The plan may change on the way: the rooms still to see are asked for again each time.
    while (walk === this.walk) {
      const [places, at] = [this.find(), this.standing()];
      if (!places || !at) return this.over(walk);
      const room = places.next(at, tour.seen, tour.storey);
      if (!room) break;
      this.skip = false;
      const key = places.keyOf(room);
      const first = tour.seen.size === 0;
      tour.seen.add(key);
      const looks = await this.travel(key, walk, { first, storey: at.storey, told: false });
      if (walk !== this.walk) return;
      if (looks) await this.look(looks, walk);
      await this.stay(walk);
    }
    if (walk !== this.walk) return;
    this.over(walk);
    const places = this.find();
    if (places) this.options.onTourEnd?.(wordsAtEnd(places, tour.storey));
  }

  /** The tour has come to its end, or there is nothing to go on in. */
  private over(walk: number): void {
    if (walk !== this.walk) return;
    this.touring = false;
    this.tour = undefined;
  }

  private async look(looks: readonly number[], walk: number): Promise<void> {
    const at = this.standing();
    const places = this.find();
    if (!at || !places || looks.length === 0 || this.skip) return;
    // A moment to see what one came in to.
    await this.wait(700, walk);
    if (walk !== this.walk || this.skip) return;
    const [here] = places.straightTo(at, at);
    if ((await this.fly(round({ ...poseOf(at), ...here! }, looks), [])) === "taken") await this.handsOff(walk);
  }

  /** In a room, until there is nothing more to hear of it. */
  private async stay(walk: number): Promise<void> {
    const at = this.standing();
    await this.wait(STAY, walk);
    for (const began = this.now(); walk === this.walk && !this.skip && this.options.busy?.() && this.now() - began < LONGEST_WAIT;) await this.sleep(100);
    // They look round for themselves.
    const now = this.standing();
    if (at && now && walk === this.walk && !this.skip && (at.x !== now.x || at.y !== now.y || at.heading !== now.heading)) await this.handsOff(walk);
  }

  private async wait(ms: number, walk: number): Promise<void> {
    for (const began = this.now(); walk === this.walk && !this.skip && this.now() - began < ms;) await this.sleep(50);
  }
}

/** Where a tour comes from into a room, and whether the room was told of. */
interface Before {
  first: boolean;
  storey: number;
  told: boolean;
}

const poseOf = ({ x, y, heading, pitch }: Spot & { pitch?: number }): Pose => ({ x, y, z: 0, heading: heading * RADIANS, pitch: (pitch ?? 0) * RADIANS });
const normalName = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const roomName = (room: { name: string; label?: string }): string => (room.label ?? spoken(room.name)).toLowerCase();
