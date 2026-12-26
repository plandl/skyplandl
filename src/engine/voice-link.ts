// Between the builder and the voice. The voice model says only what it is given here, so it never tells of a change that
// was not made. A line sent while the person speaks, or while the voice does, would be lost: it waits here.

import type { StepReport } from "./builder.ts";

/** More than this is not worth hearing: the person sees the plan. */
const TOLD = 600;
const FAILED = "could not do it: ";

export class VoiceLink {
  private readonly speak: (text: string) => void;
  private readonly settled: () => boolean;
  private exact: string[] = [];
  private done: string[] = [];
  /** Sent, and not begun to be heard. */
  private sent: string[] = [];
  private personSpeaks = false;
  private voiceSpeaks = false;

  constructor(speak: (text: string) => void, settled: () => boolean) {
    this.speak = speak;
    this.settled = settled;
  }

  /** Whether somebody speaks, or there is something still to say. */
  get busy(): boolean {
    return this.personSpeaks || this.voiceSpeaks || this.sent.length > 0 || this.exact.length > 0;
  }

  report({ done, failed, say, quick }: StepReport): void {
    // A newer question takes the place of an older one, and so does a change: it was answered.
    if (say.length > 0 || (!quick && done.length > 0)) this.exact = [...say];
    if (say.length === 0) this.done.push(...failed.map((one) => `${FAILED}${one.slice(0, 300)}`));
    // What a short order did is on the screen at once: "3D" needs no answer.
    if (!quick) this.done.push(...done);
    this.flush();
  }

  /** A sentence of the app's own. */
  say(text: string): void {
    this.exact.push(text);
    this.flush();
  }

  person(speaks: boolean): void {
    this.personSpeaks = speaks;
    if (speaks) {
      // The person came first: the line was dropped. What was done they see; a question is asked again.
      this.exact.unshift(...this.sent);
      this.sent = [];
      this.done = this.done.filter((one) => one.startsWith(FAILED));
    } else this.flush();
  }

  voice(speaks: boolean): void {
    this.voiceSpeaks = speaks;
    if (speaks) this.sent = [];
    else this.flush();
  }

  /** Says what there is to say, once nothing is left to do and nobody speaks. */
  flush(): void {
    if (this.personSpeaks || this.voiceSpeaks || this.sent.length > 0 || !this.settled()) return;
    if (this.exact.length > 0) this.speak(`SAY: ${this.exact.join(" ")}`);
    else if (this.done.length > 0) this.speak(`TELL: ${worthTelling(this.done).join("; ").slice(-TOLD)}`);
    else return;
    this.sent = this.exact;
    this.exact = [];
    this.done = [];
  }

  reset(): void {
    this.exact = [];
    this.done = [];
    this.sent = [];
    this.personSpeaks = false;
    this.voiceSpeaks = false;
  }
}

/** Pieces that were moved to make room, and the undoing itself, only when there is nothing else to tell. */
function worthTelling(done: string[]): string[] {
  const main = done.filter((one) => !/^(moved|changed|undid|redid) /.test(one));
  return main.length > 0 ? main : done;
}
