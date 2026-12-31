// What was said, as it arrives: fragments of the person's speech and of the voice's, with no end-of-turn event. The
// builder takes the person's new words from here, a clause or so at a time.

export type Speaker = "person" | "voice";

export interface Utterance {
  speaker: Speaker;
  text: string;
  /** When its first and its last fragment came, ms (the app's clock). */
  began: number;
  at: number;
  /** It came at once, not word by word. */
  whole?: true;
}

/** A silence longer than this starts a new line of the transcript, ms; a shorter one does if the other has spoken since. */
const NEW_LINE_AFTER = 1800;
const NEW_TURN_AFTER = 700;
const KEPT = 400;

export class Transcript {
  readonly lines: Utterance[] = [];
  private fresh = "";
  private freshSince: number | undefined;
  private freshAt = 0;
  private freshWhole = false;
  private readonly listeners = new Set<(speaker: Speaker) => void>();

  onChange(listener: (speaker: Speaker) => void): void {
    this.listeners.add(listener);
  }

  add(speaker: Speaker, delta: string, at: number): void {
    if (delta === "") return;
    // The other speaker's fragments may fall between two of this one's: speech overlaps.
    const own = this.lines.slice(-3).findLast((line) => line.speaker === speaker && !line.whole);
    const goesOn = own !== undefined && at - own.at < (own === this.lines.at(-1) ? NEW_LINE_AFTER : NEW_TURN_AFTER);
    if (goesOn) {
      own.text += delta;
      own.at = at;
    } else this.push({ speaker, text: delta.trimStart(), began: at, at });
    // One space between: a fragment often brings its own, and an order such as "go to the kitchen" is known by its words.
    if (speaker === "person") this.gather(goesOn ? delta : ` ${delta.trimStart()}`, at);
    this.tell(speaker);
  }

  /** A line of the person's that comes at once: the tests' way in, without a voice. */
  enter(text: string, at: number): void {
    this.push({ speaker: "person", text, began: at, at, whole: true });
    this.gather(` ${text}`, at);
    this.freshWhole = true;
    this.tell("person");
  }

  /** A line the app writes for the voice when no voice is connected. */
  reply(text: string, at: number): void {
    this.push({ speaker: "voice", text, began: at, at, whole: true });
    this.tell("voice");
  }

  private push(line: Utterance): void {
    this.lines.push(line);
    if (this.lines.length > KEPT) this.lines.shift();
  }

  private gather(text: string, at: number): void {
    this.fresh += text;
    this.freshSince ??= at;
    this.freshAt = at;
  }

  private tell(speaker: Speaker): void {
    for (const listener of this.listeners) listener(speaker);
  }

  /** The person's words nobody has acted on yet. */
  get pending(): { text: string; words: number; since: number; at: number; whole: boolean } {
    const text = this.fresh.trim();
    return { text, words: text === "" ? 0 : text.split(/\s+/).length, since: this.freshSince ?? 0, at: this.freshAt, whole: this.freshWhole };
  }

  /** Takes the new words, to act on them. */
  take(): string {
    const text = this.fresh.trim();
    this.fresh = "";
    this.freshSince = undefined;
    this.freshWhole = false;
    return text;
  }

  /** The last of the conversation, oldest first, as the model reads it. */
  recent(count = 24): string {
    return this.lines.slice(-count).map(({ speaker, text }) => `${speaker === "person" ? "Person" : "Voice"}: ${text.trim()}`).join("\n");
  }

  clear(): void {
    this.lines.length = 0;
    this.take();
  }
}
