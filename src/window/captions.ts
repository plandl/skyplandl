// What stands over the picture for a moment: the person's words as they say them, and under them what the app answers
// or did. Nothing of it is a history: words go once they are carried out and could be read, an answer once it could be
// read, and a question when the person speaks again. No DOM here: app.ts paints what `now` gives.

export type Kind = "voice" | "done" | "failed";

export interface Caption {
  text: string;
  kind: Kind;
}

export interface Shown {
  said: string | undefined;
  told: Caption | undefined;
}

/** How long the last word stays, ms, and an answer that the person's next words push away. */
export const SAID = 2600;
const PUSHED = 500;
/** An unanswered question goes after this long. */
const ASKED = 60_000;
/** What was done is told in so many pieces; the rest is counted. The plan shows them all. */
const PIECES = 2;

/** Time enough to read it, ms. */
export const readable = (text: string): number => Math.max(3200, Math.min(9000, 1800 + 55 * text.length));

const sentence = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);

export class Captions {
  private line: object | undefined;
  private words = "";
  private wordAt = -Infinity;
  /** What the person should know for as long as it holds, while there is nothing else to tell. */
  hint: string | undefined;
  private told: (Caption & { until: number }) | undefined;

  /** The person says it: `line` is the same for a line as long as it grows. */
  person(line: object, text: string, now: number): void {
    // An answer to what was said before gives way to new words.
    if (line !== this.line && this.told) this.told.until = Math.min(this.told.until, now + PUSHED);
    this.line = line;
    this.words = text.trim();
    this.wordAt = now;
  }

  /** The app answers. */
  voice(text: string, now: number): void {
    const words = text.trim();
    if (words !== "") this.tell(words, "voice", now, /[?？؟]$/.test(words) ? ASKED : readable(words));
  }

  /** What was done, and what could not be. */
  report(done: readonly string[], failed: readonly string[], now: number): void {
    const all = failed.length > 0 ? failed : done;
    if (all.length === 0) return;
    const more = all.length - PIECES;
    const text = [...all.slice(0, PIECES).map(sentence), ...(more > 0 ? [`and ${more} more`] : [])].join(" · ");
    this.tell(text, failed.length > 0 ? "failed" : "done", now, readable(text));
  }

  private tell(text: string, kind: Kind, now: number, lasts: number): void {
    this.told = { text, kind, until: now + lasts };
  }

  clear(): void {
    this.line = undefined;
    this.words = "";
    this.told = undefined;
  }

  /** What is to be seen now; `working` while the last words are still being carried out. */
  now(now: number, working: boolean): Shown {
    const { words, wordAt, told, hint } = this;
    return {
      said: words !== "" && (working || now - wordAt < SAID) ? words : undefined,
      told: told && now < told.until ? { text: told.text, kind: told.kind } : hint === undefined ? undefined : { text: hint, kind: "voice" }
    };
  }
}
