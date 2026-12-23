//! The models that may change the plan, and which of them the person has chosen. This table is the only place they are
//! named: the window shows it, and can only choose from it by key. To offer another, add it here; the first is the default.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, State};

use crate::files::{own_file, write_whole};

#[derive(Debug, PartialEq, Serialize)]
pub struct Model {
    /// What the choice is saved as, so it never changes. One model may be offered in two ways.
    key: &'static str,
    /// OpenRouter's name for the model.
    #[serde(skip)]
    id: &'static str,
    /// What the person reads: its name, who makes it, and a few plain words.
    name: &'static str,
    maker: &'static str,
    words: &'static str,
    /// About what an hour of steady talking costs, the voice included, in dollars. The first was measured, and the others
    /// are scaled from it by what the same ten sentences cost.
    hour: f64,
    /// "fast" costs twice as much a token and answers sooner; only OpenAI has it.
    #[serde(skip)]
    tier: &'static str,
    /// The least the model allows: a pause to think is a pause before the first wall.
    #[serde(skip)]
    effort: &'static str,
    /// The instructions have to be marked for the provider's cache, or they are paid for in full each time.
    #[serde(skip)]
    mark_cache: bool,
}

pub const MODELS: &[Model] = &[
    Model {
        key: "terra-fast",
        id: "openai/gpt-6.1-terra",
        name: "GPT-6.1 Terra, fast",
        maker: "OpenAI",
        words: "Recommended",
        hour: 5.0,
        tier: "fast",
        effort: "none",
        mark_cache: false,
    },
    Model {
        key: "terra",
        id: "openai/gpt-6.1-terra",
        name: "GPT-6.1 Terra",
        maker: "OpenAI",
        words: "Half the price, a little slower",
        hour: 2.7,
        tier: "default",
        effort: "none",
        mark_cache: false,
    },
    Model {
        key: "sol",
        id: "openai/gpt-6.2-sol",
        name: "GPT-6.2 Sol",
        maker: "OpenAI",
        words: "Careful",
        hour: 4.5,
        tier: "default",
        effort: "low",
        mark_cache: false,
    },
    Model {
        key: "astra",
        id: "openai/gpt-6.3-astra",
        name: "GPT-6.3 Astra",
        maker: "OpenAI",
        words: "Largest, slow and expensive",
        hour: 12.5,
        tier: "default",
        effort: "low",
        mark_cache: false,
    },
    Model {
        key: "luna-fast",
        id: "openai/gpt-6-luna",
        name: "GPT-6 Luna",
        maker: "OpenAI",
        words: "Cheap, makes mistakes",
        hour: 1.7,
        tier: "fast",
        effort: "none",
        mark_cache: false,
    },
    Model {
        key: "haiku",
        id: "anthropic/claude-haiku-5.5",
        name: "Claude Haiku 5.5",
        maker: "Anthropic",
        words: "Cheapest, makes mistakes",
        hour: 1.6,
        tier: "default",
        effort: "none",
        mark_cache: true,
    },
];

const MOST_TOKENS: u32 = 6000;
const FILE: &str = "settings.json";

fn find(key: &str) -> Option<&'static Model> {
    MODELS.iter().find(|model| model.key == key)
}

impl Model {
    pub fn body(&self, mut messages: Vec<Value>, tools: &[Value], session: &str) -> Value {
        if self.mark_cache {
            for message in messages.iter_mut().filter(|message| message["role"] == "system") {
                if let Some(text) = message["content"].as_str() {
                    message["content"] = json!([{ "type": "text", "text": text, "cache_control": { "type": "ephemeral" } }]);
                }
            }
        }
        json!({
            "model": self.id,
            "messages": messages,
            "tools": tools,
            "tool_choice": "auto",
            "parallel_tool_calls": true,
            "stream": true,
            "max_tokens": MOST_TOKENS,
            "service_tier": self.tier,
            "reasoning": { "effort": self.effort },
            "session_id": session
        })
    }
}

#[derive(Default, Deserialize, Serialize)]
struct Settings {
    /// Left out while the person has chosen none: then a new default is theirs too.
    #[serde(skip_serializing_if = "Option::is_none")]
    builder: Option<String>,
}

pub struct Chosen {
    file: Option<PathBuf>,
    now: Mutex<&'static Model>,
    /// The one the step under way began with.
    asked: Mutex<Option<&'static Model>>,
}

impl Chosen {
    pub fn load(app: &AppHandle) -> Self {
        Self::from(own_file(app, FILE))
    }

    fn from(file: Option<PathBuf>) -> Self {
        let settings: Settings = file.as_deref().and_then(|file| fs::read(file).ok()).and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
        // One that is no longer offered gives way to the default.
        let model = settings.builder.as_deref().and_then(find).unwrap_or(&MODELS[0]);
        Self { file, now: Mutex::new(model), asked: Mutex::new(None) }
    }

    /// The model for a request. A step goes on with the one it began with: another could not read what that one thought.
    pub fn answering(&self, messages: &[Value]) -> &'static Model {
        let mut asked = self.asked.lock().unwrap();
        match *asked {
            Some(model) if messages.iter().any(|message| message["role"] == "assistant") => model,
            _ => asked.insert(*self.now.lock().unwrap()),
        }
    }

    fn choose(&self, key: &str) -> Result<Option<&'static str>, String> {
        let model = find(key).ok_or("That model is not one of the choices.")?;
        *self.now.lock().unwrap() = model;
        let settings = serde_json::to_string(&Settings { builder: Some(key.into()) }).unwrap_or_default();
        let kept = self.file.as_deref().is_none_or(|file| keep(file, &settings).is_ok());
        Ok((!kept).then_some("It is used now, but could not be remembered for the next start."))
    }

    fn told(&self, problem: Option<&'static str>) -> Choices {
        Choices { chosen: self.now.lock().unwrap().key, models: MODELS, problem }
    }
}

fn keep(file: &Path, settings: &str) -> std::io::Result<()> {
    if let Some(folder) = file.parent() {
        fs::create_dir_all(folder)?;
    }
    write_whole(file, settings)
}

#[derive(Serialize)]
pub struct Choices {
    chosen: &'static str,
    models: &'static [Model],
    #[serde(skip_serializing_if = "Option::is_none")]
    problem: Option<&'static str>,
}

#[tauri::command]
pub fn models_state(chosen: State<'_, Chosen>) -> Choices {
    chosen.told(None)
}

#[tauri::command]
pub async fn models_choose(key: String, chosen: State<'_, Chosen>) -> Result<Choices, String> {
    let problem = chosen.choose(&key)?;
    Ok(chosen.told(problem))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder() -> PathBuf {
        std::env::temp_dir().join(format!("skyplandl-{}", uuid::Uuid::new_v4()))
    }

    #[test]
    fn every_model_is_named_once_and_asked_in_its_own_way() {
        for (index, model) in MODELS.iter().enumerate() {
            assert!(MODELS[..index].iter().all(|other| other.key != model.key && other.name != model.name), "{} twice", model.key);
            assert!(!model.name.is_empty() && !model.maker.is_empty() && !model.words.is_empty());
            let messages = vec![json!({ "role": "system", "content": "Rules" }), json!({ "role": "user", "content": "A hall" })];
            let body = model.body(messages, &[], "s");
            assert_eq!((&body["model"], &body["service_tier"], &body["reasoning"]["effort"]), (&json!(model.id), &json!(model.tier), &json!(model.effort)));
            assert_eq!(body["max_tokens"], MOST_TOKENS);
            let marked = json!([{ "type": "text", "text": "Rules", "cache_control": { "type": "ephemeral" } }]);
            assert_eq!(body["messages"][0]["content"], if model.mark_cache { marked } else { json!("Rules") });
            assert_eq!(body["messages"][1]["content"], "A hall");
        }
    }

    #[test]
    fn a_choice_is_remembered_and_only_those_offered_are_taken() {
        let folder = folder();
        let file = folder.join(FILE);
        let chosen = Chosen::from(Some(file.clone()));
        assert_eq!(chosen.told(None).chosen, MODELS[0].key);
        assert!(!file.exists(), "nothing is written until something is chosen");
        assert_eq!(chosen.choose(MODELS[1].key), Ok(None));
        assert_eq!(Chosen::from(Some(file.clone())).told(None).chosen, MODELS[1].key);
        assert!(chosen.choose("dearer/one").is_err());
        assert_eq!(chosen.told(None).chosen, MODELS[1].key);
        for gone in ["{\"builder\":\"gone\"}", "{\"builder\":\"openai/gpt-6-luna\"}", "{", "[]"] {
            fs::write(&file, gone).unwrap();
            assert_eq!(Chosen::from(Some(file.clone())).told(None).chosen, MODELS[0].key, "{gone}");
        }
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_step_ends_with_the_model_it_began_with() {
        let chosen = Chosen::from(None);
        let begins = [json!({ "role": "system" }), json!({ "role": "user" })];
        let goes_on = [json!({ "role": "system" }), json!({ "role": "user" }), json!({ "role": "assistant" }), json!({ "role": "tool" })];
        assert_eq!(chosen.answering(&begins), &MODELS[0]);
        chosen.choose(MODELS[1].key).unwrap();
        assert_eq!(chosen.answering(&goes_on), &MODELS[0]);
        assert_eq!(chosen.answering(&begins), &MODELS[1]);
        assert_eq!(chosen.answering(&goes_on), &MODELS[1]);
    }
}
