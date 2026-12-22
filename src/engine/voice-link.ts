// Between the builder and the voice: what the voice is told aloud, what it is told silently, and when. The voice hears
// the person itself; it hands over a request ("delegation") and waits to be told what came of it.

import type { StepReport } from "./builder.ts";

export interface VoiceLine {
  /** Spoken, in the voice's own words. */
  aloud(text: string, delegation: string | null): void;
  /** Known to the voice, not spoken. */
  silent(text: string, delegation: string | null): void;
}

export class VoiceLink {
  private readonly line: VoiceLine;
  private readonly settled: () => boolean;
  private delegation: string | undefined;
  private untold: string[] = [];

  constructor(line: VoiceLine, settled: () => boolean) {
    this.line = line;
    this.settled = settled;
  }

  /** The voice hands over a request. Its automatic "one moment" is held back: the plan is already changing. */
  delegated(id: string): void {
    this.delegation = id;
    this.line.silent("", id);
  }

  report({ done, failed, say }: StepReport): void {
    const told = done.length > 0 ? sentence(`Done: ${done.join("; ")}`) : "";
    // What the model wants said, and what went wrong, is said at once.
    const urgent = [...say, ...(say.length === 0 ? failed.map((one) => sentence(`Could not do it: ${one.slice(0, 300)}`)) : [])];
    if (urgent.length > 0) {
      this.line.aloud([...this.untold, told, ...urgent].filter(Boolean).join(" "), this.delegation ?? null);
      this.untold = [];
      this.delegation = undefined;
      return;
    }
    if (told) {
      this.untold.push(told);
      if (this.delegation === undefined) this.line.silent(`${told} The person can see it. No need to say it.`, null);
    }
    this.flush();
  }

  /** Answers the voice's request, once nothing is left to do for it. */
  flush(): void {
    if (this.delegation === undefined || !this.settled()) return;
    const what = this.untold.join(" ") || "Nothing on the plan needed to change.";
    this.line.aloud(what.slice(-1200), this.delegation);
    this.untold = [];
    this.delegation = undefined;
  }

  reset(): void {
    this.delegation = undefined;
    this.untold = [];
  }
}

const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);
