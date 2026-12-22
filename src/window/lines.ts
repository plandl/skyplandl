// The conversation, line by line: what was said, what was answered, what was done. A line that grows is changed where it
// stands, so nothing flickers while the person talks.

export interface Line {
  /** The same for a line as long as it lasts. */
  key: object;
  at: number;
  kind: "person" | "voice" | "deed" | "failed";
  text: string;
}

const SVG = "http://www.w3.org/2000/svg";
const MARKS = { deed: "M3 8.5 6.5 12 13 4.5", failed: "M8 3.5v5.5M8 12.5v.01" };

function mark(kind: "deed" | "failed"): SVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", MARKS[kind]);
  svg.append(path);
  return svg;
}

export class Lines {
  private readonly list: HTMLElement;
  private readonly shown = new Map<object, { item: HTMLLIElement; words: HTMLElement }>();

  constructor(list: HTMLElement) {
    this.list = list;
  }

  show(lines: readonly Line[]): void {
    const { list } = this;
    // Someone reading further up is left there.
    const follows = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
    const kept = new Set(lines.map(({ key }) => key));
    for (const [key, { item }] of this.shown) {
      if (kept.has(key)) continue;
      item.remove();
      this.shown.delete(key);
    }
    let next: Element | null = list.firstElementChild;
    for (const { key, kind, text } of lines) {
      let line = this.shown.get(key);
      if (!line) {
        const item = document.createElement("li");
        item.className = kind;
        const words = document.createElement("span");
        if (kind === "deed" || kind === "failed") item.append(mark(kind));
        item.append(words);
        line = { item, words };
        this.shown.set(key, line);
      }
      if (line.words.textContent !== text) line.words.textContent = text;
      if (line.item === next) next = next.nextElementSibling;
      else list.insertBefore(line.item, next);
    }
    if (follows) list.scrollTop = list.scrollHeight;
  }
}
