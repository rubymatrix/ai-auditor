# AI Auditor

A desktop app for reviewing git changes before they go up. Step through every change, comment on any code, send the review to Claude Code to fix, then open the pull request. Built with Tauri 2 and React.

![AI Auditor reviewing a pull request: commits and files, the diff with a comment-audit flag, the full file, and the review panel](docs/screenshot.png)

## Features

- **Step through changes.** Each hunk is one stop. The diff is on the left, and the full file on the right scrolls to the current change.
- **Pick what to review.** Uncommitted changes, staged only, a pull request, a PR stack, a single commit, or any two refs.
- **Comment anywhere.** Select code, click a line number, or comment on a whole hunk or file. Each comment keeps its file, lines and surrounding code.
- **Send to Claude Code.** Preview the generated prompt, then run `claude` in the app, open it in a terminal, or copy the prompt.
- **Open the PR.** Write the title and description, pick reviewers and labels, then push and create the pull request with `gh`. An open PR gets updated instead.
- **PR stacks.** Review a line of branches that build on each other, one branch at a time, and submit one PR per branch.
- **Comment audit.** Flags code comments that state the obvious or aren't in plain English. The rules are heuristics in [src/audit.ts](src/audit.ts).

Review state is saved in `.git/ai-auditor/review.json`, so it never shows up as a change.

## Requirements

- [Node.js](https://nodejs.org) 22.6 or newer and [Rust](https://rustup.rs), plus the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS
- `git` on your PATH
- Optional: the GitHub CLI (`gh`, signed in) to create PRs, and the `claude` CLI for the Claude features

## Run

```bash
npm install
```

```bash
npm run tauri dev
```

To build the app bundle:

```bash
npm run tauri build
```

## Command line

Click **Install CLI + skill** in the status bar. It puts the `ai-auditor` command in `~/.local/bin` and a Claude Code skill in `~/.claude/skills/ai-auditor`.

```bash
ai-auditor /path/to/repo --pr=origin/main --title "Add retry to token refresh" --note "Check the retry delay"
```

- `--pr[=base]` or `--stack[=trunk]` picks the mode.
- `--title`, `--body` and `--body-file` fill in the PR text. Each `--note` becomes a review comment.
- If the app is already open, it switches to that worktree.
- Run `ai-auditor --help` for the full list.

With the skill installed, you can ask Claude Code to "open this in AI Auditor". It writes the PR text and opens the app. You review and submit. See [skills/ai-auditor/SKILL.md](skills/ai-auditor/SKILL.md).

## Keyboard

| Key | Action |
| --- | --- |
| `j` / `k` | next / previous change |
| `J` / `K` | next / previous file |
| `space` | mark viewed and go to next |
| `v` | toggle viewed |
| `c` | comment on current change |
| `u` | toggle untracked files |
| `r` | refresh |
| `⌘/Ctrl + Enter` | send open comments to Claude |

## Tests

End-to-end tests drive the real app through a test driver that is only compiled with the `test-driver` Cargo feature. They open an app window, and never push or create PRs.

```bash
npm run test:e2e:build
```

```bash
npm run test:e2e
```

## License

[GPL-3.0](LICENSE)
