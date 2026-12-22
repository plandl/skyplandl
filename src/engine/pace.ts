// When to act on words still being spoken. Too early and "a kitchen" is built before "three by four"; too late and the
// plan does not grow while the person talks.

export interface Pending {
  text: string;
  words: number;
  /** When the first and the last of the words came, ms. */
  since: number;
  at: number;
  typed: boolean;
}

/** The words end where a clause does. */
const CLAUSE_END = /[,.;:!?…。，、]["')\]]?$/;
/** They end on a word that wants another after it: "and", "with a", "next to the". */
const UNFINISHED = /\b(a|an|the|and|or|with|to|of|in|on|at|by|for|from|next|into|about|is|its|it's|then|so|um|uh|like|maybe|let's|i|i'd|we|that|which|where|make|put|add|move|other|another|more|some|my|need|want|have)$/i;

export const PACE = {
  /** Quiet after a clause that ended, ms. */
  afterClause: 180,
  /** Quiet after words that may go on. */
  afterWords: 450,
  /** Quiet after words that certainly go on ("and a"). */
  afterUnfinished: 1300,
  /** Words that have waited this long are acted on even while more come, if there are enough of them. */
  longest: 1600,
  enoughWords: 6
};

/** How long to wait from `now` before acting on the words, ms: 0 is now, undefined when there are none. */
export function waitFor(pending: Pending, now: number, asked = false): number | undefined {
  if (pending.words === 0) return undefined;
  // Typed, or the voice asked for it: the words are complete.
  if (pending.typed || asked) return 0;
  const unfinished = UNFINISHED.test(pending.text);
  const clause = CLAUSE_END.test(pending.text);
  const quiet = unfinished ? PACE.afterUnfinished : clause && pending.words >= 3 ? PACE.afterClause : PACE.afterWords;
  const byQuiet = pending.at + quiet - now;
  const byAge = pending.words >= PACE.enoughWords && !unfinished ? pending.since + PACE.longest - now : Infinity;
  return Math.max(0, Math.min(byQuiet, byAge));
}
