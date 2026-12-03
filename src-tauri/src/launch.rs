//! Requests to open a repo, from the command line, a second launch, or an `ai-auditor://` link.
//!
//! Requests wait in a queue until the page takes them, so one that arrives before the
//! page has loaded is not lost.

use serde::Serialize;
use std::path::Path;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Debug, Default, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchRequest {
    pub repo: Option<String>,
    /// `Some("")` means PR mode with the default base.
    pub pr: Option<String>,
    /// `Some("")` means stack mode with the default trunk.
    pub stack: Option<String>,
    pub title: Option<String>,
    pub body: Option<String>,
    /// Each one becomes a general review comment.
    pub notes: Vec<String>,
    /// "pr" or "review": which side panel to open.
    pub panel: Option<String>,
    /// Problems reading the request, shown to the user.
    pub warnings: Vec<String>,
}

#[derive(Default)]
pub struct LaunchQueue(pub Mutex<Vec<LaunchRequest>>);

pub fn push(app: &AppHandle, req: LaunchRequest) {
    app.state::<LaunchQueue>().0.lock().unwrap().push(req);
    let _ = app.emit("launch://pending", ());
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

#[tauri::command]
pub fn take_launch_requests(queue: tauri::State<'_, LaunchQueue>) -> Vec<LaunchRequest> {
    std::mem::take(&mut *queue.0.lock().unwrap())
}

/// `[path] [--pr[=base]] [--stack[=trunk]] [--title T] [--body T | --body-file F] [--note T]... [--panel pr|review]`
pub fn from_args(args: &[String], cwd: &Path) -> LaunchRequest {
    let mut req = LaunchRequest::default();
    let mut it = args.iter().peekable();
    while let Some(arg) = it.next() {
        let (name, inline) = match arg.split_once('=') {
            Some((n, v)) if n.starts_with("--") => (n, Some(v.to_string())),
            _ => (arg.as_str(), None),
        };
        let mut value = |req: &mut LaunchRequest| {
            let v = inline.clone().or_else(|| it.next().cloned());
            if v.is_none() {
                req.warnings.push(format!("{name} needs a value"));
            }
            v
        };
        match name {
            "--pr" => req.pr = Some(inline.clone().unwrap_or_default()),
            "--stack" => req.stack = Some(inline.clone().unwrap_or_default()),
            "--title" => req.title = value(&mut req),
            "--body" => req.body = value(&mut req),
            "--note" => {
                if let Some(n) = value(&mut req) {
                    req.notes.push(n);
                }
            }
            "--panel" => req.panel = value(&mut req),
            "--body-file" => {
                if let Some(f) = value(&mut req) {
                    match std::fs::read_to_string(cwd.join(&f)) {
                        Ok(s) => req.body = Some(s),
                        Err(e) => req.warnings.push(format!("Couldn't read --body-file {f}: {e}")),
                    }
                }
            }
            // macOS adds this when the app is opened from Finder.
            _ if name.starts_with("-psn_") => {}
            _ if name.starts_with('-') => req.warnings.push(format!("Unknown option {name}")),
            _ => {
                let p = cwd.join(arg);
                if p.is_dir() {
                    req.repo = Some(p.to_string_lossy().into_owned());
                } else {
                    req.warnings.push(format!("{arg} is not a folder"));
                }
            }
        }
    }
    req
}

/// `ai-auditor://open?path=/abs/path&pr=origin/main` (or `stack=`).
/// Links can come from any web page, so they may only pick a repo and mode, never text.
pub fn from_url(url: &str) -> Option<LaunchRequest> {
    let url = tauri::Url::parse(url).ok()?;
    if url.scheme() != "ai-auditor" {
        return None;
    }
    let mut req = LaunchRequest::default();
    for (k, v) in url.query_pairs() {
        match k.as_ref() {
            "path" | "repo" => req.repo = Some(v.into_owned()),
            "pr" => req.pr = Some(v.into_owned()),
            "stack" => req.stack = Some(v.into_owned()),
            "panel" => req.panel = Some(v.into_owned()),
            _ => {}
        }
    }
    Some(req)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn parses_cli_args() {
        let dir = std::env::temp_dir();
        let body = dir.join(format!("ai-auditor-body-{}.md", std::process::id()));
        std::fs::write(&body, "Hello").unwrap();
        let r = from_args(
            &args(&[".", "--pr=origin/main", "--title", "Fix it", "--body-file", body.to_str().unwrap(), "--note=Look here", "--note", "And here", "-psn_0_1"]),
            &dir,
        );
        assert_eq!(r.repo.as_deref(), Some(dir.join(".").to_str().unwrap()));
        assert_eq!(r.pr.as_deref(), Some("origin/main"));
        assert_eq!(r.title.as_deref(), Some("Fix it"));
        assert_eq!(r.body.as_deref(), Some("Hello"));
        assert_eq!(r.notes, ["Look here", "And here"]);
        assert!(r.warnings.is_empty(), "{:?}", r.warnings);
        let _ = std::fs::remove_file(body);

        let r = from_args(&args(&["--stack", "--title"]), &dir);
        assert_eq!(r.stack.as_deref(), Some(""));
        assert_eq!(r.warnings, ["--title needs a value"]);
    }

    #[test]
    fn links_only_pick_repo_and_mode() {
        let r = from_url("ai-auditor://open?path=%2Ftmp%2Frepo&stack=origin%2Fmain&title=x&note=run%20this").unwrap();
        assert_eq!(r.repo.as_deref(), Some("/tmp/repo"));
        assert_eq!(r.stack.as_deref(), Some("origin/main"));
        assert_eq!(r.title, None);
        assert!(r.notes.is_empty());
        assert!(from_url("https://example.com").is_none());
    }
}
