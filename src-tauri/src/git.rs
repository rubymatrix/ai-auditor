use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;

const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const MAX_FILE_BYTES: usize = 4 * 1024 * 1024;

/// What the user wants to review.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DiffSpec {
    /// HEAD vs working tree (staged + unstaged + untracked).
    Working,
    /// HEAD vs index.
    Staged,
    /// A single commit vs its parent.
    Commit { sha: String },
    /// `from` vs `to`; an empty `to` means the working tree.
    Range { from: String, to: String },
    /// Everything on HEAD since it diverged from `base` (e.g. `upstream/develop`).
    /// With `worktree`, uncommitted changes are included too.
    Pr {
        base: String,
        #[serde(default)]
        worktree: bool,
    },
    /// One branch of a stack: `head` since it diverged from the branch below it.
    Stack { parent: String, head: String },
}

/// One side of a comparison.
#[derive(Debug, Clone)]
enum Rev {
    Tree(String),
    Index,
    Worktree,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoInfo {
    pub root: String,
    pub name: String,
    pub branch: String,
    pub head: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitInfo {
    pub sha: String,
    pub short: String,
    pub subject: String,
    pub author: String,
    pub when: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DiffLine {
    /// ' ', '+', '-', or '\\' (no newline marker)
    pub kind: char,
    pub text: String,
    pub old_line: Option<u32>,
    pub new_line: Option<u32>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Hunk {
    pub header: String,
    pub old_start: u32,
    pub old_count: u32,
    pub new_start: u32,
    pub new_count: u32,
    pub lines: Vec<DiffLine>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FileDiff {
    pub old_path: Option<String>,
    pub new_path: Option<String>,
    /// added | deleted | modified | renamed | untracked
    pub status: String,
    pub binary: bool,
    pub hunks: Vec<Hunk>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    pub exists: bool,
    pub binary: bool,
    pub too_large: bool,
    pub text: String,
}

fn git(root: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let mut cmd = Command::new("git");
    cmd.current_dir(root).args(args);
    hide_window(&mut cmd);
    let out = cmd
        .output()
        .map_err(|e| format!("failed to run git: {e}"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(out.stdout)
}

fn git_str(root: &Path, args: &[&str]) -> Result<String, String> {
    Ok(String::from_utf8_lossy(&git(root, args)?).trim().to_string())
}

#[cfg(windows)]
pub fn hide_window(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
}

#[cfg(not(windows))]
pub fn hide_window(_cmd: &mut Command) {}

fn rev_exists(root: &Path, rev: &str) -> bool {
    git(root, &["rev-parse", "--verify", "--quiet", &format!("{rev}^{{commit}}")]).is_ok()
}

fn head_or_empty(root: &Path) -> String {
    if rev_exists(root, "HEAD") {
        "HEAD".into()
    } else {
        EMPTY_TREE.into()
    }
}

fn merge_base(root: &Path, base: &str) -> Result<String, String> {
    merge_base_of(root, base, "HEAD")
}

fn merge_base_of(root: &Path, base: &str, head: &str) -> Result<String, String> {
    git_str(root, &["merge-base", base, head]).map_err(|_| {
        format!("No common ancestor between `{base}` and {head}. Check the base branch exists locally (try Fetch).")
    })
}

fn resolve(root: &Path, spec: &DiffSpec) -> Result<(Rev, Rev), String> {
    Ok(match spec {
        DiffSpec::Working => (Rev::Tree(head_or_empty(root)), Rev::Worktree),
        DiffSpec::Staged => (Rev::Tree(head_or_empty(root)), Rev::Index),
        DiffSpec::Commit { sha } => {
            let parent = format!("{sha}^");
            let old = if rev_exists(root, &parent) { parent } else { EMPTY_TREE.into() };
            (Rev::Tree(old), Rev::Tree(sha.clone()))
        }
        DiffSpec::Range { from, to } => {
            let new = if to.trim().is_empty() { Rev::Worktree } else { Rev::Tree(to.clone()) };
            (Rev::Tree(from.clone()), new)
        }
        // Same as a GitHub PR diff: everything since the branch diverged from `base`.
        DiffSpec::Pr { base, worktree } => {
            let new = if *worktree { Rev::Worktree } else { Rev::Tree("HEAD".into()) };
            (Rev::Tree(merge_base(root, base)?), new)
        }
        DiffSpec::Stack { parent, head } => (Rev::Tree(merge_base_of(root, parent, head)?), Rev::Tree(head.clone())),
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrInfo {
    pub remote_branches: Vec<String>,
    pub default_base: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrSummary {
    pub merge_base: String,
    pub ahead: u32,
    pub behind: u32,
    pub commits: Vec<CommitInfo>,
}

fn remotes(root: &Path) -> Vec<String> {
    git_str(root, &["remote"])
        .map(|s| s.lines().map(str::to_string).collect())
        .unwrap_or_default()
}

/// Remote-tracking branches, plus the most likely PR target.
pub fn pr_info(root: &str) -> Result<PrInfo, String> {
    let root = Path::new(root);
    let out = git_str(root, &["for-each-ref", "--format=%(refname)", "refs/remotes"])?;
    let remote_branches: Vec<String> = out
        .lines()
        .filter(|r| !r.ends_with("/HEAD"))
        .filter_map(|r| r.strip_prefix("refs/remotes/").map(str::to_string))
        .collect();

    let mut candidates: Vec<String> = vec!["upstream/develop".into(), "origin/develop".into()];
    for remote in ["upstream", "origin"] {
        if let Ok(target) = git_str(root, &["symbolic-ref", "--short", &format!("refs/remotes/{remote}/HEAD")]) {
            candidates.push(target);
        }
    }
    candidates.extend(["upstream/main", "origin/main", "upstream/master", "origin/master"].map(String::from));
    let default_base = candidates.into_iter().find(|c| remote_branches.contains(c));
    Ok(PrInfo { remote_branches, default_base })
}

pub fn pr_summary(root: &str, base: &str, head: Option<&str>) -> Result<PrSummary, String> {
    let root = Path::new(root);
    let head = head.unwrap_or("HEAD");
    let merge_base = merge_base_of(root, base, head)?;
    let counts = git_str(root, &["rev-list", "--left-right", "--count", &format!("{base}...{head}")])?;
    let mut it = counts.split_whitespace().map(|n| n.parse().unwrap_or(0));
    let (behind, ahead) = (it.next().unwrap_or(0), it.next().unwrap_or(0));
    let log = git_str(
        root,
        &["log", "-n500", "--format=%H%x1f%h%x1f%s%x1f%an%x1f%ar", &format!("{merge_base}..{head}")],
    )?;
    let commits = log
        .lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.split('\x1f').collect();
            (f.len() == 5).then(|| CommitInfo {
                sha: f[0].into(),
                short: f[1].into(),
                subject: f[2].into(),
                author: f[3].into(),
                when: f[4].into(),
            })
        })
        .collect();
    Ok(PrSummary { merge_base, ahead, behind, commits })
}

/// `git fetch <remote> <branch>` for a base like `upstream/develop`. Never prompts for credentials.
pub fn fetch_base(root: &str, base: &str) -> Result<String, String> {
    let root = Path::new(root);
    let remote = remotes(root)
        .into_iter()
        .filter(|r| base.starts_with(&format!("{r}/")))
        .max_by_key(String::len)
        .ok_or_else(|| format!("`{base}` is not a remote branch"))?;
    let branch = &base[remote.len() + 1..];
    let mut cmd = Command::new("git");
    cmd.current_dir(root)
        .args(["fetch", "--no-tags", &remote, branch])
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes");
    hide_window(&mut cmd);
    let out = cmd.output().map_err(|e| format!("failed to run git: {e}"))?;
    let msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
    if out.status.success() { Ok(msg) } else { Err(msg) }
}

pub fn repo_root(path: &str) -> Result<PathBuf, String> {
    let p = Path::new(path);
    if !p.is_dir() {
        return Err(format!("{path} is not a directory"));
    }
    let root = git_str(p, &["rev-parse", "--show-toplevel"])
        .map_err(|_| format!("{path} is not inside a git repository"))?;
    Ok(PathBuf::from(root))
}

pub fn repo_info(path: &str) -> Result<RepoInfo, String> {
    let root = repo_root(path)?;
    let branch = git_str(&root, &["symbolic-ref", "--short", "-q", "HEAD"])
        .or_else(|_| git_str(&root, &["rev-parse", "--short", "HEAD"]))
        .unwrap_or_else(|_| "(no commits)".into());
    let head = git_str(&root, &["rev-parse", "HEAD"]).ok();
    let name = root
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    Ok(RepoInfo { root: root.to_string_lossy().to_string(), name, branch, head })
}

pub fn recent_commits(root: &str, limit: u32) -> Result<Vec<CommitInfo>, String> {
    let root = Path::new(root);
    if !rev_exists(root, "HEAD") {
        return Ok(vec![]);
    }
    let out = git_str(
        root,
        &["log", &format!("-n{limit}"), "--format=%H%x1f%h%x1f%s%x1f%an%x1f%ar"],
    )?;
    Ok(out
        .lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.split('\x1f').collect();
            (f.len() == 5).then(|| CommitInfo {
                sha: f[0].into(),
                short: f[1].into(),
                subject: f[2].into(),
                author: f[3].into(),
                when: f[4].into(),
            })
        })
        .collect())
}

pub fn diff(root: &str, spec: &DiffSpec, include_untracked: bool) -> Result<Vec<FileDiff>, String> {
    let root = Path::new(root);
    let (old, new) = resolve(root, spec)?;
    let Rev::Tree(old_tree) = &old else { unreachable!() };

    let mut args: Vec<String> = vec![
        "-c".into(),
        "core.quotepath=off".into(),
        "diff".into(),
        "--no-color".into(),
        "--no-ext-diff".into(),
        "--find-renames".into(),
        "-U3".into(),
    ];
    match &new {
        Rev::Worktree => args.push(old_tree.clone()),
        Rev::Index => {
            args.push("--cached".into());
            args.push(old_tree.clone());
        }
        Rev::Tree(t) => {
            args.push(old_tree.clone());
            args.push(t.clone());
        }
    }
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let raw = git(root, &arg_refs)?;
    let mut files = parse_unified(&String::from_utf8_lossy(&raw));

    if include_untracked && matches!(new, Rev::Worktree) {
        files.extend(untracked(root)?);
    }
    Ok(files)
}

fn untracked(root: &Path) -> Result<Vec<FileDiff>, String> {
    let out = git(root, &["ls-files", "--others", "--exclude-standard", "-z"])?;
    let mut files = vec![];
    for path in String::from_utf8_lossy(&out).split('\0').filter(|s| !s.is_empty()) {
        let full = root.join(path);
        let Ok(bytes) = std::fs::read(&full) else { continue };
        let binary = is_binary(&bytes);
        let mut hunks = vec![];
        if !binary && bytes.len() <= MAX_FILE_BYTES {
            let text = String::from_utf8_lossy(&bytes);
            let lines: Vec<DiffLine> = text
                .lines()
                .enumerate()
                .map(|(i, l)| DiffLine {
                    kind: '+',
                    text: l.to_string(),
                    old_line: None,
                    new_line: Some(i as u32 + 1),
                })
                .collect();
            if !lines.is_empty() {
                let n = lines.len() as u32;
                hunks.push(Hunk {
                    header: format!("@@ -0,0 +1,{n} @@"),
                    old_start: 0,
                    old_count: 0,
                    new_start: 1,
                    new_count: n,
                    lines,
                });
            }
        }
        files.push(FileDiff {
            old_path: None,
            new_path: Some(path.to_string()),
            status: "untracked".into(),
            binary,
            hunks,
        });
    }
    Ok(files)
}

fn is_binary(bytes: &[u8]) -> bool {
    bytes.iter().take(8000).any(|&b| b == 0)
}

fn parse_range(s: &str) -> (u32, u32) {
    let mut it = s.splitn(2, ',');
    let start = it.next().and_then(|v| v.parse().ok()).unwrap_or(0);
    let count = it.next().map(|v| v.parse().unwrap_or(1)).unwrap_or(1);
    (start, count)
}

fn strip_prefix_path(p: &str, prefix: &str) -> Option<String> {
    let p = p.trim_end_matches('\t');
    if p == "/dev/null" {
        return None;
    }
    let p = p.strip_prefix('"').and_then(|s| s.strip_suffix('"')).unwrap_or(p);
    Some(p.strip_prefix(prefix).unwrap_or(p).to_string())
}

/// Best-effort split of `diff --git a/X b/Y` when no ---/+++ lines follow (binary, mode-only).
fn header_paths(rest: &str) -> (Option<String>, Option<String>) {
    let rest = rest.trim();
    if let Some(idx) = rest.find(" b/") {
        // Prefer a split where both halves are equal (common case, handles spaces).
        let half = rest.len() / 2;
        let split = if rest.len() % 2 == 1 && rest[half..].starts_with(" b/") { half } else { idx };
        let a = rest[..split].strip_prefix("a/").unwrap_or(&rest[..split]);
        let b = &rest[split + 3..];
        return (Some(a.to_string()), Some(b.to_string()));
    }
    (None, None)
}

pub fn parse_unified(text: &str) -> Vec<FileDiff> {
    let mut files: Vec<FileDiff> = vec![];
    let mut cur: Option<FileDiff> = None;
    let mut old_no = 0u32;
    let mut new_no = 0u32;
    let mut in_hunk = false;

    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("diff --git ") {
            if let Some(f) = cur.take() {
                files.push(f);
            }
            let (a, b) = header_paths(rest);
            cur = Some(FileDiff {
                old_path: a,
                new_path: b,
                status: "modified".into(),
                binary: false,
                hunks: vec![],
            });
            in_hunk = false;
            continue;
        }
        let Some(f) = cur.as_mut() else { continue };

        if !in_hunk || line.starts_with("@@") {
            if line.starts_with("new file mode") {
                f.status = "added".into();
                f.old_path = None;
            } else if line.starts_with("deleted file mode") {
                f.status = "deleted".into();
                f.new_path = None;
            } else if let Some(p) = line.strip_prefix("rename from ") {
                f.status = "renamed".into();
                f.old_path = Some(p.to_string());
            } else if let Some(p) = line.strip_prefix("rename to ") {
                f.status = "renamed".into();
                f.new_path = Some(p.to_string());
            } else if line.starts_with("Binary files ") || line == "GIT binary patch" {
                f.binary = true;
            } else if let Some(p) = line.strip_prefix("--- ") {
                f.old_path = strip_prefix_path(p, "a/");
            } else if let Some(p) = line.strip_prefix("+++ ") {
                f.new_path = strip_prefix_path(p, "b/");
            } else if line.starts_with("@@") {
                // @@ -a,b +c,d @@ section
                let inner = line.trim_start_matches('@').trim_start();
                let end = inner.find("@@").unwrap_or(inner.len());
                let ranges: Vec<&str> = inner[..end].split_whitespace().collect();
                let (os, oc) = parse_range(ranges.first().map(|s| &s[1..]).unwrap_or("0"));
                let (ns, nc) = parse_range(ranges.get(1).map(|s| &s[1..]).unwrap_or("0"));
                old_no = os;
                new_no = ns;
                f.hunks.push(Hunk {
                    header: line.to_string(),
                    old_start: os,
                    old_count: oc,
                    new_start: ns,
                    new_count: nc,
                    lines: vec![],
                });
                in_hunk = true;
            }
            continue;
        }

        let Some(h) = f.hunks.last_mut() else { continue };
        let (kind, body) = match line.chars().next() {
            Some(c @ ('+' | '-' | ' ' | '\\')) => (c, &line[1..]),
            None => (' ', ""),
            _ => {
                in_hunk = false;
                continue;
            }
        };
        let (o, n) = match kind {
            '+' => {
                new_no += 1;
                (None, Some(new_no - 1))
            }
            '-' => {
                old_no += 1;
                (Some(old_no - 1), None)
            }
            '\\' => (None, None),
            _ => {
                old_no += 1;
                new_no += 1;
                (Some(old_no - 1), Some(new_no - 1))
            }
        };
        h.lines.push(DiffLine { kind, text: body.to_string(), old_line: o, new_line: n });
    }
    if let Some(f) = cur.take() {
        files.push(f);
    }
    files
}

/// Read a file on one side of the comparison. `side` is "old" or "new".
pub fn read_file(root: &str, spec: &DiffSpec, side: &str, path: &str) -> Result<FileContent, String> {
    let root = Path::new(root);
    let (old, new) = resolve(root, spec)?;
    let rev = if side == "old" { old } else { new };
    let bytes = match rev {
        Rev::Worktree => {
            let full = root.join(path);
            if !full.starts_with(root) {
                return Err("path escapes repository".into());
            }
            std::fs::read(&full).ok()
        }
        Rev::Index => git(root, &["show", &format!(":{path}")]).ok(),
        Rev::Tree(t) => git(root, &["show", &format!("{t}:{path}")]).ok(),
    };
    let Some(bytes) = bytes else {
        return Ok(FileContent { exists: false, binary: false, too_large: false, text: String::new() });
    };
    if is_binary(&bytes) {
        return Ok(FileContent { exists: true, binary: true, too_large: false, text: String::new() });
    }
    if bytes.len() > MAX_FILE_BYTES {
        return Ok(FileContent { exists: true, binary: false, too_large: true, text: String::new() });
    }
    Ok(FileContent {
        exists: true,
        binary: false,
        too_large: false,
        text: String::from_utf8_lossy(&bytes).into_owned(),
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Worktree {
    pub path: String,
    pub branch: Option<String>,
    pub head: Option<String>,
    pub current: bool,
}

/// Every worktree of the repository `root` belongs to, main one first.
pub fn worktrees(root: &str) -> Result<Vec<Worktree>, String> {
    let root = Path::new(root);
    let here = repo_root(&root.to_string_lossy())?;
    let out = git_str(root, &["worktree", "list", "--porcelain"])?;
    let mut list = vec![];
    for block in out.split("\n\n") {
        let mut wt = Worktree { path: String::new(), branch: None, head: None, current: false };
        let mut bare = false;
        for line in block.lines() {
            if let Some(p) = line.strip_prefix("worktree ") {
                wt.path = p.to_string();
            } else if let Some(h) = line.strip_prefix("HEAD ") {
                wt.head = Some(h.to_string());
            } else if let Some(b) = line.strip_prefix("branch ") {
                wt.branch = Some(b.trim_start_matches("refs/heads/").to_string());
            } else if line == "bare" {
                bare = true;
            }
        }
        if wt.path.is_empty() || bare {
            continue;
        }
        wt.current = Path::new(&wt.path) == here;
        list.push(wt);
    }
    Ok(list)
}

/// Per-worktree private directory inside .git — never committed.
pub fn data_dir(root: &str) -> Result<PathBuf, String> {
    let gitdir = git_str(Path::new(root), &["rev-parse", "--absolute-git-dir"])?;
    let dir = PathBuf::from(gitdir).join("ai-auditor");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_basic_diff() {
        let d = "diff --git a/src/a.rs b/src/a.rs\nindex 1..2 100644\n--- a/src/a.rs\n+++ b/src/a.rs\n@@ -1,3 +1,4 @@ fn x\n one\n-two\n+TWO\n+three\n four\n";
        let f = parse_unified(d);
        assert_eq!(f.len(), 1);
        assert_eq!(f[0].new_path.as_deref(), Some("src/a.rs"));
        let h = &f[0].hunks[0];
        assert_eq!(h.lines.len(), 5);
        assert_eq!(h.lines[1].old_line, Some(2));
        assert_eq!(h.lines[2].new_line, Some(2));
        assert_eq!(h.lines[3].new_line, Some(3));
        assert_eq!(h.lines[4].old_line, Some(3));
        assert_eq!(h.lines[4].new_line, Some(4));
    }

    #[test]
    fn parses_new_and_deleted() {
        let d = "diff --git a/n.txt b/n.txt\nnew file mode 100644\n--- /dev/null\n+++ b/n.txt\n@@ -0,0 +1 @@\n+hi\ndiff --git a/o.txt b/o.txt\ndeleted file mode 100644\n--- a/o.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-bye\n";
        let f = parse_unified(d);
        assert_eq!(f[0].status, "added");
        assert_eq!(f[0].old_path, None);
        assert_eq!(f[1].status, "deleted");
        assert_eq!(f[1].new_path, None);
        assert_eq!(f[1].hunks[0].lines[0].old_line, Some(1));
    }

    fn sh(dir: &Path, args: &[&str]) {
        let ok = Command::new("git")
            .current_dir(dir)
            .args(["-c", "user.email=t@t", "-c", "user.name=t"])
            .args(args)
            .output()
            .unwrap()
            .status
            .success();
        assert!(ok, "git {args:?} failed");
    }

    #[test]
    fn pr_diff_uses_merge_base() {
        let dir = std::env::temp_dir().join(format!("ai-auditor-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let w = |f: &str, s: &str| std::fs::write(dir.join(f), s).unwrap();
        sh(&dir, &["init", "-q", "-b", "develop"]);
        w("a.txt", "one\n");
        sh(&dir, &["add", "-A"]);
        sh(&dir, &["commit", "-qm", "base"]);
        sh(&dir, &["checkout", "-qb", "feature"]);
        w("a.txt", "one\nfeature\n");
        sh(&dir, &["commit", "-qam", "feature work"]);
        // develop moves on after the branch point; that must not show up in the PR diff.
        sh(&dir, &["checkout", "-q", "develop"]);
        w("b.txt", "develop only\n");
        sh(&dir, &["add", "-A"]);
        sh(&dir, &["commit", "-qm", "develop work"]);
        sh(&dir, &["checkout", "-q", "feature"]);
        w("a.txt", "one\nfeature\nuncommitted\n");

        let root = dir.to_str().unwrap();
        let s = pr_summary(root, "develop", None).unwrap();
        assert_eq!((s.ahead, s.behind, s.commits.len()), (1, 1, 1));

        let committed = diff(root, &DiffSpec::Pr { base: "develop".into(), worktree: false }, true).unwrap();
        assert_eq!(committed.len(), 1);
        assert_eq!(committed[0].new_path.as_deref(), Some("a.txt"));
        assert!(!committed[0].hunks[0].lines.iter().any(|l| l.text == "uncommitted"));

        let with_wt = diff(root, &DiffSpec::Pr { base: "develop".into(), worktree: true }, true).unwrap();
        assert!(with_wt[0].hunks[0].lines.iter().any(|l| l.text == "uncommitted"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn binary_header_paths_with_spaces() {
        let d = "diff --git a/my img.png b/my img.png\nindex 1..2\nBinary files a/my img.png and b/my img.png differ\n";
        let f = parse_unified(d);
        assert!(f[0].binary);
        assert_eq!(f[0].new_path.as_deref(), Some("my img.png"));
    }
}
