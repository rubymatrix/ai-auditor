mod claude;
mod git;

use claude::ClaudeState;
use git::{CommitInfo, DiffSpec, FileContent, FileDiff, RepoInfo};
use tauri::{AppHandle, State};

const COMMENTS_FILE: &str = "review.json";
const PROMPT_FILE: &str = "review-prompt.md";

#[tauri::command]
fn open_repo(path: String) -> Result<RepoInfo, String> {
    git::repo_info(&path)
}

/// Repo passed on the command line (`ai-auditor <path>`) or via AI_AUDITOR_REPO.
#[tauri::command]
fn initial_repo() -> Option<String> {
    std::env::args()
        .skip(1)
        .find(|a| !a.starts_with('-') && std::path::Path::new(a).is_dir())
        .or_else(|| std::env::var("AI_AUDITOR_REPO").ok())
}

#[tauri::command]
fn list_commits(root: String, limit: Option<u32>) -> Result<Vec<CommitInfo>, String> {
    git::recent_commits(&root, limit.unwrap_or(100))
}

#[tauri::command]
async fn get_diff(root: String, spec: DiffSpec) -> Result<Vec<FileDiff>, String> {
    tauri::async_runtime::spawn_blocking(move || git::diff(&root, &spec))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn read_file(root: String, spec: DiffSpec, side: String, path: String) -> Result<FileContent, String> {
    tauri::async_runtime::spawn_blocking(move || git::read_file(&root, &spec, &side, &path))
        .await
        .map_err(|e| e.to_string())?
}

/// Review state (comments, viewed hunks) is opaque JSON owned by the frontend,
/// stored inside the repo's git dir so it never shows up as a change.
#[tauri::command]
fn load_review(root: String) -> Result<Option<serde_json::Value>, String> {
    let path = git::data_dir(&root)?.join(COMMENTS_FILE);
    match std::fs::read_to_string(&path) {
        Ok(s) => serde_json::from_str(&s).map(Some).map_err(|e| e.to_string()),
        Err(_) => Ok(None),
    }
}

#[tauri::command]
fn save_review(root: String, review: serde_json::Value) -> Result<(), String> {
    let path = git::data_dir(&root)?.join(COMMENTS_FILE);
    let tmp = path.with_extension("json.tmp");
    let body = serde_json::to_string_pretty(&review).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, body).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

#[tauri::command]
fn claude_status() -> Option<String> {
    claude::claude_available()
}

#[tauri::command]
fn run_claude(
    app: AppHandle,
    state: State<'_, ClaudeState>,
    root: String,
    prompt: String,
    permission_mode: Option<String>,
) -> Result<(), String> {
    let mode = permission_mode.unwrap_or_else(|| "acceptEdits".into());
    claude::run_headless(app, &state, &root, &prompt, &mode)
}

#[tauri::command]
fn cancel_claude(state: State<'_, ClaudeState>) {
    claude::cancel(&state);
}

#[tauri::command]
fn open_claude_terminal(root: String, prompt: String) -> Result<String, String> {
    let file = git::data_dir(&root)?.join(PROMPT_FILE);
    std::fs::write(&file, prompt).map_err(|e| e.to_string())?;
    claude::open_in_terminal(&root, &file)?;
    Ok(file.to_string_lossy().into_owned())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(ClaudeState::default())
        .invoke_handler(tauri::generate_handler![
            open_repo,
            initial_repo,
            list_commits,
            get_diff,
            read_file,
            load_review,
            save_review,
            claude_status,
            run_claude,
            cancel_claude,
            open_claude_terminal,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
