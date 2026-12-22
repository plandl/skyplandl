// The provider, the models and their prices, in one place. OpenRouter's docs, December 2026.

export const OPENROUTER = "https://openrouter.ai";
export const REALTIME_PATH = "/api/alpha/realtime";

/** Hears the person and speaks to them. Billed for each minute it is connected. */
export const VOICE_MODEL = "meta/muse-realtime-voice-1.0";
export const VOICE_DOLLARS_PER_MINUTE = 0.02;

/** Changes the plan. */
export const BUILDER_MODEL = "openai/gpt-6.1-terra";
/** "fast" costs twice as much a token and answers sooner. */
export const BUILDER_TIER = "fast";
export const BUILDER_EFFORT = "none";
export const BUILDER_MAX_TOKENS = 6000;

export const SAMPLE_RATE = 24_000;
