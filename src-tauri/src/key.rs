//! The API key, in the macOS Keychain (the Credential Manager on Windows), under the same name as the Electron version.
//! Read once, then held in memory while the app runs; never in a file, a log or the window.

use std::sync::Mutex;

use keyring::{Entry, Error};
use serde::Serialize;

use crate::problems::{OFFLINE, request_problem};
use crate::server::{STAND_IN_KEY, server, stand_in};

static HELD: Mutex<Option<String>> = Mutex::new(None);

#[derive(Serialize)]
pub struct KeyState {
    stored: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    problem: Option<String>,
}

fn entry() -> Result<Entry, Error> {
    Entry::new("SkyPlanDL", "openrouter-api-key")
}

fn told(error: Error) -> String {
    format!("The key could not be reached in the system's keychain: {error}")
}

/// The keychain may ask the person first, so this waits on a thread of its own.
async fn apart<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())?
}

pub async fn current() -> Result<Option<String>, String> {
    if stand_in().is_some() {
        return Ok(Some(STAND_IN_KEY.into()));
    }
    apart(|| {
        let mut held = HELD.lock().unwrap();
        if held.is_none() {
            *held = match entry().and_then(|entry| entry.get_password()) {
                Ok(key) => Some(key),
                Err(Error::NoEntry) => None,
                Err(error) => return Err(told(error)),
            };
        }
        Ok(held.clone())
    })
    .await
}

fn looks_right(key: &str) -> bool {
    key.strip_prefix("sk-or-").is_some_and(|rest| {
        rest.len() >= 20 && rest.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    })
}

/// Asks OpenRouter about the key; free.
async fn check(client: &reqwest::Client, key: &str) -> Option<String> {
    match client.get(format!("{}/api/v1/key", server())).bearer_auth(key).send().await {
        Ok(answer) if answer.status().is_success() => None,
        Ok(answer) => Some(request_problem(answer.status().as_u16(), "")),
        Err(_) => Some(OFFLINE.into()),
    }
}

#[tauri::command]
pub async fn key_state() -> Result<KeyState, String> {
    Ok(KeyState { stored: current().await?.is_some(), problem: None })
}

#[tauri::command]
pub async fn key_set(key: String, client: tauri::State<'_, reqwest::Client>) -> Result<KeyState, String> {
    let key = key.trim().to_owned();
    let mut problem = if looks_right(&key) {
        check(&client, &key).await
    } else {
        Some("That is not an OpenRouter key: they begin with \"sk-or-\".".into())
    };
    if problem.as_deref().is_some_and(|text| text != OFFLINE) {
        return Ok(KeyState { stored: current().await?.is_some(), problem: problem.take() });
    }
    apart(move || {
        entry().and_then(|entry| entry.set_password(&key)).map_err(told)?;
        *HELD.lock().unwrap() = Some(key);
        Ok(())
    })
    .await?;
    Ok(KeyState { stored: true, problem })
}

#[tauri::command]
pub async fn key_forget() -> Result<KeyState, String> {
    apart(|| {
        *HELD.lock().unwrap() = None;
        match entry().and_then(|entry| entry.delete_credential()) {
            Ok(()) | Err(Error::NoEntry) => Ok(()),
            Err(error) => Err(told(error)),
        }
    })
    .await?;
    Ok(KeyState { stored: false, problem: None })
}

#[cfg(test)]
mod tests {
    use super::looks_right;

    #[test]
    fn knows_the_shape_of_a_key() {
        assert!(looks_right("sk-or-v1-0123456789abcdef0123"));
        for wrong in ["", "sk-or-", "sk-or-short", "sk-proj-0123456789abcdef0123", "sk-or-v1-0123456789 abcdef0123"] {
            assert!(!looks_right(wrong), "{wrong}");
        }
    }
}
