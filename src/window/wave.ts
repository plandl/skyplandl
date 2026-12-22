// How loud the person is, as a row of bars that runs while the app listens.

const BARS = 13;
const EVERY = 55;

export class Wave {
  private readonly canvas: HTMLCanvasElement;
  private readonly bars = new Array<number>(BARS).fill(0);
  private loudest = 0;
  private last = 0;
  private runs = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
  }

  /** The microphone's level, 0 to 1. */
  level(level: number): void {
    this.loudest = Math.max(this.loudest, Math.min(1, Math.sqrt(level) * 2.1));
  }

  run(runs: boolean): void {
    if (runs === this.runs) return;
    this.runs = runs;
    if (runs) requestAnimationFrame(this.draw);
    else this.bars.fill(0);
  }

  private readonly draw = (now: number): void => {
    if (!this.runs) return;
    requestAnimationFrame(this.draw);
    if (now - this.last < EVERY) return;
    this.last = now;
    this.bars.push(this.loudest);
    this.bars.shift();
    this.loudest *= 0.4;
    const { canvas } = this;
    const { clientWidth: width, clientHeight: height } = canvas;
    const scale = devicePixelRatio;
    canvas.width = width * scale;
    canvas.height = height * scale;
    const context = canvas.getContext("2d")!;
    context.scale(scale, scale);
    context.fillStyle = getComputedStyle(canvas).color;
    const step = width / BARS;
    for (const [index, bar] of this.bars.entries()) {
      const tall = 3 + bar * (height - 3);
      context.globalAlpha = 0.4 + 0.6 * ((index + 1) / BARS);
      context.beginPath();
      context.roundRect(index * step, (height - tall) / 2, 2.5, tall, 1.25);
      context.fill();
    }
  };
}
