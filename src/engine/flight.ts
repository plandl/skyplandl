// How the camera goes along a way: it sets off gently, looks where it is going, slows down to turn and comes to rest
// facing what there is to see. Each flight is worked out whole before it begins, so it is the same at any frame rate.

import type { Step } from "./way.ts";

/** The feet, plan millimetres, and the look, radians: heading anticlockwise from the drawing's +X, pitch up from level. */
export interface Pose extends Step {
  heading: number;
  pitch: number;
}

export interface Flight {
  /** ms. */
  lasts: number;
  at(ms: number): Pose;
}

/** mm and s. */
const GATHERS = 2600;
const BRAKES = 1900;
/** How far ahead on the way it looks, mm, and from how far off it turns to what it will face. */
const AHEAD = 1100;
const FACES = 1700;
/** Turning, radians and s: the spring that turns it, and no faster than this. */
const SPRING = 14;
const FASTEST_TURN = 1.75;
const TICK = 1 / 60;
const LONGEST = 40;
/** A new flight takes over from the one it cuts short in this time, ms, and one that is stopped comes to rest. */
export const TAKES_OVER = 500;
export const COMES_TO_REST = 450;

const held = (value: number, least: number, most: number): number => Math.max(least, Math.min(most, value));
const eased = (share: number): number => { const at = held(share, 0, 1); return at * at * (3 - 2 * at); };
export const turnBetween = (from: number, to: number): number => Math.atan2(Math.sin(to - from), Math.cos(to - from));

export function mixed(from: Pose, to: Pose, share: number): Pose {
  const mix = (a: number, b: number): number => a + (b - a) * share;
  return { x: mix(from.x, to.x), y: mix(from.y, to.y), z: mix(from.z, to.z), heading: from.heading + turnBetween(from.heading, to.heading) * share, pitch: mix(from.pitch, to.pitch) };
}

function played(poses: readonly Pose[]): Flight {
  const lasts = (poses.length - 1) * TICK * 1000;
  return {
    lasts,
    at: (ms) => {
      const at = held(ms, 0, lasts) / (TICK * 1000);
      const index = Math.min(poses.length - 2, Math.floor(at));
      return index < 0 ? poses[0]! : mixed(poses[index]!, poses[index + 1]!, at - index);
    }
  };
}

/** Along a way, from the look there is now to the heading `faces`; `speed` in mm a second. */
export function along(path: readonly Step[], from: { heading: number; pitch: number }, faces: number, speed: number): Flight {
  const far = [0];
  for (let index = 1; index < path.length; index += 1) far.push(far[index - 1]! + Math.hypot(path[index]!.x - path[index - 1]!.x, path[index]!.y - path[index - 1]!.y, path[index]!.z - path[index - 1]!.z));
  const length = far.at(-1)!;
  let near = 1;
  const point = (at: number): Step => {
    const where = held(at, 0, length);
    while (near < path.length - 1 && far[near]! < where) near += 1;
    while (near > 1 && far[near - 1]! > where) near -= 1;
    const [a, b] = [path[near - 1]!, path[near] ?? path[near - 1]!];
    const share = far[near] === undefined || far[near] === far[near - 1] ? 0 : (where - far[near - 1]!) / (far[near]! - far[near - 1]!);
    return { x: a.x + (b.x - a.x) * share, y: a.y + (b.y - a.y) * share, z: a.z + (b.z - a.z) * share };
  };
  let [gone, pace, turning, tilting] = [0, 0, 0, 0];
  let { heading, pitch } = from;
  const poses: Pose[] = [{ ...point(0), heading, pitch }];
  while (poses.length * TICK < LONGEST) {
    const left = length - gone;
    const [here, there] = [point(gone), point(gone + AHEAD)];
    const flat = Math.hypot(there.x - here.x, there.y - here.y);
    const way = flat > 60 ? Math.atan2(there.y - here.y, there.x - here.x) : faces;
    const wanted = way + turnBetween(way, faces) * eased(1 - left / FACES);
    const tilt = flat > 300 ? held(Math.atan2(there.z - here.z, flat) * 0.6, -0.35, 0.35) * eased(left / FACES) : 0;
    const off = turnBetween(heading, wanted);
    if (left < 2 && Math.abs(off) < 0.004 && Math.abs(turning) < 0.02) break;
    turning = held(turning + (SPRING * off - 2 * Math.sqrt(SPRING) * turning) * TICK, -FASTEST_TURN, FASTEST_TURN);
    heading += turning * TICK;
    tilting += (SPRING * (tilt - pitch) - 2 * Math.sqrt(SPRING) * tilting) * TICK;
    pitch += tilting * TICK;
    // It does not go sideways or backwards: turned away, it turns first.
    const most = Math.min(speed * held(Math.cos(off) ** 2 * Math.sign(Math.cos(off)), 0.06, 1), Math.sqrt(2 * BRAKES * left) + 25);
    pace = pace < most ? Math.min(most, pace + GATHERS * TICK) : Math.max(most, pace - 2 * GATHERS * TICK);
    if (left <= pace * TICK) { gone = length; pace = 0; } else gone += pace * TICK;
    poses.push({ ...point(gone), heading, pitch });
  }
  poses.push({ ...path.at(-1)!, heading: heading + turnBetween(heading, faces), pitch: 0 });
  return played(poses);
}

/** Looks round from one place: to each heading in turn, with a moment at each but the last. */
export function round(from: Pose, headings: readonly number[], moment = 900): Flight {
  const poses = [from];
  const wait = Math.round(moment / 1000 / TICK);
  let heading = from.heading;
  headings.forEach((next, index) => {
    const turn = turnBetween(heading, next);
    const ticks = Math.max(1, Math.round((0.7 + Math.abs(turn) / 0.62) / TICK));
    for (let tick = 1; tick <= ticks; tick += 1) poses.push({ ...from, pitch: from.pitch * (1 - eased(tick / ticks)), heading: heading + turn * eased(tick / ticks) });
    heading += turn;
    if (index < headings.length - 1) for (let tick = 0; tick < wait; tick += 1) poses.push(poses.at(-1)!);
  });
  return played(poses);
}

/** `next`, taken over from where `last` has got to after `gone` ms, so that the camera neither jumps nor stops dead. */
export function takingOver(last: Flight, gone: number, next: Flight): Flight {
  return { lasts: Math.max(next.lasts, TAKES_OVER), at: (ms) => (ms >= TAKES_OVER ? next.at(ms) : mixed(last.at(gone + ms), next.at(ms), eased(ms / TAKES_OVER))) };
}

/** The flight stopped after `gone` ms: a little further on its way, and at rest. */
export function stopping(flight: Flight, gone: number): Flight {
  return { lasts: COMES_TO_REST, at: (ms) => { const t = held(ms / COMES_TO_REST, 0, 1); return flight.at(gone + COMES_TO_REST * (t - (t * t) / 2)); } };
}
