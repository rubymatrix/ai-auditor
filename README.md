# AI Auditor

Desktop diff reviewer (Tauri 2 + React). Open a git repository, step through every change, comment on any code, and send the whole review to Claude Code to fix.

![AI Auditor: diff with inline review comments on the left, full file scrolled to the current change on the right](docs/screenshot.png)

## Features

- **Step through changes** — every hunk (and binary/rename-only file) is one stop. Diff on the left; the full file on the right scrolls to and highlights the current change.
- **What to review** — uncommitted changes (incl. untracked files), staged only, a single commit, or any two refs.
- **Comment anywhere** — select code in either pane and click **💬 Comment**, click a line number (shift-click for a range), use **💬 Change** on a hunk, **💬 File** for a whole file, or a general note from the review panel.
- **Context is captured** — each comment stores file, line range, side (before/after), hunk header, the exact selected text, the commented lines, and surrounding context.
- **Send to Claude Code** — preview/edit the generated prompt, then:
  - **Run Claude here** — runs `claude -p` in the repo and streams output; the diff refreshes when it finishes.
  - **Open in terminal** — starts an interactive `claude` session seeded with the prompt.
  - **Copy prompt** — paste it anywhere.
- Review state lives in `.git/ai-auditor/review.json`, so it is per-repo and never shows up as a change.

## Keyboard

| Key | Action |
| --- | --- |
| `j` / `k` (or `n`/`p`, `]`/`[`) | next / previous change |
| `J` / `K` | next / previous file |
| `space` | mark viewed and go to next |
| `v` | toggle viewed |
| `c` | comment on current change |
| `r` | refresh |
| `⌘/Ctrl + Enter` | send open comments to Claude |

## Run

```bash
npm install
npm run tauri dev
```

Open a repo directly: `ai-auditor /path/to/repo` or `AI_AUDITOR_REPO=/path/to/repo npm run tauri dev`.

## Build

```bash
npm run tauri build
```

Requires `git` on PATH. The Claude features need the `claude` CLI (found via your login shell PATH, `~/.local/bin`, Homebrew, or npm global).
