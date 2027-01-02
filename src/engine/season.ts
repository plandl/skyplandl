// The day and the hour the house is shown at, from what a person asks: "in autumn", "in December", "at sunset". The model
// only passes on the words. Which day and hour they are depends on the place, so it is worked out here.

import { CITIES, daylight, festiveDay, nightToNight, seasonAt } from "@plandl/3d";
import type { Season as Garden } from "@plandl/3d";
import type { ResolvedPlan } from "@plandl/core";
import type { SunView } from "@plandl/viewer";

export const SEASONS = ["spring", "summer", "autumn", "winter"] as const;
export type Season = (typeof SEASONS)[number];
/** Hours that have no fixed time: they go by the sun. */
export const HOURS = ["sunrise", "morning", "noon", "afternoon", "sunset", "evening", "night"] as const;
export type Hour = (typeof HOURS)[number];

/** As it was asked. */
export interface When {
  season?: string;
  date?: string;
  time?: string;
}

/** What was asked, understood; the place is not needed for it. */
export interface Asked {
  season?: Season;
  /** 1 to 365. */
  day?: number;
  hour?: Hour;
  /** After midnight. */
  minutes?: number;
}

export interface Moment {
  sun: SunView;
  /** The hour, if it goes by the sun: on another day it is at another time. */
  hour?: Hour;
  /** What is shown, in words. */
  said: string;
  /** Why it does not look as one might expect. */
  note?: string;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MONTH = new RegExp(`\\b(${MONTHS.map((name) => `${name.slice(0, 3)}(?:${name.slice(3)})?`).join("|").replace("Sep(?:tember)?", "Sept?(?:ember)?")})\\b`, "i");
const HOUR_WORDS: Record<string, Hour> = { dawn: "sunrise", midday: "noon", dusk: "evening", nighttime: "night" };

/** The day of a year of 365 days; 29 February is the 28th. */
function dayOf(month: number, date: number): number | undefined {
  if (month === 2 && date === 29) return dayOf(2, 28);
  const at = new Date(Date.UTC(2026, month - 1, date));
  if (at.getUTCMonth() !== month - 1 || at.getUTCDate() !== date) return undefined;
  return (at.getTime() - Date.UTC(2026, 0, 1)) / 86_400_000 + 1;
}

function readDate(words: string, today: Date): number | undefined {
  if (/^(today|now)$/i.test(words)) return dayOf(today.getMonth() + 1, today.getDate());
  if (/^christmas( day| eve)?$/i.test(words)) return dayOf(12, /eve/i.test(words) ? 24 : 25);
  const digits = /^(?:\d{4}-)?(\d{1,2})(?:-(\d{1,2}))?$/.exec(words);
  if (digits) return dayOf(Number(digits[1]), Number(digits[2] ?? 15));
  const name = MONTH.exec(words)?.[1]?.slice(0, 3).toLowerCase();
  if (!name) return undefined;
  // A month alone is its middle.
  return dayOf(MONTHS.findIndex((one) => one.toLowerCase().startsWith(name)) + 1, Number(/\b(\d{1,2})(st|nd|rd|th)?\b/.exec(words)?.[1] ?? 15));
}

function readTime(words: string, now: Date): Pick<Asked, "hour" | "minutes"> | undefined {
  const word = words.toLowerCase();
  const hour = HOURS.find((one) => one === word) ?? HOUR_WORDS[word];
  if (hour) return { hour };
  if (word === "now") return { minutes: now.getHours() * 60 + now.getMinutes() };
  if (word === "midnight") return { minutes: 0 };
  const clock = /^(\d{1,2})(?:[:.](\d{2}))?(?::\d{2})?\s*(?:([ap])\.?m\.?)?$/.exec(word);
  if (!clock) return undefined;
  const [hours, minutes] = [Number(clock[1]), Number(clock[2] ?? 0)];
  if (minutes > 59 || hours > (clock[3] ? 12 : 23)) return undefined;
  return { minutes: (clock[3] ? (hours % 12) + (clock[3] === "p" ? 12 : 0) : hours) * 60 + minutes };
}

/** What is asked, or what is wrong with it, for the model to put right. */
export function readWhen({ season, date, time }: When, now = new Date()): Asked | string {
  const asked: Asked = {};
  if (season) {
    const name = season.trim().toLowerCase().replace(/^fall$/, "autumn");
    asked.season = SEASONS.find((one) => one === name);
    if (!asked.season) return `season is one of ${SEASONS.join(", ")}, or normal.`;
  }
  if (date) {
    asked.day = readDate(date.trim(), now);
    if (asked.day === undefined) return "date is MM-DD, or MM for a month, or today.";
  }
  if (time) {
    const read = readTime(time.trim(), now);
    if (!read) return `time is one of ${HOURS.join(", ")}, or HH:MM.`;
    Object.assign(asked, read);
  }
  if (Object.keys(asked).length === 0) return "Give a season, a date or a time.";
  return asked;
}

/** How much a garden is like the season one thinks of: the colours and the fallen leaves, the blossom, the snow. */
const LIKE: Record<Season, (garden: Garden) => number> = {
  spring: ({ blossom, fresh, leaves, flowering }) => blossom + fresh + leaves + flowering,
  summer: ({ leaves, turn, fresh, bloom }) => leaves * (1 - turn) * (1 - fresh) * bloom,
  autumn: ({ leaves, turn, fallen }) => turn * leaves + 0.3 * fallen,
  winter: ({ leaves, snow, cold }) => 1 - leaves + snow + cold
};
/** The middle of each season in the north; in the south it is half a year on. */
const MIDDLE: Record<Season, number> = { spring: 105, summer: 196, autumn: 288, winter: 15 };

/**
 * The day a season is most itself at a latitude, nearest to its middle where many days are. Near the equator, where no
 * season differs, it is the middle. Christmas lights are for whoever asks for that date.
 */
export function dayOfSeason(season: Season, latitude: number): number {
  const middle = ((MIDDLE[season] + (latitude < 0 ? 182 : 0) - 1) % 365) + 1;
  const away = (day: number): number => Math.min(Math.abs(day - middle), 365 - Math.abs(day - middle));
  const days = Array.from({ length: 365 }, (_, index) => index + 1)
    .filter((day) => !festiveDay(day))
    .map((day) => ({ day, like: LIKE[season](seasonAt(day, latitude)) }));
  const most = Math.max(...days.map(({ like }) => like));
  const best = most - Math.min(...days.map(({ like }) => like)) < 0.05 ? days : days.filter(({ like }) => like > most - 0.001);
  return best.reduce((one, other) => (away(other.day) < away(one.day) ? other : one)).day;
}

/** The place's standard time, as the viewer's Sun panel has it: a city's own, or its meridian's. */
function offsetOf({ latitude, longitude }: SunView): number {
  return CITIES.find((city) => Math.abs(city.latitude - latitude) < 1e-6 && Math.abs(city.longitude - longitude) < 1e-6)?.utcOffset ?? Math.round(longitude / 15);
}

/** The panel's last time of day. */
const LAST = 1435;
/** The sun stands a little over the horizon this long, minutes, after it rises and before it sets, and still lights the walls. */
const LOW = 22;
/** The time without a wish for one: the sun is high enough to light the rooms. */
const USUAL = 14 * 60;

interface Time { minutes: number; /** The moment itself, where it has one. */ exact?: number; note?: string }

function sunTime(hour: Hour | undefined, sun: SunView): Time {
  const place = { latitude: sun.latitude, longitude: sun.longitude, utcOffset: offsetOf(sun), dayOfYear: sun.dayOfYear };
  const light = daylight(place);
  const never = light?.sunrise === 0 && light.sunset === 1440;
  const noon = light && !never ? (light.sunrise + light.sunset) / 2 : 720 + 4 * (15 * place.utcOffset - place.longitude);
  if (!light || never) {
    const from: Record<Hour, number> = { sunrise: light ? -690 : 0, morning: -180, noon: 0, afternoon: 180, sunset: light ? 690 : 0, evening: light ? 690 : 360, night: 690 };
    const note = light ? "the sun does not set there at that time of year" : "the sun does not rise there at that time of year";
    const odd = light ? ["sunrise", "sunset", "evening", "night"] : ["sunrise", "morning", "noon", "afternoon", "sunset"];
    return { minutes: noon + (hour ? from[hour] : 0), ...(hour && odd.includes(hour) ? { note } : {}) };
  }
  const { sunrise, sunset } = light;
  const { end } = nightToNight(place);
  switch (hour) {
    case "sunrise": return { minutes: Math.min(noon, sunrise + LOW), exact: sunrise };
    case "morning": return { minutes: noon - Math.min(240, (noon - sunrise) / 2) };
    case "noon": return { minutes: noon };
    case "afternoon": return { minutes: noon + Math.min(240, (sunset - noon) / 2) };
    case "sunset": return { minutes: Math.max(noon, sunset - LOW), exact: sunset };
    // The sky is still blue and the lamps are lit.
    case "evening": return { minutes: sunset + (end - sunset) * 0.4 };
    case "night": return { minutes: end };
    default: return { minutes: Math.min(USUAL, (noon + sunset) / 2) };
  }
}

const twoDigits = (value: number): string => String(value).padStart(2, "0");
const clock = (minutes: number): string => `${Math.floor(minutes / 60) % 24}:${twoDigits(Math.floor(minutes % 60))}`;
function dateWords(day: number): string {
  const at = new Date(Date.UTC(2026, 0, day));
  return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]}`;
}
const HOUR_SAID: Record<Hour, string> = { sunrise: "at sunrise", morning: "in the morning", noon: "at noon", afternoon: "in the afternoon", sunset: "at sunset", evening: "in the evening", night: "at night" };

/** What the Sun panel shows, in words, for the model. */
export const sunWords = ({ dayOfYear, minutes, latitude }: SunView): string => `${dateWords(dayOfYear)}, ${clock(minutes)}, ${seasonAt(dayOfYear, latitude).name.toLowerCase()}`;

/** Trees and bushes that lose their leaves. */
const turns = (plan: ResolvedPlan): boolean =>
  // The city outside an apartment's windows has trees of its own.
  plan.apartment !== undefined || plan.furniture.some(({ type, plantType = "DECIDUOUS" }) => (type === "TREE" || type === "BUSH") && !["CONIFER", "PALM", "EVERGREEN"].includes(plantType));

/**
 * The moment asked for, at the place and with the north that `held` has. What is not asked stays: the day and the hour
 * that are `shown`, or without the sun shown the summer garden there was, by day.
 */
export function momentOf(asked: Asked, held: SunView, shown: boolean, plan: ResolvedPlan, hourShown?: Hour): Moment {
  const { latitude } = held;
  const dayOfYear = asked.day ?? (asked.season ? dayOfSeason(asked.season, latitude) : shown ? held.dayOfYear : dayOfSeason("summer", latitude));
  const day = { ...held, dayOfYear };
  const hour = asked.hour ?? (asked.minutes === undefined ? hourShown : undefined);
  const time: Time = asked.minutes !== undefined ? { minutes: asked.minutes } : hour || !shown ? sunTime(hour, day) : { minutes: held.minutes };
  const sun = { ...day, minutes: Math.max(0, Math.min(LAST, Math.round(time.minutes))) };

  const newDay = asked.day !== undefined || asked.season !== undefined;
  const garden = seasonAt(dayOfYear, latitude);
  const named = asked.day === undefined && asked.season ? `in ${asked.season}, ` : "";
  const said = [
    newDay ? `${named}on ${dateWords(dayOfYear)}` : "",
    asked.hour ? `${HOUR_SAID[asked.hour]}${time.exact === undefined ? "" : `, which is at ${clock(time.exact)}`}` : asked.minutes !== undefined ? `at ${clock(asked.minutes)}` : ""
  ].filter(Boolean).join(" ");
  const note = asked.hour && time.note ? time.note
    : asked.season && asked.day === undefined && /Tropical|Dry|Wet/.test(garden.name) ? "the trees stay green all year at that place"
    : newDay && LIKE.autumn(garden) > 0.3 && !turns(plan) ? "there are no trees yet to turn"
    : undefined;
  return { sun, said: `showing it ${said}`, ...(hour ? { hour } : {}), ...(note ? { note } : {}) };
}
