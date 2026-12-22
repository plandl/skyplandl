// Runs in the audio thread: the microphone's samples as 16-bit PCM, 40 ms at a time, with how loud they were.

declare const registerProcessor: (name: string, processor: unknown) => void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

const FRAME = 960;

class Microphone extends AudioWorkletProcessor {
  private frame = new Int16Array(FRAME);
  private filled = 0;
  private sum = 0;

  process(inputs: Float32Array[][]): boolean {
    const samples = inputs[0]?.[0];
    if (!samples) return true;
    for (const sample of samples) {
      const held = Math.max(-1, Math.min(1, sample));
      this.frame[this.filled] = held * 32767;
      this.filled += 1;
      this.sum += held * held;
      if (this.filled < FRAME) continue;
      const { buffer } = this.frame;
      this.port.postMessage({ pcm: buffer, level: Math.sqrt(this.sum / FRAME) }, [buffer]);
      this.frame = new Int16Array(FRAME);
      this.filled = 0;
      this.sum = 0;
    }
    return true;
  }
}

registerProcessor("microphone", Microphone);
