use serde::Serialize;
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

#[derive(Default)]
pub struct ClaudeState {
    child: Arc<Mutex<Option<Child>>>,
}

#[derive(Clone, Serialize)]
struct LinePayload {
    stream: &'static str,
    line: String,
}

#[derive(Clone, Serialize)]
struct DonePayload {
    code: Option<i32>,
}

/// Env captured from the user's login shell. GUI apps on macOS/Linux start with a
/// minimal PATH, so `claude` (and node, git hooks, etc.) would otherwise be missing.
pub fn login_path() -> Option<&'static str> {
    static PATH: OnceLock<Option<String>> = OnceLock::new();
    PATH.get_or_init(|| {
        if cfg!(windows) {
            return None;
        }
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into());
        let out = Command::new(shell)
            .args(["-lic", "printf '__PATH__%s' \"$PATH\""])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .ok()?;
        let s = String::from_utf8_lossy(&out.stdout);
        s.rsplit_once("__PATH__").map(|(_, p)| p.trim().to_string())
    })
    .as_deref()
}

fn find_claude() -> Result<String, String> {
    find_exe("claude")
        .ok_or_else(|| "Could not find the `claude` CLI. Install Claude Code or add it to your PATH.".into())
}

/// Locate a CLI the way the user's shell would, even when launched from the Finder/Dock.
pub fn find_exe(name: &str) -> Option<String> {
    let exe = if cfg!(windows) { format!("{name}.exe") } else { name.to_string() };
    let cmd_name = format!("{name}.cmd");
    let mut dirs: Vec<std::path::PathBuf> = vec![];
    if let Some(p) = login_path() {
        dirs.extend(std::env::split_paths(p));
    }
    if let Some(p) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&p));
    }
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        let home = std::path::PathBuf::from(home);
        dirs.push(home.join(".local/bin"));
        dirs.push(home.join(".claude/local"));
        dirs.push(home.join(".npm-global/bin"));
        dirs.push(home.join("AppData/Roaming/npm"));
    }
    dirs.push("/opt/homebrew/bin".into());
    dirs.push("/usr/local/bin".into());
    for d in dirs {
        for n in [&exe, &cmd_name] {
            let c = d.join(n);
            if c.is_file() {
                return Some(c.to_string_lossy().into_owned());
            }
        }
    }
    None
}

pub fn apply_env(cmd: &mut Command) {
    if let Some(p) = login_path() {
        cmd.env("PATH", p);
    }
}

pub fn claude_available() -> Option<String> {
    find_claude().ok()
}

/// Run `claude -p` headlessly in the repo, streaming stream-json lines to the UI.
pub fn run_headless(
    app: AppHandle,
    state: &ClaudeState,
    root: &str,
    prompt: &str,
    permission_mode: &str,
) -> Result<(), String> {
    let mut guard = state.child.lock().unwrap();
    if guard.is_some() {
        return Err("Claude is already running".into());
    }
    let bin = find_claude()?;
    let mut cmd = Command::new(bin);
    cmd.current_dir(root)
        .args([
            "-p",
            "--output-format",
            "stream-json",
            "--verbose",
            "--permission-mode",
            permission_mode,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    apply_env(&mut cmd);
    crate::git::hide_window(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| format!("failed to start claude: {e}"))?;

    let mut stdin = child.stdin.take().unwrap();
    let prompt = prompt.to_string();
    std::thread::spawn(move || {
        let _ = stdin.write_all(prompt.as_bytes());
    });

    for (stream, reader) in [
        ("stdout", Box::new(child.stdout.take().unwrap()) as Box<dyn std::io::Read + Send>),
        ("stderr", Box::new(child.stderr.take().unwrap())),
    ] {
        let app = app.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(reader).lines().map_while(Result::ok) {
                let _ = app.emit("claude://line", LinePayload { stream, line });
            }
        });
    }

    *guard = Some(child);
    let slot = state.child.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(250));
        let mut g = slot.lock().unwrap();
        let Some(c) = g.as_mut() else {
            let _ = app.emit("claude://done", DonePayload { code: None });
            return;
        };
        if let Ok(Some(status)) = c.try_wait() {
            *g = None;
            // Give reader threads a moment to flush the tail of the output.
            drop(g);
            std::thread::sleep(Duration::from_millis(200));
            let _ = app.emit("claude://done", DonePayload { code: status.code() });
            return;
        }
    });
    Ok(())
}

pub fn cancel(state: &ClaudeState) {
    if let Some(mut c) = state.child.lock().unwrap().take() {
        let _ = c.kill();
        let _ = c.wait();
    }
}

fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// Open an interactive Claude Code session in a new terminal window, seeded with the prompt file.
pub fn open_in_terminal(root: &str, prompt_file: &Path) -> Result<(), String> {
    let file = prompt_file.to_string_lossy();
    let bin = find_claude().unwrap_or_else(|_| "claude".into());

    #[cfg(target_os = "macos")]
    {
        let sh = format!(
            "cd {} && {} \"$(cat {})\"",
            sh_quote(root),
            sh_quote(&bin),
            sh_quote(&file)
        );
        let escaped = sh.replace('\\', "\\\\").replace('"', "\\\"");
        let script = format!(
            "tell application \"Terminal\"\n activate\n do script \"{escaped}\"\nend tell"
        );
        Command::new("osascript")
            .args(["-e", &script])
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        let ps_q = |s: &str| format!("'{}'", s.replace('\'', "''"));
        let ps = format!(
            "Set-Location -LiteralPath {}; & {} (Get-Content -Raw -LiteralPath {})",
            ps_q(root),
            ps_q(&bin),
            ps_q(&file)
        );
        Command::new("cmd")
            .args(["/C", "start", "", "powershell", "-NoExit", "-Command", &ps])
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let sh = format!(
            "cd {} && {} \"$(cat {})\"; exec $SHELL",
            sh_quote(root),
            sh_quote(&bin),
            sh_quote(&file)
        );
        for term in ["x-terminal-emulator", "gnome-terminal", "konsole", "xfce4-terminal", "xterm"] {
            let mut c = Command::new(term);
            if term == "gnome-terminal" {
                c.args(["--", "bash", "-lc", &sh]);
            } else {
                c.args(["-e", "bash", "-lc", &sh]);
            }
            if c.spawn().is_ok() {
                return Ok(());
            }
        }
        Err("No terminal emulator found".into())
    }
}
