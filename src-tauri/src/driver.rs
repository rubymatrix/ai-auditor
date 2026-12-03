//! Test driver: lets e2e tests run JavaScript in the app window over local HTTP.
//!
//! The server only exists in builds with the `test-driver` feature, and only starts when
//! `AI_AUDITOR_DRIVER_PORT` and `AI_AUDITOR_DRIVER_TOKEN` are set. Every request must send
//! the token in the `x-driver-token` header.
//!
//! `POST /eval` with `{"script": "..."}` runs the script as the body of an async function
//! in the page and returns `{"ok": true, "value": ...}` or `{"ok": false, "error": "..."}`.
//! `GET /health` answers once the page has loaded.

use serde_json::Value;
use std::collections::HashMap;
use std::sync::mpsc::Sender;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

#[derive(Default)]
pub struct DriverState {
    waiting: Mutex<HashMap<u64, Sender<Result<Value, String>>>>,
}

/// The page calls this with the result of a script. Always registered; does nothing without a driver.
#[tauri::command]
pub fn driver_result(app: AppHandle, id: u64, ok: bool, value: Value) {
    let Some(state) = app.try_state::<DriverState>() else { return };
    if let Some(tx) = state.waiting.lock().unwrap().remove(&id) {
        let _ = tx.send(if ok { Ok(value) } else { Err(value.as_str().unwrap_or_default().to_string()) });
    }
}

#[cfg(feature = "test-driver")]
pub fn start(app: &AppHandle) {
    let (Ok(port), Ok(token)) = (std::env::var("AI_AUDITOR_DRIVER_PORT"), std::env::var("AI_AUDITOR_DRIVER_TOKEN")) else {
        return;
    };
    app.manage(DriverState::default());
    let app = app.clone();
    std::thread::spawn(move || server::run(app, &port, &token));
}

#[cfg(not(feature = "test-driver"))]
pub fn start(_app: &AppHandle) {}

#[cfg(feature = "test-driver")]
mod server {
    use super::DriverState;
    use serde_json::{json, Value};
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::Duration;
    use tauri::{AppHandle, Manager};

    static NEXT_ID: AtomicU64 = AtomicU64::new(1);
    const TIMEOUT: Duration = Duration::from_secs(30);

    pub fn run(app: AppHandle, port: &str, token: &str) {
        let listener = match TcpListener::bind(format!("127.0.0.1:{port}")) {
            Ok(l) => l,
            Err(e) => return eprintln!("test driver: can't listen on {port}: {e}"),
        };
        for stream in listener.incoming().flatten() {
            let app = app.clone();
            let token = token.to_string();
            std::thread::spawn(move || {
                let _ = handle(&app, &token, stream);
            });
        }
    }

    fn handle(app: &AppHandle, token: &str, mut stream: TcpStream) -> std::io::Result<()> {
        let mut reader = BufReader::new(stream.try_clone()?);
        let mut request_line = String::new();
        reader.read_line(&mut request_line)?;
        let mut length = 0usize;
        let mut authorized = false;
        loop {
            let mut line = String::new();
            reader.read_line(&mut line)?;
            let line = line.trim_end();
            if line.is_empty() {
                break;
            }
            if let Some((k, v)) = line.split_once(':') {
                match k.trim().to_ascii_lowercase().as_str() {
                    "content-length" => length = v.trim().parse().unwrap_or(0),
                    "x-driver-token" => authorized = v.trim() == token,
                    _ => {}
                }
            }
        }
        let mut body = vec![0; length];
        reader.read_exact(&mut body)?;

        let (status, reply) = if !authorized {
            (403, json!({ "ok": false, "error": "bad token" }))
        } else if request_line.starts_with("GET /health") {
            (200, eval(app, "return document.readyState").map_or_else(error, ok))
        } else if request_line.starts_with("POST /eval") {
            let script = serde_json::from_slice::<Value>(&body)
                .ok()
                .and_then(|v| v["script"].as_str().map(str::to_string))
                .unwrap_or_default();
            (200, eval(app, &script).map_or_else(error, ok))
        } else {
            (404, json!({ "ok": false, "error": "not found" }))
        };
        let text = reply.to_string();
        write!(
            stream,
            "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
            text.len()
        )
    }

    fn ok(value: Value) -> Value {
        json!({ "ok": true, "value": value })
    }

    fn error(e: String) -> Value {
        json!({ "ok": false, "error": e })
    }

    fn eval(app: &AppHandle, script: &str) -> Result<Value, String> {
        let window = app.get_webview_window("main").ok_or("no main window")?;
        let state = app.state::<DriverState>();
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = std::sync::mpsc::channel();
        state.waiting.lock().unwrap().insert(id, tx);
        // The script goes in as a JSON string so its quotes and backticks can't break the wrapper.
        let src = serde_json::to_string(script).unwrap();
        let js = format!(
            r#"(async () => {{
  const send = (ok, value) => window.__TAURI_INTERNALS__.invoke("driver_result", {{ id: {id}, ok, value }});
  try {{
    const AsyncFunction = Object.getPrototypeOf(async function () {{}}).constructor;
    const v = await new AsyncFunction({src})();
    await send(true, v === undefined ? null : JSON.parse(JSON.stringify(v)));
  }} catch (e) {{
    await send(false, String((e && e.stack) || e));
  }}
}})();"#
        );
        if let Err(e) = window.eval(&js) {
            state.waiting.lock().unwrap().remove(&id);
            return Err(e.to_string());
        }
        let result = rx.recv_timeout(TIMEOUT).map_err(|_| "script timed out".to_string());
        state.waiting.lock().unwrap().remove(&id);
        result?
    }
}
