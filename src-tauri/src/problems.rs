//! What went wrong with a request, in words that say what to do. Never the request, which carries the key, and of the
//! answer only its message.

pub const OFFLINE: &str = "OpenRouter cannot be reached. Check the internet connection.";
pub const NO_KEY: &str = "There is no API key yet.";

pub fn request_problem(status: u16, message: &str) -> String {
    let said = |most: usize| message.chars().take(most).collect::<String>();
    match status {
        401 => "OpenRouter does not accept the API key. Set it again in Settings.".into(),
        402 => "The OpenRouter account is out of credit. A voice session needs about $1 of balance.".into(),
        403 if message.is_empty() => {
            "OpenRouter does not let this key use the model. Check the key's limits and the account's privacy settings.".into()
        }
        403 => format!("OpenRouter does not let this key use the model: {}", said(300)),
        429 => "OpenRouter is limiting requests. It will be tried again with your next words.".into(),
        500.. => "The model's provider has a problem just now. It will be tried again with your next words.".into(),
        _ if message.is_empty() => format!("OpenRouter refused the request ({status})."),
        _ => format!("OpenRouter refused the request ({status}): {}", said(200)),
    }
}

/// The message in the body of a refusal: `{"error":{"message":"..."}}`.
pub fn message_in(body: &[u8]) -> String {
    serde_json::from_slice::<serde_json::Value>(body)
        .ok()
        .and_then(|value| value["error"]["message"].as_str().map(String::from))
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refused_request_says_what_to_do() {
        assert!(request_problem(401, "").contains("Set it again in Settings"));
        assert!(request_problem(402, "").contains("out of credit"));
        let refused = message_in(br#"{"error":{"message":"No realtime access."}}"#);
        assert_eq!(request_problem(403, &refused), "OpenRouter does not let this key use the model: No realtime access.");
        assert!(request_problem(503, "").contains("tried again"));
        assert_eq!(message_in(b"<html>"), "");
        assert!(request_problem(400, &"long ".repeat(500)).len() < 300);
    }
}
