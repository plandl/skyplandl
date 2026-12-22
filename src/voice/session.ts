// The voice session as the window sees it: on, muted, asleep, off; what it costs; and when it goes to sleep by itself.

import type { LiveEvent, SkyApi } from "../shared/api.ts";
import { SAMPLE_RATE, VOICE_DOLLARS_PER_MINUTE } from "../shared/providers.ts";
import { Audio } from "./audio.ts";

export type VoiceState = "off" | "connecting" | "listening" | "muted" | "asleep";

export interface VoiceHost {
  onState(state: VoiceState): void;
  onLevel(level: number): void;
  onWords(speaker: "person" | "voice", text: string): void;
  onSpeaking(speaker: "person" | "voice", speaks: boolean): void;
  onCost(dollars: number): void;
  onProblem(message: string): void;
}

/** Connected but silent costs as much as talking: after this long without a word it goes to sleep, ms. */
export const SLEEP_AFTER = 150_000;
export const SLEEP_MUTED_AFTER = 45_000;
/** What is said while it connects is kept and sent then, at most this many ms. */
const EARLY = 15_000;
/** The echo canceller takes the person's words out with the voice's while both speak, so the voice stops at once when
    the microphone hears something: this loud, for this long, ms. What is left of the voice's own echo is quieter. */
const HEARD = 0.03;
const HEARD_FOR = 80;

export class VoiceSession {
  private readonly api: SkyApi["live"];
  private readonly host: VoiceHost;
  private audio: Audio | undefined;
  private now: VoiceState = "off";
  private lastWord = 0;
  /** How long the microphone has heard something over the voice, ms. */
  private over = 0;
  private answering = false;
  private spent = 0;
  private current = 0;
  /** When the session began: it costs by the minute from then. */
  private began: number | undefined;
  private early: ArrayBuffer[] = [];
  /** The voice was cut off: the rest of that answer is not played. */
  private cut = false;
  private watch: ReturnType<typeof setInterval> | undefined;

  constructor(api: SkyApi["live"], host: VoiceHost) {
    this.api = api;
    this.host = host;
    api.onEvent((event) => this.event(event));
  }

  get state(): VoiceState {
    return this.now;
  }

  get on(): boolean {
    return this.now === "listening" || this.now === "muted";
  }

  private set(state: VoiceState): void {
    this.now = state;
    this.host.onState(state);
  }

  async start(): Promise<void> {
    if (this.now !== "off" && this.now !== "asleep") return;
    this.early = [];
    this.set("connecting");
    try {
      await this.api.start();
      const audio = await Audio.open((pcm, level) => {
        if (this.now === "connecting") {
          this.early.push(pcm);
          if (this.early.length * (pcm.byteLength / 2 / SAMPLE_RATE) * 1000 > EARLY) this.early.shift();
        } else if (this.now === "listening") {
          this.api.audio(pcm);
          // The canceller leaves speech in shreds: a quiet moment takes back only half of a loud one.
          const ms = (pcm.byteLength / 2 / SAMPLE_RATE) * 1000;
          this.over = this.speaks ? Math.max(0, this.over + (level > HEARD ? ms : -ms / 2)) : 0;
          if (this.over >= HEARD_FOR) this.hush();
        } else return;
        this.host.onLevel(level);
      });
      // Stopped, or refused, while the microphone was opening.
      if (this.now === "off" || this.now === "asleep") audio.close();
      else this.audio = audio;
    } catch (error) {
      this.api.send({ type: "close" });
      this.end("off");
      this.host.onProblem(message(error));
    }
  }

  private end(state: "off" | "asleep"): void {
    clearInterval(this.watch);
    this.audio?.close();
    this.audio = undefined;
    this.count();
    this.began = undefined;
    this.spent += this.current;
    this.current = 0;
    this.set(state);
  }

  /** The button: starts, mutes, unmutes. */
  toggle(): void {
    if (this.now === "listening") this.mute(true);
    else if (this.now === "muted") this.mute(false);
    else void this.start();
  }

  mute(muted: boolean): void {
    if (!this.on) return;
    if (muted) {
      this.hush();
      this.api.send({ type: "mute" });
    }
    this.host.onLevel(0);
    this.lastWord = performance.now();
    this.set(muted ? "muted" : "listening");
  }

  stop(state: "off" | "asleep" = "off"): void {
    if (this.now === "off" || this.now === "asleep") return;
    this.api.send({ type: "close" });
    this.end(state);
  }

  aloud(text: string): void {
    if (this.now === "listening") this.api.send({ type: "aloud", text });
  }

  hush(): void {
    if (this.answering) this.cut = true;
    this.audio?.hush();
  }

  /** The voice can be heard now. */
  private get speaks(): boolean {
    return (this.audio?.left ?? 0) > 0;
  }

  /** The provider tells what it costs now and then; between, the clock does. */
  private count(told = 0): void {
    const minutes = this.began === undefined ? 0 : (performance.now() - this.began) / 60_000;
    this.current = Math.max(this.current, told, minutes * VOICE_DOLLARS_PER_MINUTE);
    this.host.onCost(this.spent + this.current);
  }

  private event(event: LiveEvent): void {
    switch (event.type) {
      case "started":
        this.lastWord = performance.now();
        this.began = performance.now();
        this.answering = false;
        this.cut = false;
        this.set("listening");
        for (const pcm of this.early) this.api.audio(pcm);
        this.early = [];
        clearInterval(this.watch);
        this.watch = setInterval(() => {
          this.count();
          const quiet = performance.now() - this.lastWord;
          if (quiet > (this.now === "muted" ? SLEEP_MUTED_AFTER : SLEEP_AFTER)) this.stop("asleep");
        }, 1000);
        break;
      case "audio":
        if (this.now !== "muted" && !this.cut) this.audio?.play(event.pcm);
        break;
      case "words":
        this.lastWord = performance.now();
        this.host.onWords(event.speaker, event.text);
        break;
      case "speaking":
        if (event.speaker === "voice") {
          this.answering = event.speaks;
          if (event.speaks) this.cut = false;
        } else if (event.speaks) this.hush();
        this.host.onSpeaking(event.speaker, event.speaks);
        break;
      case "cost":
        this.count(event.dollars);
        break;
      case "closed":
        if (this.now === "off" || this.now === "asleep") return;
        this.end("off");
        if (event.again) void this.start();
        else if (event.reason) this.host.onProblem(event.reason);
    }
  }
}

/** Electron puts "Error invoking remote method 'x': Error: " before what the main process said. */
export function message(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/^Error invoking remote method '[^']*': (\w*Error: )?/, "");
}
