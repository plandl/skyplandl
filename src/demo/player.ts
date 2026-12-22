// Plays the script: its words come one by one, as fast as people speak, and go where a voice's transcript goes.

import type { Turn } from "./script.ts";
import type { SimulatedModel } from "./simulated.ts";
import { wait } from "./simulated.ts";
import type { Transcript } from "../engine/transcript.ts";

export interface PlayerHost {
  transcript: Transcript;
  model: SimulatedModel;
  /** Nothing is being built and nothing waits to be. */
  settled(): boolean;
  now(): number;
  onTurn?(turn: Turn, index: number): void;
}

/** 165 words a minute, ms a word. */
export const WORD = 60_000 / 165;

/** Plays the turns; `speed` 2 is twice as fast. Resolves at the end, or when stopped. */
export async function play(turns: readonly Turn[], host: PlayerHost, signal: AbortSignal, speed = 1): Promise<void> {
  try {
    for (const [index, turn] of turns.entries()) {
      host.model.expect(turn);
      host.onTurn?.(turn, index);
      for (const word of turn.says.split(" ")) {
        host.transcript.add("person", ` ${word}`, host.now());
        await wait(WORD / speed, signal);
      }
      while (!host.settled()) await wait(20, signal);
      host.transcript.add("voice", `${turn.voice} `, host.now());
      await wait(turn.pause / speed, signal);
      // The next words begin a new line.
      if (speed > 1) await wait(0, signal);
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}
