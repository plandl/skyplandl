// The voice session as the window sees it: on, muted, asleep, off; what it costs; and when it goes to sleep by itself.

import type { HistoryLine, LiveEvent, SkyApi } from "../shared/api.ts";
import { VOICE_DOLLARS_PER_MINUTE } from "../shared/providers.ts";
import { Audio } from "./audio.ts";

export type VoiceState = "off" | "connecting" | "listening" | "muted" | "asleep";

export interface VoiceHost {
  onState(state: VoiceState): void;
  onLevel(level: number): void;
  /** `spokenAt` is when the words ended, on the window's clock, when the voice tells. */
  onWords(speaker: "person" | "voice", text: string, spokenAt?: number): void;
  onDelegated(id: string): void;
  onCost(dollars: number): void;
  onProblem(message: string): void;
  history(): HistoryLine[];
}

/** Connected but silent costs as much as talking: after this long without a word it goes to sleep, ms. */
export const SLEEP_AFTER = 150_000;
export const SLEEP_MUTED_AFTER = 45_000;
/** The person says this many words over the voice before it is cut off: "mm-hmm" does not stop it. */
const CUTS_OFF = 2;

export class VoiceSession {
  private readonly api: SkyApi["live"];
  private readonly host: VoiceHost;
  private audio: Audio | undefined;
  private now: VoiceState = "off";
  private lastWord = 0;
  private overVoice = 0;
  private spent = 0;
  private current = 0;
  /** When the first sound of this session was sent: the start of the session's timeline. */
  private began: number | undefined;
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
    this.set("connecting");
    try {
      await this.api.start(this.host.history());
      const audio = await Audio.open((pcm, level) => {
        if (this.now !== "listening") return;
        this.began ??= performance.now();
        this.api.audio(pcm);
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
    this.api.send({ type: "mute", muted });
    if (muted) this.audio?.hush();
    this.host.onLevel(0);
    this.lastWord = performance.now();
    this.set(muted ? "muted" : "listening");
  }

  stop(state: "off" | "asleep" = "off"): void {
    if (this.now === "off" || this.now === "asleep") return;
    this.api.send({ type: "close" });
    this.end(state);
  }

  aloud(text: string, delegation: string | null): void {
    if (this.on) this.api.send({ type: "aloud", text, delegation });
  }

  silent(text: string, delegation: string | null): void {
    if (this.on) this.api.send({ type: "silent", text, delegation });
  }

  hush(): void {
    this.audio?.hush();
  }

  private event(event: LiveEvent): void {
    switch (event.type) {
      case "started":
        this.lastWord = performance.now();
        this.began = undefined;
        this.set("listening");
        clearInterval(this.watch);
        this.watch = setInterval(() => {
          const quiet = performance.now() - this.lastWord;
          if (quiet > (this.now === "muted" ? SLEEP_MUTED_AFTER : SLEEP_AFTER)) this.stop("asleep");
        }, 1000);
        break;
      case "audio":
        if (this.now !== "muted") this.audio?.play(event.pcm);
        break;
      case "words":
        this.lastWord = performance.now();
        if (event.speaker === "person") {
          if ((this.audio?.left ?? 0) > 0.1) {
            this.overVoice += event.text.trim().split(/\s+/).filter(Boolean).length;
            if (this.overVoice >= CUTS_OFF) this.audio?.hush();
          } else this.overVoice = 0;
        } else this.overVoice = 0;
        this.host.onWords(event.speaker, event.text, event.endMs !== undefined && this.began !== undefined ? this.began + event.endMs : undefined);
        break;
      case "delegated":
        this.host.onDelegated(event.id);
        break;
      case "seconds":
        this.current = (event.seconds / 60) * VOICE_DOLLARS_PER_MINUTE;
        this.host.onCost(this.spent + this.current);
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
