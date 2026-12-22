// How long from words to the plan: from the last word a step was asked with, as it was heard, to its first and last change on
// screen.

export interface StepTiming {
  words: string;
  /** When the first change was drawn, ms. */
  at: number;
  /** ms from the last word to the first change, and to the last one. */
  first: number;
  last: number;
  /** How many changes were drawn. */
  changes: number;
  /** The person was still speaking when the first one was drawn. */
  whileSpeaking: boolean;
}

export class Latency {
  readonly steps: StepTiming[] = [];
  private lastWord = 0;
  private open: { words: string; asked: number; drawn: number[]; whileSpeaking: boolean } | undefined;

  /** A word was heard that ended at `at`. */
  word(at: number): void {
    this.lastWord = at;
  }

  begin(words: string): void {
    this.open = { words, asked: this.lastWord, drawn: [], whileSpeaking: false };
  }

  drawn(at: number): void {
    if (!this.open) return;
    if (this.open.drawn.length === 0) this.open.whileSpeaking = this.lastWord > this.open.asked;
    this.open.drawn.push(at);
  }

  end(): StepTiming | undefined {
    const step = this.open;
    this.open = undefined;
    if (!step || step.drawn.length === 0) return undefined;
    const timing = { words: step.words, at: step.drawn[0]!, first: step.drawn[0]! - step.asked, last: step.drawn.at(-1)! - step.asked, changes: step.drawn.length, whileSpeaking: step.whileSpeaking };
    this.steps.push(timing);
    return timing;
  }
}
