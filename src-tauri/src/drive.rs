//! For the tests (scripts/drive.mjs), with the feature "drive" only: the app connects to a test on this computer
//! and runs what it is sent in the window, gives the window another size, hides it, or takes a picture of it. WebKit has
//! no debugging port for this.

use std::sync::Mutex;

use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tauri::{LogicalSize, WebviewWindow};
use tokio::sync::oneshot;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message;

pub fn start(window: WebviewWindow) {
    let Some(port) = std::env::var("SKYPLANDL_DRIVE").ok().and_then(|port| port.parse::<u16>().ok()) else { return };
    tauri::async_runtime::spawn(async move {
        let (mut socket, _) = connect_async(format!("ws://127.0.0.1:{port}")).await.expect("the test listens");
        while let Some(Ok(Message::Text(text))) = socket.next().await {
            let asked: Value = serde_json::from_str(&text).expect("the test sends JSON");
            let answer = match (asked["js"].as_str(), asked["size"][0].as_f64(), asked["size"][1].as_f64()) {
                (Some(js), ..) => evaluate(&window, js).await,
                (_, Some(width), Some(height)) => window.set_size(LogicalSize::new(width, height)).ok().map(|()| String::new()),
                _ if asked["hide"] == true => window.hide().ok().map(|()| String::new()),
                _ => picture(&window).await,
            };
            let answer = json!({ "id": asked["id"], "answer": answer.unwrap_or_default() });
            if socket.send(Message::text(answer.to_string())).await.is_err() {
                break;
            }
        }
        // The test is over.
        std::process::exit(0);
    });
}

async fn evaluate(window: &WebviewWindow, js: &str) -> Option<String> {
    let (tell, told) = oneshot::channel();
    let tell = Mutex::new(Some(tell));
    window.eval_with_callback(js, move |value| drop(tell.lock().unwrap().take().map(|tell| tell.send(value)))).ok()?;
    told.await.ok()
}

/// Pictures are taken on macOS only.
#[cfg(not(target_os = "macos"))]
async fn picture(_: &WebviewWindow) -> Option<String> {
    None
}

#[cfg(target_os = "macos")]
async fn picture(window: &WebviewWindow) -> Option<String> {
    use base64::Engine;
    use block2::RcBlock;
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    let (tell, told) = oneshot::channel();
    let tell = Mutex::new(Some(tell));
    window
        .with_webview(move |webview| unsafe {
            let done = RcBlock::new(move |image: *mut AnyObject, _: *mut AnyObject| {
                let tiff: *mut AnyObject = msg_send![image, TIFFRepresentation];
                let bitmap: *mut AnyObject = msg_send![class!(NSBitmapImageRep), imageRepWithData: tiff];
                let none: *mut AnyObject = msg_send![class!(NSDictionary), dictionary];
                let png: *mut AnyObject = msg_send![bitmap, representationUsingType: 4usize, properties: none];
                let length: usize = msg_send![png, length];
                let bytes: *const std::ffi::c_void = msg_send![png, bytes];
                let bytes = std::slice::from_raw_parts(bytes.cast::<u8>(), length).to_vec();
                drop(tell.lock().unwrap().take().map(|tell| tell.send(bytes)));
            });
            let view = webview.inner().cast::<AnyObject>();
            let whole: *mut AnyObject = std::ptr::null_mut();
            let _: () = msg_send![view, takeSnapshotWithConfiguration: whole, completionHandler: &*done];
        })
        .ok()?;
    told.await.ok().map(|bytes| base64::engine::general_purpose::STANDARD.encode(bytes))
}
