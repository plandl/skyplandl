// Where requests go: OpenRouter, always, in the app people run. A development build can be pointed at a stand-in on this
// computer (scripts/stand-in.mjs) to try the whole app without a key or a cost; it then uses no real key at all.

import { app } from "electron";
import { BUILDER_EFFORT, OPENROUTER } from "../shared/providers.ts";
import { readKey } from "./keychain.ts";

const asked = process.env.SKYPLANDL_STAND_IN;
const standIn = asked && !app.isPackaged && /^http:\/\/127\.0\.0\.1:\d+$/.test(asked) ? asked : undefined;

/** A development build can try another setting of how long the builder thinks. */
const effort = process.env.SKYPLANDL_EFFORT;
export const EFFORT = !app.isPackaged && effort && /^(none|low|medium)$/.test(effort) ? effort : BUILDER_EFFORT;

export const SERVER = standIn ?? OPENROUTER;

export const currentKey = async (): Promise<string | undefined> => (standIn ? "sk-or-stand-in" : readKey());
