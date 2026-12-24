//! The voice: one session of Muse over OpenRouter's realtime WebSocket. It writes down the person's words as they are
//! said, and speaks the lines the app gives it. It is not left to answer by itself: it would tell of changes not made.

use std::sync::Mutex;
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::State;
use tauri::ipc::{Channel, InvokeBody, InvokeResponseBody, Request};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::{Error, Message};

use crate::problems::{NO_KEY, OFFLINE, message_in, request_problem};
use crate::server::{REALTIME_PATH, SAMPLE_RATE, VOICE_MODEL, server};

const INSTRUCTIONS: &str = r#"You are the voice of SkyPlanDL (say "Sky Plandel"), an app that draws a floor plan while a person describes it.
The app sends you messages that begin with SAY or TELL. Speak only what the latest one gives you, and nothing of your own:
- SAY: speak the sentence as it is, in the same words.
- TELL: say in at most eight plain words what was done, naming only the rooms and things in the message ("The kitchen is
  in"). Leave out sizes and small moves. If something could not be done, say that and why, in one short sentence.
Speak warmly and calmly, in the language the person speaks. Never add a question, an offer or a fact. "PlanDL" is said
"Plandel"."#;

/// Quiet that ends a stretch of the person's speech, ms.
const SILENCE: u32 = 800;
const LONGEST_LINE: usize = 1600;

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Speaker {
    Person,
    Voice,
}

/// What the voice tells the window. Its sound goes as bytes, apart from these.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum LiveEvent {
    Started,
    Words { speaker: Speaker, text: String },
    Speaking { speaker: Speaker, speaks: bool },
    Cost { dollars: f64 },
    Closed { reason: String, again: bool },
    #[serde(skip)]
    Audio(Vec<u8>),
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum LiveCommand {
    /// A line for the voice: "SAY: ..." or "TELL: ...".
    Aloud { text: String },
    Mute,
    Close,
    #[serde(skip)]
    Audio(Vec<u8>),
}

fn setup() -> Value {
    json!({
        "type": "session.update",
        "session": {
            "type": "realtime",
            "instructions": INSTRUCTIONS,
            "audio": { "input": {
                "transcription": {},
                // It never answers by itself: the app says when, and what.
                "turn_detection": { "type": "server_vad", "silence_duration_ms": SILENCE, "create_response": false }
            } }
        }
    })
}

fn sound(pcm: &[u8]) -> Value {
    json!({ "type": "input_audio_buffer.append", "audio": BASE64.encode(pcm) })
}

/// What is written to the provider for a command, once the session has started.
fn written(command: LiveCommand) -> Vec<Value> {
    match command {
        LiveCommand::Audio(pcm) => vec![sound(&pcm)],
        // Muted in the middle of a word, the voice would wait for its end for ever: a second of silence ends it.
        LiveCommand::Mute => vec![sound(&vec![0; SAMPLE_RATE * 2])],
        LiveCommand::Aloud { text } => {
            let text: String = text.chars().take(LONGEST_LINE).collect();
            vec![
                json!({ "type": "conversation.item.create", "item": { "type": "message", "role": "system", "content": [{ "type": "input_text", "text": text }] } }),
                json!({ "type": "response.create" }),
            ]
        }
        LiveCommand::Close => vec![],
    }
}

/// What one of the provider's messages means for the window.
fn read(text: &str, started: &mut bool) -> Option<LiveEvent> {
    let event: Value = serde_json::from_str(text).ok()?;
    let delta = || event["delta"].as_str().unwrap_or("").to_owned();
    let speaking = |speaker, speaks| Some(LiveEvent::Speaking { speaker, speaks });
    match event["type"].as_str()? {
        "session.updated" if !*started => {
            *started = true;
            Some(LiveEvent::Started)
        }
        "response.output_audio.delta" => BASE64.decode(delta()).ok().map(LiveEvent::Audio),
        "conversation.item.input_audio_transcription.delta" => Some(LiveEvent::Words { speaker: Speaker::Person, text: delta() }),
        "response.output_audio_transcript.delta" => Some(LiveEvent::Words { speaker: Speaker::Voice, text: delta() }),
        "input_audio_buffer.speech_started" => speaking(Speaker::Person, true),
        "input_audio_buffer.speech_stopped" => speaking(Speaker::Person, false),
        "response.created" => speaking(Speaker::Voice, true),
        "response.done" => speaking(Speaker::Voice, false),
        "openrouter.session.cost" => event["cost_dollars"].as_f64().map(|dollars| LiveEvent::Cost { dollars }),
        "error" => {
            let message: String = event["error"]["message"].as_str().unwrap_or("unknown problem").chars().take(200).collect();
            // Before the session starts an error ends it; later ones are about one event, and the session goes on.
            if !*started && event["error"]["code"] != "session_option_ignored" {
                return Some(LiveEvent::Closed { reason: format!("The voice could not start: {message}"), again: false });
            }
            eprintln!("voice: {message}");
            None
        }
        _ => None,
    }
}

/// Why the provider closed the session, and whether the app may connect again by itself.
fn closing(code: Option<u16>, why: &str, started: bool) -> LiveEvent {
    let why = if why.is_empty() && code == Some(1012) { "server_restart" } else { why };
    let again = started && ["max_session_duration", "server_restart", "reservation_expired"].iter().any(|one| why.contains(one));
    let reason = match why {
        "idle_timeout" => "The voice was quiet for a while and was disconnected.",
        "max_session_duration" => "The voice session reached its time limit.",
        "budget_exhausted" => "The OpenRouter account ran out of credit.",
        "access_revoked" => "The OpenRouter key may no longer use the voice model.",
        "rate_limited" => "OpenRouter is limiting voice sessions. Wait a minute.",
        _ if !started => "The voice was disconnected before it began.",
        _ if code.is_some_and(|code| code >= 1008) => "The voice was disconnected.",
        // The connection was lost: there was no goodbye.
        _ if code.is_none() => OFFLINE,
        _ => "",
    };
    LiveEvent::Closed { reason: reason.into(), again }
}

async fn session(key: String, mut commands: UnboundedReceiver<LiveCommand>, tell: impl Fn(LiveEvent)) {
    let refused = |reason: String| tell(LiveEvent::Closed { reason, again: false });
    let address = format!("{}{REALTIME_PATH}?model={VOICE_MODEL}", server().replacen("http", "ws", 1));
    let mut request = address.into_client_request().expect("the address is fixed");
    let Ok(bearer) = format!("Bearer {key}").parse() else { return refused(request_problem(401, "")) };
    request.headers_mut().insert("Authorization", bearer);

    let connecting = tokio::time::timeout(Duration::from_secs(15), connect_async(request));
    tokio::pin!(connecting);
    let connected = loop {
        tokio::select! {
            connected = &mut connecting => break connected,
            // Nothing else can be done yet; the window keeps the first words until the session starts.
            command = commands.recv() => if matches!(command, None | Some(LiveCommand::Close)) { return },
        }
    };
    let mut socket = match connected {
        Ok(Ok((socket, _))) => socket,
        // The answer to a connection that is not let in says why.
        Ok(Err(Error::Http(answer))) => {
            return refused(request_problem(answer.status().as_u16(), &message_in(answer.body().as_deref().unwrap_or_default())));
        }
        _ => return refused(OFFLINE.into()),
    };
    let mut started = false;
    if socket.send(Message::text(setup().to_string())).await.is_err() {
        return refused(OFFLINE.into());
    }
    loop {
        tokio::select! {
            command = commands.recv() => match command {
                None | Some(LiveCommand::Close) => break,
                Some(_) if !started => {}
                Some(command) => for event in written(command) {
                    // A failure to write is told by the reading side.
                    drop(socket.send(Message::text(event.to_string())).await);
                },
            },
            message = socket.next() => match message {
                Some(Ok(Message::Text(text))) => if let Some(event) = read(&text, &mut started) {
                    let ends = matches!(event, LiveEvent::Closed { .. });
                    tell(event);
                    if ends { break }
                },
                Some(Ok(Message::Close(frame))) => {
                    let (code, why) = frame.map_or((Some(1005), String::new()), |frame| (Some(frame.code.into()), frame.reason.to_string()));
                    tell(closing(code, &why, started));
                    break;
                }
                Some(Ok(_)) => {}
                Some(Err(_)) | None => {
                    tell(closing(None, "", started));
                    break;
                }
            },
        }
    }
    drop(tokio::time::timeout(Duration::from_secs(2), socket.close(None)).await);
}

/// The session under way. Dropping its sender closes it.
#[derive(Default)]
pub struct Live(Mutex<Option<UnboundedSender<LiveCommand>>>);

impl Live {
    fn send(&self, command: LiveCommand) {
        if let Some(commands) = self.0.lock().unwrap().as_ref() {
            // A session that has ended takes no more.
            drop(commands.send(command));
        }
    }
}

#[tauri::command]
pub async fn live_start(on_event: Channel<InvokeResponseBody>, live: State<'_, Live>) -> Result<(), String> {
    let key = crate::key::current().await?.ok_or(NO_KEY)?;
    let (commands, waiting) = unbounded_channel();
    *live.0.lock().unwrap() = Some(commands);
    tauri::async_runtime::spawn(session(key, waiting, move |event| {
        drop(on_event.send(match event {
            LiveEvent::Audio(pcm) => InvokeResponseBody::Raw(pcm),
            event => InvokeResponseBody::Json(serde_json::to_string(&event).expect("events are plain")),
        }));
    }));
    Ok(())
}

#[tauri::command]
pub fn live_audio(request: Request<'_>, live: State<'_, Live>) {
    if let InvokeBody::Raw(pcm) = request.body() {
        live.send(LiveCommand::Audio(pcm.clone()));
    }
}

#[tauri::command]
pub fn live_send(command: LiveCommand, live: State<'_, Live>) {
    if matches!(command, LiveCommand::Close) {
        *live.0.lock().unwrap() = None;
    } else {
        live.send(command);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_voice_never_answers_by_itself() {
        assert_eq!(setup()["session"]["audio"]["input"]["turn_detection"]["create_response"], false);
    }

    #[test]
    fn reads_what_the_provider_tells() {
        let mut started = false;
        assert_eq!(read(r#"{"type":"session.updated"}"#, &mut started), Some(LiveEvent::Started));
        assert_eq!(read(r#"{"type":"session.updated"}"#, &mut started), None);
        assert_eq!(
            read(r#"{"type":"conversation.item.input_audio_transcription.delta","delta":" kitchen"}"#, &mut started),
            Some(LiveEvent::Words { speaker: Speaker::Person, text: " kitchen".into() })
        );
        assert_eq!(read(r#"{"type":"response.output_audio.delta","delta":"AQID"}"#, &mut started), Some(LiveEvent::Audio(vec![1, 2, 3])));
        assert_eq!(read(r#"{"type":"openrouter.session.cost","cost_dollars":0.02}"#, &mut started), Some(LiveEvent::Cost { dollars: 0.02 }));
        assert_eq!(read(r#"{"type":"error","error":{"message":"one event"}}"#, &mut started), None);
        assert_eq!(read("not json", &mut started), None);
    }

    #[test]
    fn an_error_before_the_start_ends_the_session() {
        let ended = read(r#"{"type":"error","error":{"message":"no such model"}}"#, &mut false);
        assert_eq!(ended, Some(LiveEvent::Closed { reason: "The voice could not start: no such model".into(), again: false }));
        assert_eq!(read(r#"{"type":"error","error":{"message":"x","code":"session_option_ignored"}}"#, &mut false), None);
    }

    #[test]
    fn connects_again_only_after_a_session_that_ran() {
        let again = |event| matches!(event, LiveEvent::Closed { again: true, .. });
        assert!(again(closing(Some(1000), "max_session_duration", true)));
        assert!(again(closing(Some(1012), "", true)));
        assert!(!again(closing(Some(1012), "", false)));
        assert!(!again(closing(Some(1008), "budget_exhausted", true)));
        assert_eq!(closing(None, "", true), LiveEvent::Closed { reason: OFFLINE.into(), again: false });
        assert_eq!(closing(Some(1000), "", true), LiveEvent::Closed { reason: String::new(), again: false });
    }

    #[test]
    fn says_only_what_it_is_given() {
        assert_eq!(
            written(LiveCommand::Aloud { text: "TELL: added hall".into() }),
            [
                json!({ "type": "conversation.item.create", "item": { "type": "message", "role": "system", "content": [{ "type": "input_text", "text": "TELL: added hall" }] } }),
                json!({ "type": "response.create" })
            ]
        );
        assert_eq!(written(LiveCommand::Audio(vec![1, 0, 2, 0])), [json!({ "type": "input_audio_buffer.append", "audio": "AQACAA==" })]);
        assert!(written(LiveCommand::Close).is_empty());
    }

    #[test]
    fn events_reach_the_window_in_its_words() {
        let words = serde_json::to_value(LiveEvent::Words { speaker: Speaker::Voice, text: "In.".into() }).unwrap();
        assert_eq!(words, json!({ "type": "words", "speaker": "voice", "text": "In." }));
        assert!(matches!(serde_json::from_value(json!({ "type": "aloud", "text": "SAY: x" })), Ok(LiveCommand::Aloud { .. })));
        assert_eq!(written(LiveCommand::Aloud { text: "SAY: x".into() })[1]["type"], "response.create");
    }
}
