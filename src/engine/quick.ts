// A few short orders are carried out at once, without asking the model: they are always meant the same way.

import type { ViewCommand } from "./director.ts";
import { readWhen } from "./season.ts";
import type { Asked } from "./season.ts";

export type Quick = { do: "undo" } | { do: "redo" } | { do: "stop" } | { do: "show"; command: ViewCommand } | { do: "light"; asked: Asked } | { do: "unlight" };

const POLITE = /^(ok(ay)?|now|please|and|so|then|alright|great|can you|could you|let's|let us)\b[\s,]*|[\s,]*\b(please|now|again|thanks|thank you)$/gi;

const SHOWS: [RegExp, ViewCommand][] = [
  [/^((show|see|view|look at) (me )?)?(it |this |the plan |the house |that )?(in )?(3d|three d)( view| model)?$/, { view: "3d" }],
  [/^(go |take me )?(back )?to the (2d |floor ?)?plan( view)?$|^(show|see) (me )?the (2d |floor ?)?plan$|^2d$/, { view: "plan" }],
  [/^(show|see) (me )?(it|the house) from (the )?outside$|^from outside$/, { view: "outside" }],
  [/^(((can|could) you )?(walk|take|fly|show|guide|lead) me (through|around|round)( (it|the (whole )?(house|home|flat|apartment|place|plan)))?|(((give|show) me )?a|start (a|the)) tour( of (it|the (whole )?(house|home|flat|apartment|place)))?)$/, { view: "tour" }]
];
const GO_TO = /^(?:go|walk|take me|walk me|bring me) (?:in)?to (?:the |my )?([\p{L}\p{N} ]{3,30})$/u;

const DAY = "spring|summer|autumn|fall|winter|january|february|march|april|may|june|july|august|september|october|november|december|christmas";
const HOUR = "sunrise|dawn|morning|noon|midday|afternoon|sunset|dusk|evening|night|midnight";
const LOOK = "(?:(?:show (?:me )?|(?:let me )?see )(?:how )?|how (?:does|would|will) |what (?:does|would|will) )";
const HOUSE = "(?:(?:it|this|that|the (?:house|home|garden))(?: (?:all |would |will )?(?:look|looks|be|is)(?: like)?)? ?)?";
/** "Show me how it looks in autumn", "what does the house look like at night": with nothing more said. */
const WHEN = `(?:(?:in|at) (?:the )?(${DAY}))?(?: ?(?:in|at) (?:the )?(${HOUR}))?$`;
const LIGHT = new RegExp(`^${LOOK}${HOUSE}${WHEN}`);
/** "And at sunset?", once another day or hour is shown. */
const LIGHT_NEXT = new RegExp(`^(?:(?:what|how) about )?(?:it )?${WHEN}`);

function lightOrder(words: string, lit: boolean): Asked | undefined {
  const [found, day, time] = LIGHT.exec(words) ?? (lit ? LIGHT_NEXT.exec(words) : undefined) ?? [];
  if (!found || (!day && !time)) return undefined;
  const asked = readWhen({ ...(/^(spring|summer|autumn|fall|winter)$/.test(day ?? "") ? { season: day } : { date: day }), time });
  return typeof asked === "string" ? undefined : asked;
}

/**
 * The order, if the words are one and nothing else. `lit`: another day or hour is shown, which "back to normal" ends.
 * `tours`: there is a tour to go on with; without one "go on" is said to the model.
 */
export function quickOrder(said: string, isRoom: (words: string) => boolean, lit = false, tours = false): Quick | undefined {
  let words = said.toLowerCase().replace(/\s+/g, " ").replace(/[.!?,…]+$/g, "").replace(/three[- ]dimension(s|al)/, "3d").replace(/\b(3|three)[- ]d\b/, "3d").trim();
  for (let round = 0; round < 3; round += 1) words = words.replace(POLITE, "").trim();
  if (/^(undo( that| it| this)?|take (that|it) back)$/.test(words)) return { do: "undo" };
  if (/^redo( that| it| this)?$/.test(words)) return { do: "redo" };
  if (/^(stop|wait|hold on|stop (here|there|the tour|walking)|cancel( that)?|never ?mind)$/.test(words)) return { do: "stop" };
  for (const [pattern, command] of SHOWS) if (pattern.test(words)) return { do: "show", command };
  if (lit && /^((go|put it|show it) )?back to normal( (light|daylight))?$/.test(words)) return { do: "unlight" };
  if (tours && /^(go on|carry on|continue|keep going|move on|let's (go|move) on|next( room)?|(go |on )?to the next (room|one)|(go on|carry on|continue) with the tour|continue the tour|resume( the tour)?|skip (this|it|this room))$/.test(words)) return { do: "show", command: { view: "go_on" } };
  const asked = lightOrder(words, lit);
  if (asked) return { do: "light", asked };
  const room = GO_TO.exec(words)?.[1];
  return room && isRoom(room) ? { do: "show", command: { view: "walk", room } } : undefined;
}

/** Whether the person is stopping what is being done, whatever else they say with it. */
export function interrupts(said: string): boolean {
  return /^\W*((no|oh|ok(ay)?)\W+)*(stop|wait|hold on|cancel|never ?mind)\b/i.test(said);
}
