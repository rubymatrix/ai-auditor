mod claude;
mod driver;
mod git;
mod github;
mod launch;

use claude::ClaudeState;
use git::{CommitInfo, DiffSpec, FileContent, FileDiff, PrInfo, PrSummary, RepoInfo};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_deep_link::DeepLinkExt;

const COMMENTS_FILE: &str = "review.json";
const PROMPT_FILE: &str = "review-prompt.md";

#[tauri::command]
fn open_repo(path: String) -> Result<RepoInfo, String> {
    git::repo_info(&path)
}

#[tauri::command]
fn list_worktrees(root: String) -> Result<Vec<git::Worktree>, String> {
    git::worktrees(&root)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Installed {
    path: String,
    /// False when the CLI's folder is not on the user's PATH.
    on_path: bool,
}

fn home() -> Result<std::path::PathBuf, String> {
    std::env::var_os("HOME").map(Into::into).ok_or_else(|| "HOME is not set".into())
}

fn write_file(path: &std::path::Path, text: &str, executable: bool) -> Result<(), String> {
    std::fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    std::fs::write(path, text).map_err(|e| format!("Couldn't write {}: {e}", path.display()))?;
    #[cfg(unix)]
    if executable {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Puts the `ai-auditor` command in ~/.local/bin.
#[tauri::command]
fn install_cli() -> Result<Installed, String> {
    let dir = home()?.join(".local/bin");
    let path = dir.join("ai-auditor");
    write_file(&path, include_str!("../../bin/ai-auditor"), true)?;
    let on_path = claude::login_path()
        .map(|p| std::env::split_paths(p).any(|d| d == dir))
        .unwrap_or(false);
    Ok(Installed { path: path.to_string_lossy().into_owned(), on_path })
}

/// Puts the Claude Code skill in ~/.claude/skills so every project can use it.
#[tauri::command]
fn install_skill() -> Result<Installed, String> {
    let path = home()?.join(".claude/skills/ai-auditor/SKILL.md");
    write_file(&path, include_str!("../../skills/ai-auditor/SKILL.md"), false)?;
    Ok(Installed { path: path.to_string_lossy().into_owned(), on_path: true })
}

#[tauri::command]
fn list_commits(root: String, limit: Option<u32>) -> Result<Vec<CommitInfo>, String> {
    git::recent_commits(&root, limit.unwrap_or(100))
}

#[tauri::command]
async fn get_diff(root: String, spec: DiffSpec, include_untracked: Option<bool>) -> Result<Vec<FileDiff>, String> {
    let include_untracked = include_untracked.unwrap_or(true);
    tauri::async_runtime::spawn_blocking(move || git::diff(&root, &spec, include_untracked))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn pr_info(root: String) -> Result<PrInfo, String> {
    git::pr_info(&root)
}

#[tauri::command]
async fn pr_summary(root: String, base: String, head: Option<String>) -> Result<PrSummary, String> {
    tauri::async_runtime::spawn_blocking(move || git::pr_summary(&root, &base, head.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn fetch_base(root: String, base: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git::fetch_base(&root, &base))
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

#[tauri::command]
async fn pr_context(root: String) -> Result<github::PrContext, String> {
    tauri::async_runtime::spawn_blocking(move || github::pr_context(&root))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn stack_info(root: String, trunk: String, target_repo: Option<String>) -> Result<Vec<github::StackBranch>, String> {
    tauri::async_runtime::spawn_blocking(move || github::stack_info(&root, &trunk, target_repo.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn submit_prs(root: String, req: github::SubmitPrs) -> Result<Vec<github::PrResult>, String> {
    tauri::async_runtime::spawn_blocking(move || github::submit_prs(&root, &req))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();
    // A second launch hands its request to the running app and quits. Test runs skip this
    // so they don't hand off to an app the user already has open.
    if std::env::var_os("AI_AUDITOR_DRIVER_PORT").is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let args: Vec<String> = argv.into_iter().skip(1).collect();
            launch::push(app, launch::from_args(&args, std::path::Path::new(&cwd)));
        }));
    }
    builder
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(ClaudeState::default())
        .manage(launch::LaunchQueue::default())
        .setup(|app| {
            driver::start(app.handle());
            let args: Vec<String> = std::env::args().skip(1).collect();
            let cwd = std::env::current_dir().unwrap_or_default();
            let mut first = launch::from_args(&args, &cwd);
            if first.repo.is_none() {
                first.repo = std::env::var("AI_AUDITOR_REPO").ok();
            }
            app.state::<launch::LaunchQueue>().0.lock().unwrap().push(first);
            let handle = app.handle().clone();
            app.deep_link().on_open_url(move |event| {
                for url in event.urls() {
                    if let Some(req) = launch::from_url(url.as_str()) {
                        launch::push(&handle, req);
                    }
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            open_repo,
            launch::take_launch_requests,
            list_worktrees,
            install_cli,
            install_skill,
            list_commits,
            get_diff,
            pr_info,
            pr_summary,
            fetch_base,
            read_file,
            load_review,
            save_review,
            claude_status,
            run_claude,
            cancel_claude,
            open_claude_terminal,
            pr_context,
            stack_info,
            submit_prs,
            driver::driver_result,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
