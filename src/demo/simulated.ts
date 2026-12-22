// A model that answers from the script instead of the network, about as slowly as a real one.

import type { ModelClient, ModelRequest } from "../shared/model.ts";
import type { Answer, Turn } from "./script.ts";

export interface SimulatedTimes {
  /** Until the first call is whole, ms, and from one call to the next. */
  first: number;
  each: number;
}

export const wait = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((done, stop) => {
    if (signal?.aborted) return stop(new Error("Stopped"));
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", () => { clearTimeout(timer); stop(new Error("Stopped")); }, { once: true });
  });

export class SimulatedModel implements ModelClient {
  readonly requests: ModelRequest[] = [];
  private heard = "";
  private answers: Answer[] = [];
  private repair: Answer["repair"];
  private count = 0;
  private readonly times: SimulatedTimes;

  constructor(times: SimulatedTimes = { first: 700, each: 350 }) {
    this.times = times;
  }

  /** What the person is about to say, and how it will be answered. */
  expect(turn: Turn): void {
    this.answers = [...turn.answers];
    this.heard = "";
  }

  async ask(request: ModelRequest, onEvent: Parameters<ModelClient["ask"]>[1], signal: AbortSignal): Promise<void> {
    this.requests.push(structuredClone(request));
    const last = request.messages.at(-1)!;
    const calls = last.role === "tool" ? [...(this.repair ?? [])] : [];
    this.repair = undefined;
    if (last.role === "user") this.heard += ` ${/NEW WORDS\n"([\s\S]*)"$/.exec(last.content)?.[1] ?? ""}`;
    while (this.answers[0]?.heard.test(this.heard)) {
      const answer = this.answers.shift()!;
      calls.push(...answer.calls);
      if (answer.repair) this.repair = answer.repair;
    }
    for (const [index, [name, args]] of calls.entries()) {
      await wait(index === 0 ? this.times.first : this.times.each, signal);
      this.count += 1;
      onEvent({ type: "call", call: { id: `call_${this.count}`, name, args: JSON.stringify(args) } });
    }
    if (calls.length === 0) await wait(this.times.first, signal);
    onEvent({ type: "usage", cost: 0, input: 0, cached: 0, output: 0 });
  }
}
