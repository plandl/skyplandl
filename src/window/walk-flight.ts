// The camera taken through the house: the viewer's own walker is put along a flight (engine/flight.ts), frame by frame, so
// that what the viewer says of the walk is right all the way, and the person can take over at any moment.

import type { Glided } from "../engine/director.ts";
import { COMES_TO_REST, stopping, takingOver } from "../engine/flight.ts";
import type { Flight, Pose } from "../engine/flight.ts";

export interface WalkerHost {
  /** Where the walker is; undefined off a walk, and while the viewer flies into one. */
  walker(): Pose | undefined;
  /** Puts the walker there, and the camera at their eyes. */
  put(pose: Pose): void;
}

/** The keys that walk. */
const WALKS = /^(Arrow(Up|Down|Left|Right)|[wasd])$/i;
const still = matchMedia("(prefers-reduced-motion: reduce)");

export class WalkFlight {
  private readonly host: WalkerHost;
  private now: { flight: Flight; start: number; frame: number; timer: number; end: (how: Glided) => void } | undefined;

  constructor(container: HTMLElement, host: WalkerHost) {
    this.host = host;
    // Before the viewer hears of it: it then walks on from where the walker is.
    container.addEventListener("pointerdown", () => this.finish("taken"), { capture: true });
    container.addEventListener("keydown", ({ key }) => { if (WALKS.test(key)) this.finish("taken"); }, { capture: true });
  }

  get on(): boolean {
    return this.now !== undefined;
  }

  glide(flight: Flight, signal: AbortSignal): Promise<Glided> {
    const from = this.host.walker();
    if (!from || signal.aborted) return Promise.resolve("cut");
    if (still.matches) {
      this.finish("cut");
      this.host.put(flight.at(flight.lasts));
      return Promise.resolve("there");
    }
    const time = performance.now();
    const last = this.now;
    // From rest too: what the viewer says of the walker is rounded.
    const joined = last ? takingOver(last.flight, time - last.start, flight) : takingOver({ lasts: 0, at: () => from }, 0, flight);
    this.finish("cut");
    return new Promise((done) => {
      const stop = (): void => {
        const { now } = this;
        if (!now || now.end !== end) return;
        // It comes to rest unless another flight takes over, which is asked for at once or not at all.
        const [gone, going] = [performance.now() - now.start, now.flight];
        end("cut");
        this.run(stopping(going, gone), () => {});
      };
      const end = (how: Glided): void => { signal.removeEventListener("abort", stop); done(how); };
      signal.addEventListener("abort", stop);
      this.run(joined, end);
    });
  }

  private run(flight: Flight, end: (how: Glided) => void): void {
    const { now: old } = this;
    if (old) { cancelAnimationFrame(old.frame); clearTimeout(old.timer); }
    const start = performance.now();
    const step = (): void => {
      const { now } = this;
      if (!now) return;
      const gone = performance.now() - now.start;
      // Esc, or another view: the walk is over.
      if (!this.host.walker()) return this.finish("cut");
      this.host.put(now.flight.at(gone));
      if (gone >= now.flight.lasts) return this.finish("there");
      cancelAnimationFrame(now.frame);
      now.frame = requestAnimationFrame(step);
    };
    // Also in a window that is not seen, where no frames are drawn.
    this.now = { flight, start, frame: requestAnimationFrame(step), timer: window.setTimeout(step, flight.lasts + COMES_TO_REST), end };
  }

  finish(how: Glided): void {
    const { now } = this;
    if (!now) return;
    this.now = undefined;
    cancelAnimationFrame(now.frame);
    clearTimeout(now.timer);
    now.end(how);
  }
}
