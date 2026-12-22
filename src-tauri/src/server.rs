//! Where requests go, with which models. OpenRouter, always, in the app people run. A build for development can be
//! pointed at a stand-in on this computer (scripts/stand-in.mjs), and then uses no real key at all.

pub const REALTIME_PATH: &str = "/api/alpha/realtime";
/// Hears the person and speaks to them.
pub const VOICE_MODEL: &str = "meta/muse-realtime-voice-1.0";
/// Changes the plan.
pub const BUILDER_MODEL: &str = "openai/gpt-6.1-terra";
/// Costs twice as much a token and answers sooner.
pub const BUILDER_TIER: &str = "fast";
pub const BUILDER_EFFORT: &str = "none";
pub const BUILDER_MAX_TOKENS: u32 = 6000;
pub const SAMPLE_RATE: usize = 24_000;

pub const STAND_IN_KEY: &str = "sk-or-stand-in";

pub fn stand_in() -> Option<String> {
    if !cfg!(debug_assertions) && !cfg!(feature = "drive") {
        return None;
    }
    std::env::var("SKYPLANDL_STAND_IN").ok().filter(|url| {
        url.strip_prefix("http://127.0.0.1:")
            .is_some_and(|port| port.parse::<u16>().is_ok())
    })
}

pub fn server() -> String {
    stand_in().unwrap_or_else(|| "https://openrouter.ai".into())
}
