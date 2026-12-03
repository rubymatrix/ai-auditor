//! Push branches and open or update pull requests with the `gh` CLI.

use crate::claude::{apply_env, find_exe};
use crate::git::hide_window;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

const STACK_START: &str = "<!-- ai-auditor:stack -->";
const STACK_END: &str = "<!-- /ai-auditor:stack -->";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Remote {
    pub name: String,
    pub url: String,
    /// `owner/repo`, when the URL looks like a GitHub remote.
    pub slug: Option<String>,
    pub host: Option<String>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ExistingPr {
    pub number: u64,
    pub url: String,
    pub state: String,
    pub title: String,
    pub is_draft: bool,
    pub base_ref_name: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrContext {
    pub branch: Option<String>,
    pub remotes: Vec<Remote>,
    pub gh_path: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StackBranch {
    pub name: String,
    /// The branch below this one, or the trunk ref for the bottom branch.
    pub parent: String,
    pub ahead: u32,
    pub upstream: Option<String>,
    /// Commits not pushed yet. None when the branch has never been pushed.
    pub unpushed: Option<u32>,
    pub current: bool,
    pub existing: Option<ExistingPr>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrItem {
    pub branch: String,
    pub title: String,
    pub body: String,
    #[serde(default)]
    pub draft: bool,
    #[serde(default)]
    pub reviewers: Vec<String>,
    #[serde(default)]
    pub labels: Vec<String>,
}

/// One PR, or a stack where each PR targets the branch below it.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmitPrs {
    pub target_repo: String,
    pub head_remote: String,
    /// Branch name in the target repo that the bottom PR merges into.
    pub trunk: String,
    #[serde(default)]
    pub force: bool,
    pub items: Vec<PrItem>,
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PrResult {
    pub branch: String,
    pub url: Option<String>,
    pub number: Option<u64>,
    /// "created" or "updated".
    pub action: String,
    pub error: Option<String>,
}

fn run(root: &Path, bin: &str, args: &[&str], stdin: Option<&str>) -> Result<String, String> {
    let mut cmd = Command::new(bin);
    cmd.current_dir(root)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes")
        .env("GH_PROMPT_DISABLED", "1")
        .env("NO_COLOR", "1")
        .stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    apply_env(&mut cmd);
    hide_window(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| format!("failed to run {bin}: {e}"))?;
    if let Some(input) = stdin {
        let mut pipe = child.stdin.take().unwrap();
        pipe.write_all(input.as_bytes()).map_err(|e| e.to_string())?;
    }
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
    if out.status.success() {
        Ok(if stdout.is_empty() { stderr } else { stdout })
    } else {
        Err(if stderr.is_empty() { stdout } else { stderr })
    }
}

fn git(root: &Path, args: &[&str]) -> Result<String, String> {
    run(root, "git", args, None)
}

fn is_ancestor(root: &Path, a: &str, b: &str) -> bool {
    git(root, &["merge-base", "--is-ancestor", a, b]).is_ok()
}

fn gh() -> Result<String, String> {
    find_exe("gh").ok_or_else(|| "GitHub CLI (`gh`) not found. Install it and run `gh auth login`.".into())
}

/// `git@github.com:o/r.git`, `https://github.com/o/r`, `ssh://git@host/o/r.git` → (host, "o/r").
pub fn parse_remote_url(url: &str) -> Option<(String, String)> {
    let url = url.trim();
    let rest = if let Some(r) = url.strip_prefix("git@") {
        r.replacen(':', "/", 1)
    } else if let Some((_, r)) = url.split_once("://") {
        r.rsplit_once('@').map(|(_, h)| h).unwrap_or(r).to_string()
    } else {
        return None;
    };
    let mut parts = rest.trim_end_matches('/').trim_end_matches(".git").splitn(2, '/');
    let host = parts.next()?.split(':').next()?.to_string();
    let segs: Vec<&str> = parts.next()?.split('/').filter(|s| !s.is_empty()).collect();
    if segs.len() != 2 {
        return None;
    }
    Some((host, format!("{}/{}", segs[0], segs[1])))
}

fn remotes(root: &Path) -> Vec<Remote> {
    git(root, &["remote"])
        .unwrap_or_default()
        .lines()
        .filter(|n| !n.is_empty())
        .map(|name| {
            let url = git(root, &["remote", "get-url", name]).unwrap_or_default();
            let parsed = parse_remote_url(&url);
            Remote {
                name: name.to_string(),
                slug: parsed.as_ref().map(|p| p.1.clone()),
                host: parsed.map(|p| p.0),
                url,
            }
        })
        .collect()
}

fn current_branch(root: &Path) -> Option<String> {
    git(root, &["symbolic-ref", "--short", "-q", "HEAD"]).ok().filter(|b| !b.is_empty())
}

pub fn pr_context(root: &str) -> Result<PrContext, String> {
    let root = Path::new(root);
    Ok(PrContext { branch: current_branch(root), remotes: remotes(root), gh_path: find_exe("gh") })
}

/// gh needs HOST/OWNER/REPO for GitHub Enterprise.
fn gh_repo_arg(all: &[Remote], slug: &str) -> String {
    all.iter()
        .find(|r| r.slug.as_deref().is_some_and(|s| s.eq_ignore_ascii_case(slug)))
        .and_then(|r| r.host.as_deref())
        .filter(|h| *h != "github.com")
        .map(|h| format!("{h}/{slug}"))
        .unwrap_or_else(|| slug.to_string())
}

/// Open PRs in the target repo, keyed by head branch name.
fn open_prs(root: &Path, repo: Option<&str>) -> HashMap<String, ExistingPr> {
    let Ok(bin) = gh() else { return HashMap::new() };
    let mut args = vec![
        "pr", "list", "--state", "open", "--limit", "200",
        "--json", "number,url,state,title,isDraft,baseRefName,headRefName",
    ];
    if let Some(r) = repo {
        args.extend(["--repo", r]);
    }
    let Ok(out) = run(root, &bin, &args, None) else { return HashMap::new() };
    let list: Vec<serde_json::Value> = serde_json::from_str(&out).unwrap_or_default();
    list.into_iter()
        .map(|v| {
            let head = v["headRefName"].as_str().unwrap_or_default().to_string();
            let pr = ExistingPr {
                number: v["number"].as_u64().unwrap_or(0),
                url: v["url"].as_str().unwrap_or_default().into(),
                state: v["state"].as_str().unwrap_or_default().into(),
                title: v["title"].as_str().unwrap_or_default().into(),
                is_draft: v["isDraft"].as_bool().unwrap_or(false),
                base_ref_name: v["baseRefName"].as_str().unwrap_or_default().into(),
            };
            (head, pr)
        })
        .collect()
}

/// Find the line of local branches from `trunk` up through HEAD, plus any branches stacked above HEAD.
pub fn stack_info(root: &str, trunk: &str, target_repo: Option<&str>) -> Result<Vec<StackBranch>, String> {
    let root = Path::new(root);
    let current = current_branch(root);
    let refs = git(root, &["for-each-ref", "--format=%(refname:short)%09%(objectname)", "refs/heads"])?;

    let mut found: Vec<(String, String, u32)> = vec![];
    for line in refs.lines() {
        let Some((name, tip)) = line.split_once('\t') else { continue };
        let ahead: u32 = git(root, &["rev-list", "--count", &format!("{trunk}..{tip}")])
            .ok()
            .and_then(|n| n.parse().ok())
            .unwrap_or(0);
        let on_line = is_ancestor(root, tip, "HEAD") || is_ancestor(root, "HEAD", tip);
        if ahead > 0 && on_line {
            found.push((name.to_string(), tip.to_string(), ahead));
        }
    }
    // Two branches at the same commit: keep the checked-out one.
    found.sort_by_key(|(name, _, ahead)| (*ahead, Some(name) != current.as_ref(), name.clone()));
    let mut chain: Vec<(String, String, u32)> = vec![];
    for b in found {
        match chain.last() {
            Some(last) if last.1 == b.1 => continue,
            // Skip a branch that forks off instead of building on the one below.
            Some(last) if !is_ancestor(root, &last.1, &b.1) => continue,
            _ => chain.push(b),
        }
    }

    let all = remotes(root);
    let repo_arg = target_repo.map(|t| gh_repo_arg(&all, t));
    let prs = open_prs(root, repo_arg.as_deref());
    let mut parent = trunk.to_string();
    Ok(chain
        .into_iter()
        .map(|(name, _, _)| {
            let ahead = git(root, &["rev-list", "--count", &format!("{parent}..{name}")])
                .ok()
                .and_then(|n| n.parse().ok())
                .unwrap_or(0);
            let upstream = git(root, &["rev-parse", "--abbrev-ref", &format!("{name}@{{u}}")]).ok();
            let unpushed = upstream
                .as_ref()
                .and_then(|u| git(root, &["rev-list", "--count", &format!("{u}..{name}")]).ok())
                .and_then(|n| n.parse().ok());
            StackBranch {
                parent: std::mem::replace(&mut parent, name.clone()),
                ahead,
                upstream,
                unpushed,
                current: current.as_deref() == Some(name.as_str()),
                existing: prs.get(&name).cloned(),
                name,
            }
        })
        .collect())
}

pub fn push_branch(root: &str, remote: &str, branch: &str, force: bool) -> Result<String, String> {
    let refspec = format!("{branch}:refs/heads/{branch}");
    let mut args = vec!["push", "-u"];
    if force {
        args.push("--force-with-lease");
    }
    args.extend([remote, refspec.as_str()]);
    git(Path::new(root), &args)
}

fn strip_stack_section(body: &str) -> String {
    match (body.find(STACK_START), body.find(STACK_END)) {
        (Some(a), Some(b)) if b > a => format!("{}{}", &body[..a], &body[b + STACK_END.len()..]).trim_end().to_string(),
        _ => body.trim_end().to_string(),
    }
}

fn stack_section(items: &[(String, u64)], me: usize) -> String {
    let mut s = format!("\n\n{STACK_START}\n---\n**Stack** (bottom to top)\n");
    for (i, (title, number)) in items.iter().enumerate() {
        let mark = if i == me { " ← this PR" } else { "" };
        s.push_str(&format!("{}. #{number} {title}{mark}\n", i + 1));
    }
    s.push_str(STACK_END);
    s
}

fn pr_number(url: &str) -> Option<u64> {
    url.trim_end_matches('/').rsplit('/').next()?.parse().ok()
}

/// Push each branch, then create its PR or update the open one. Stops at the first failure.
pub fn submit_prs(root: &str, req: &SubmitPrs) -> Result<Vec<PrResult>, String> {
    let bin = gh()?;
    let root_p = Path::new(root);
    if req.items.is_empty() {
        return Err("Nothing to submit.".into());
    }
    if let Some(i) = req.items.iter().find(|i| i.title.trim().is_empty()) {
        return Err(format!("`{}` needs a PR title.", i.branch));
    }
    if req.trunk.trim().is_empty() || req.target_repo.trim().is_empty() {
        return Err("Pick a target repository and base branch.".into());
    }

    let all = remotes(root_p);
    let repo = gh_repo_arg(&all, req.target_repo.trim());
    let head_slug = all.iter().find(|r| r.name == req.head_remote).and_then(|r| r.slug.clone());
    let fork_owner = head_slug
        .filter(|s| !s.eq_ignore_ascii_case(req.target_repo.trim()))
        .map(|s| s.split('/').next().unwrap_or_default().to_string());
    if fork_owner.is_some() && req.items.len() > 1 {
        return Err(format!(
            "A stack can only target `{}` if its branches are pushed there. GitHub can't base a PR on a branch in a fork. Pick a push remote that points at the target repo.",
            req.target_repo
        ));
    }

    let existing = open_prs(root_p, Some(&repo));
    let mut results: Vec<PrResult> = vec![];
    let mut base = req.trunk.trim().to_string();
    for item in &req.items {
        let mut res = PrResult { branch: item.branch.clone(), ..Default::default() };
        let body = strip_stack_section(&item.body);
        let step = (|| -> Result<(String, String), String> {
            push_branch(root, &req.head_remote, &item.branch, req.force)
                .map_err(|e| format!("Push to {} failed:\n{e}", req.head_remote))?;
            if let Some(pr) = existing.get(&item.branch) {
                let num = pr.number.to_string();
                let mut args = vec![
                    "pr", "edit", &num, "--repo", &repo, "--base", &base,
                    "--title", item.title.trim(), "--body-file", "-",
                ];
                for r in item.reviewers.iter().filter(|s| !s.trim().is_empty()) {
                    args.extend(["--add-reviewer", r.trim()]);
                }
                for l in item.labels.iter().filter(|s| !s.trim().is_empty()) {
                    args.extend(["--add-label", l.trim()]);
                }
                run(root_p, &bin, &args, Some(&body))?;
                return Ok((pr.url.clone(), "updated".into()));
            }
            let head = match &fork_owner {
                Some(owner) => format!("{owner}:{}", item.branch),
                None => item.branch.clone(),
            };
            let mut args = vec![
                "pr", "create", "--repo", &repo, "--base", &base, "--head", &head,
                "--title", item.title.trim(), "--body-file", "-",
            ];
            if item.draft {
                args.push("--draft");
            }
            for r in item.reviewers.iter().filter(|s| !s.trim().is_empty()) {
                args.extend(["--reviewer", r.trim()]);
            }
            for l in item.labels.iter().filter(|s| !s.trim().is_empty()) {
                args.extend(["--label", l.trim()]);
            }
            let out = run(root_p, &bin, &args, Some(&body))?;
            let url = out.lines().rev().find(|l| l.starts_with("http")).unwrap_or(&out).trim().to_string();
            Ok((url, "created".into()))
        })();
        match step {
            Ok((url, action)) => {
                res.number = pr_number(&url);
                res.url = Some(url);
                res.action = action;
                results.push(res);
            }
            Err(e) => {
                res.error = Some(e);
                results.push(res);
                return Ok(results);
            }
        }
        base = item.branch.clone();
    }

    if results.len() > 1 {
        let list: Vec<(String, u64)> = req
            .items
            .iter()
            .zip(&results)
            .map(|(i, r)| (i.title.trim().to_string(), r.number.unwrap_or(0)))
            .collect();
        for (i, (item, res)) in req.items.iter().zip(results.iter_mut()).enumerate() {
            let Some(n) = res.number else { continue };
            let body = strip_stack_section(&item.body) + &stack_section(&list, i);
            let num = n.to_string();
            if let Err(e) = run(root_p, &bin, &["pr", "edit", &num, "--repo", &repo, "--body-file", "-"], Some(&body)) {
                res.error = Some(format!("PR is up, but adding the stack list failed: {e}"));
            }
        }
    }
    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_remote_urls() {
        let gh = |h: &str, s: &str| Some((h.to_string(), s.to_string()));
        assert_eq!(parse_remote_url("git@github.com:acme/app.git"), gh("github.com", "acme/app"));
        assert_eq!(parse_remote_url("https://github.com/acme/app"), gh("github.com", "acme/app"));
        assert_eq!(parse_remote_url("https://user@github.com/acme/app.git/"), gh("github.com", "acme/app"));
        assert_eq!(parse_remote_url("ssh://git@github.example.com:22/acme/app.git"), gh("github.example.com", "acme/app"));
        assert_eq!(parse_remote_url("/local/path/repo"), None);
    }

    #[test]
    fn replaces_stack_section() {
        let items = vec![("A".to_string(), 1), ("B".to_string(), 2)];
        let body = format!("Hello{}", stack_section(&items, 0));
        assert_eq!(strip_stack_section(&body), "Hello");
        assert!(stack_section(&items, 1).contains("#2 B ← this PR"));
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
    fn finds_stack_in_order() {
        let dir = std::env::temp_dir().join(format!("ai-auditor-stack-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let commit = |f: &str| {
            std::fs::write(dir.join(f), f).unwrap();
            sh(&dir, &["add", "-A"]);
            sh(&dir, &["commit", "-qm", f]);
        };
        sh(&dir, &["init", "-q", "-b", "main"]);
        commit("base");
        sh(&dir, &["checkout", "-qb", "one"]);
        commit("a");
        sh(&dir, &["checkout", "-qb", "two"]);
        commit("b");
        sh(&dir, &["checkout", "-qb", "three"]);
        commit("c");
        sh(&dir, &["checkout", "-qb", "side", "one"]);
        commit("d");
        sh(&dir, &["checkout", "-q", "two"]);

        let s = stack_info(dir.to_str().unwrap(), "main", None).unwrap();
        let names: Vec<_> = s.iter().map(|b| (b.name.as_str(), b.parent.as_str())).collect();
        assert_eq!(names, [("one", "main"), ("two", "one"), ("three", "two")]);
        assert!(s[1].current);
        assert!(s.iter().all(|b| b.ahead == 1));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
