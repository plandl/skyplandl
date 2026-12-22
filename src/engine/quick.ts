// A few short orders are carried out at once, without asking the model: they are always meant the same way.

import type { ViewCommand } from "./director.ts";

export type Quick = { do: "undo" } | { do: "redo" } | { do: "stop" } | { do: "show"; command: ViewCommand };

const POLITE = /^(ok(ay)?|now|please|and|so|then|alright|great|can you|could you|let's|let us)\b[\s,]*|[\s,]*\b(please|now|again|thanks|thank you)$/gi;

const SHOWS: [RegExp, ViewCommand][] = [
  [/^((show|see|view|look at) (me )?)?(it |this |the plan |the house |that )?(in )?(3d|three d)( view| model)?$/, { view: "3d" }],
  [/^(go |take me )?(back )?to the (2d |floor ?)?plan( view)?$|^(show|see) (me )?the (2d |floor ?)?plan$|^2d$/, { view: "plan" }],
  [/^(show|see) (me )?(it|the house) from (the )?outside$|^from outside$/, { view: "outside" }],
  [/^(walk|take) me (through|around|round)( (it|the (house|home|flat|apartment|plan)))?$|^(give me )?a tour$/, { view: "tour" }]
];
const GO_TO = /^(?:go|walk|take me|walk me|bring me) (?:in)?to (?:the |my )?([\p{L}\p{N} ]{3,30})$/u;

/** The order, if the words are one and nothing else. */
export function quickOrder(said: string, isRoom: (words: string) => boolean): Quick | undefined {
  let words = said.toLowerCase().replace(/[.!?,…]+$/g, "").replace(/three[- ]dimension(s|al)/, "3d").replace(/\b(3|three)[- ]d\b/, "3d").trim();
  for (let round = 0; round < 3; round += 1) words = words.replace(POLITE, "").trim();
  if (/^(undo( that| it| this)?|take (that|it) back)$/.test(words)) return { do: "undo" };
  if (/^redo( that| it| this)?$/.test(words)) return { do: "redo" };
  if (/^(stop|wait|hold on|stop (here|there|the tour|walking)|cancel( that)?|never ?mind)$/.test(words)) return { do: "stop" };
  for (const [pattern, command] of SHOWS) if (pattern.test(words)) return { do: "show", command };
  const room = GO_TO.exec(words)?.[1];
  return room && isRoom(room) ? { do: "show", command: { view: "walk", room } } : undefined;
}

/** Whether the person is stopping what is being done, whatever else they say with it. */
export function interrupts(said: string): boolean {
  return /^\W*((no|oh|ok(ay)?)\W+)*(stop|wait|hold on|cancel|never ?mind)\b/i.test(said);
}
