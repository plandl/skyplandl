//! The model that changes the plan, over OpenRouter's chat completions. The window gives only messages and tools: the
//! address, the model and the limits are set here. A tool call is told as soon as the next one begins or the answer ends,
//! so the first room is drawn while the second is still being written.

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::State;
use tauri::ipc::Channel;
use tokio::sync::oneshot;

use crate::problems::{NO_KEY, OFFLINE, message_in, request_problem};
use crate::server::{BUILDER_EFFORT, BUILDER_MAX_TOKENS, BUILDER_MODEL, BUILDER_TIER, server};

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Call {
    id: String,
    name: String,
    args: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum ModelEvent {
    Call { call: Call },
    Text { delta: String },
    Reasoning { details: Vec<Value> },
    Usage { cost: f64, input: u64, cached: u64, output: u64 },
    /// The last one: nothing comes after it.
    End,
}

#[derive(Deserialize)]
pub struct ModelRequest {
    messages: Vec<Value>,
    tools: Vec<Value>,
}

/// Makes events of the answer as it streams in (server-sent events), cut anywhere.
#[derive(Default)]
struct AnswerReader {
    rest: Vec<u8>,
    /// By their index in the answer, with whether each was told.
    calls: Vec<(u64, Call, bool)>,
    reasoning: Vec<Value>,
}

impl AnswerReader {
    fn push(&mut self, bytes: &[u8], tell: &mut impl FnMut(ModelEvent)) -> Result<(), String> {
        self.rest.extend_from_slice(bytes);
        while let Some(end) = self.rest.iter().position(|byte| *byte == b'\n') {
            let line: Vec<u8> = self.rest.drain(..=end).collect();
            self.line(&line, tell)?;
        }
        Ok(())
    }

    fn end(&mut self, tell: &mut impl FnMut(ModelEvent)) -> Result<(), String> {
        let line = std::mem::take(&mut self.rest);
        self.line(&line, tell)?;
        self.finish(tell);
        Ok(())
    }

    fn line(&mut self, line: &[u8], tell: &mut impl FnMut(ModelEvent)) -> Result<(), String> {
        // Lines that begin with ":" are comments that keep the connection open.
        let Some(data) = line.strip_prefix(b"data:").map(<[u8]>::trim_ascii) else { return Ok(()) };
        if data.is_empty() || data == b"[DONE]" {
            return Ok(());
        }
        let chunk: Value = serde_json::from_slice(data).map_err(|_| "The model's answer could not be read.")?;
        if !chunk["error"].is_null() {
            return Err(chunk["error"]["message"].as_str().unwrap_or("The model stopped with an error.").into());
        }
        let choice = &chunk["choices"][0];
        let delta = &choice["delta"];
        if let Some(text) = delta["content"].as_str().filter(|text| !text.is_empty()) {
            tell(ModelEvent::Text { delta: text.into() });
        }
        if let Some(details) = delta["reasoning_details"].as_array() {
            self.reasoning.extend(details.iter().cloned());
        }
        for part in delta["tool_calls"].as_array().into_iter().flatten() {
            let index = part["index"].as_u64().unwrap_or(0);
            let at = self.calls.iter().position(|(number, ..)| *number == index).unwrap_or_else(|| {
                // A new call begins, so those before it are whole.
                self.tell_calls(tell);
                self.calls.push((index, Call { id: format!("call_{index}"), name: String::new(), args: String::new() }, false));
                self.calls.len() - 1
            });
            let call = &mut self.calls[at].1;
            if let Some(id) = part["id"].as_str() {
                call.id = id.into();
            }
            call.name += part["function"]["name"].as_str().unwrap_or("");
            call.args += part["function"]["arguments"].as_str().unwrap_or("");
        }
        if choice["finish_reason"].is_string() {
            self.finish(tell);
        }
        let usage = &chunk["usage"];
        if usage.is_object() {
            tell(ModelEvent::Usage {
                cost: usage["cost"].as_f64().unwrap_or(0.0),
                input: usage["prompt_tokens"].as_u64().unwrap_or(0),
                cached: usage["prompt_tokens_details"]["cached_tokens"].as_u64().unwrap_or(0),
                output: usage["completion_tokens"].as_u64().unwrap_or(0),
            });
        }
        Ok(())
    }

    fn tell_calls(&mut self, tell: &mut impl FnMut(ModelEvent)) {
        for (_, call, told) in &mut self.calls {
            if !std::mem::replace(told, true) {
                tell(ModelEvent::Call { call: call.clone() });
            }
        }
    }

    fn finish(&mut self, tell: &mut impl FnMut(ModelEvent)) {
        if !self.reasoning.is_empty() {
            tell(ModelEvent::Reasoning { details: std::mem::take(&mut self.reasoning) });
        }
        self.tell_calls(tell);
    }
}

fn body(request: ModelRequest, session: &str) -> Value {
    json!({
        "model": BUILDER_MODEL,
        "messages": request.messages,
        "tools": request.tools,
        "tool_choice": "auto",
        "parallel_tool_calls": true,
        "stream": true,
        "max_tokens": BUILDER_MAX_TOKENS,
        "service_tier": BUILDER_TIER,
        "reasoning": { "effort": BUILDER_EFFORT },
        "session_id": session
    })
}

async fn ask(client: &reqwest::Client, session: &str, request: ModelRequest, tell: &mut impl FnMut(ModelEvent)) -> Result<(), String> {
    let key = crate::key::current().await?.ok_or(NO_KEY)?;
    let answer = client
        .post(format!("{}/api/v1/chat/completions", server()))
        .bearer_auth(key)
        .header("X-Title", "SkyPlanDL")
        .json(&body(request, session))
        .send()
        .await
        .map_err(|_| OFFLINE)?;
    let status = answer.status();
    if !status.is_success() {
        return Err(request_problem(status.as_u16(), &message_in(&answer.bytes().await.unwrap_or_default())));
    }
    let mut reader = AnswerReader::default();
    let mut pieces = answer.bytes_stream();
    while let Some(piece) = pieces.next().await {
        reader.push(&piece.map_err(|_| OFFLINE)?, tell)?;
    }
    reader.end(tell)
}

/// The requests under way.
#[derive(Default)]
pub struct Asks {
    stops: Mutex<HashMap<u32, oneshot::Sender<()>>>,
    /// Stopped before they had begun.
    early: Mutex<HashSet<u32>>,
}

/// Keeps a conversation's requests with one provider, whose cache then holds the instructions.
pub struct Conversation(pub String);

#[tauri::command]
pub async fn model_ask(
    id: u32,
    request: ModelRequest,
    on_event: Channel<ModelEvent>,
    asks: State<'_, Asks>,
    conversation: State<'_, Conversation>,
    client: State<'_, reqwest::Client>,
) -> Result<(), String> {
    let (stop, stopped) = oneshot::channel();
    asks.stops.lock().unwrap().insert(id, stop);
    if asks.early.lock().unwrap().remove(&id) {
        asks.stops.lock().unwrap().remove(&id);
        return Err("Stopped.".into());
    }
    let mut tell = |event| drop(on_event.send(event));
    // Dropping the request closes its connection, and the provider stops writing.
    let result = tokio::select! {
        result = ask(&client, &conversation.0, request, &mut tell) => result,
        _ = stopped => Err("Stopped.".into()),
    };
    asks.stops.lock().unwrap().remove(&id);
    if result.is_ok() {
        drop(on_event.send(ModelEvent::End));
    }
    result
}

#[tauri::command]
pub fn model_stop(id: u32, asks: State<'_, Asks>) {
    match asks.stops.lock().unwrap().remove(&id) {
        Some(stop) => drop(stop.send(())),
        None => drop(asks.early.lock().unwrap().insert(id)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(pieces: &[&[u8]]) -> Result<Vec<ModelEvent>, String> {
        let mut events = Vec::new();
        let mut reader = AnswerReader::default();
        let mut tell = |event| events.push(event);
        for piece in pieces {
            reader.push(piece, &mut tell)?;
        }
        reader.end(&mut tell)?;
        Ok(events)
    }

    const ANSWER: &str = concat!(
        ": OPENROUTER PROCESSING\n\n",
        "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"a\",\"function\":{\"name\":\"change_plan\",\"arguments\":\"{\\\"room\\\":\"}}]}}]}\r\n\r\n",
        "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"\\\"Küche\\\"}\"}}]}}]}\n\n",
        "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":1,\"id\":\"b\",\"function\":{\"name\":\"show\",\"arguments\":\"{}\"}}]}}]}\n\n",
        "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\n",
        "data: {\"choices\":[],\"usage\":{\"cost\":0.0025,\"prompt_tokens\":7000,\"completion_tokens\":40,\"prompt_tokens_details\":{\"cached_tokens\":6654}}}\n\n",
        "data: [DONE]\n\n"
    );

    #[test]
    fn reads_an_answer_cut_anywhere() {
        let call = |id: &str, name: &str, args: &str| ModelEvent::Call { call: Call { id: id.into(), name: name.into(), args: args.into() } };
        let whole = vec![
            call("a", "change_plan", "{\"room\":\"Küche\"}"),
            call("b", "show", "{}"),
            ModelEvent::Usage { cost: 0.0025, input: 7000, cached: 6654, output: 40 },
        ];
        // At every byte, so in the middle of "ü" too.
        for cut in 0..ANSWER.len() {
            let (first, second) = ANSWER.as_bytes().split_at(cut);
            assert_eq!(read(&[first, second]).unwrap(), whole, "cut at {cut}");
        }
    }

    #[test]
    fn tells_a_call_when_the_next_begins() {
        let mut events = Vec::new();
        let mut reader = AnswerReader::default();
        let next = ANSWER.find("data: {\"choices\":[{\"delta\":{},").unwrap();
        reader.push(&ANSWER.as_bytes()[..next], &mut |event| events.push(event)).unwrap();
        assert_eq!(events.len(), 1);
    }

    #[test]
    fn an_error_in_the_stream_is_told() {
        assert_eq!(read(&[b"data: {\"error\":{\"message\":\"Overloaded\"}}\n"]).unwrap_err(), "Overloaded");
    }

    #[test]
    fn asks_for_the_agreed_model_and_nothing_the_window_adds() {
        let request: ModelRequest = serde_json::from_value(json!({ "messages": [], "tools": [], "model": "dearer/one", "max_tokens": 1_000_000 })).unwrap();
        let body = body(request, "s");
        assert_eq!(body["model"], BUILDER_MODEL);
        assert_eq!(body["max_tokens"], BUILDER_MAX_TOKENS);
    }
}
