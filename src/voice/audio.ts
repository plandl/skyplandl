// The microphone in and the voice out, both 24 kHz mono, in one audio context, so that the window's echo canceller takes
// the voice out of what the microphone hears.

import { SAMPLE_RATE } from "../shared/providers.ts";

/** The voice starts this long after its first sound comes, so that a late piece leaves no gap, seconds. */
const LEAD = 0.06;

export class Audio {
  private readonly context: AudioContext;
  private readonly stream: MediaStream;
  private next = 0;
  private readonly playing = new Set<AudioBufferSourceNode>();

  private constructor(context: AudioContext, stream: MediaStream) {
    this.context = context;
    this.stream = stream;
  }

  static async open(onFrame: (pcm: ArrayBuffer, level: number) => void): Promise<Audio> {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (error) {
      const name = error instanceof DOMException ? error.name : "";
      throw new Error(name === "NotFoundError" ? "No microphone was found." : "The microphone cannot be used. Allow SkyPlanDL in System Settings, Privacy & Security, Microphone.");
    }
    const context = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: "interactive" });
    await context.audioWorklet.addModule("microphone.js");
    const node = new AudioWorkletNode(context, "microphone", { numberOfOutputs: 0 });
    node.port.onmessage = ({ data }: MessageEvent<{ pcm: ArrayBuffer; level: number }>) => onFrame(data.pcm, data.level);
    context.createMediaStreamSource(stream).connect(node);
    await context.resume();
    return new Audio(context, stream);
  }

  /** Plays the next piece of the voice after those before it. */
  play(pcm: ArrayBuffer): void {
    const samples = new Int16Array(pcm);
    if (samples.length === 0) return;
    const buffer = this.context.createBuffer(1, samples.length, SAMPLE_RATE);
    const channel = buffer.getChannelData(0);
    for (let index = 0; index < samples.length; index += 1) channel[index] = samples[index]! / 32768;
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.context.destination);
    this.next = Math.max(this.next, this.context.currentTime + LEAD);
    source.start(this.next);
    this.next += buffer.duration;
    this.playing.add(source);
    source.onended = () => this.playing.delete(source);
  }

  /** Seconds of the voice still to be heard. */
  get left(): number {
    return Math.max(0, this.next - this.context.currentTime);
  }

  /** Stops the voice: the person speaks. */
  hush(): void {
    for (const source of this.playing) source.stop();
    this.playing.clear();
    this.next = 0;
  }

  close(): void {
    this.hush();
    for (const track of this.stream.getTracks()) track.stop();
    void this.context.close();
  }
}
