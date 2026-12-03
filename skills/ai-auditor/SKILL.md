---
name: ai-auditor
description: Open the current worktree in the AI Auditor desktop app so the user can review the changes, read the comment-audit flags, and stage or submit the pull request (or PR stack). Use when the user says "audit this", "open in AI Auditor", "stage the PR", "review this in the auditor", or when a task in a worktree is done and they want to review it before it goes up.
---

# Hand work to AI Auditor

AI Auditor is a desktop app for reviewing a branch before it becomes a PR. You open it with the `ai-auditor` command and pass it what you know about the work. The user does the review and clicks the submit button. Never push or create the PR yourself as part of this skill.

## 1. Check the command exists

```bash
command -v ai-auditor
```

If it's missing, tell the user to open AI Auditor and click **Install CLI + skill** in the status bar (it installs to `~/.local/bin`). Then stop.

## 2. Pick the mode

- Find the base branch the work will merge into. Use what the user said. Otherwise use `git rev-parse --abbrev-ref origin/HEAD` (for example `origin/main`). If there's an `upstream` remote, prefer `upstream/HEAD`.
- One branch of work: `--pr=<base>`.
- Several local branches that build on each other (a stack): `--stack=<base>`. The app finds the branches itself.
- Only uncommitted changes and no plan to open a PR: no mode flag.

## 3. Write the PR text

Only for `--pr` or `--stack`, and only for the checked-out branch.

- Title: 70 characters or less, says what changes, imperative ("Add retry to token refresh").
- Description in Markdown, plain simple English: a short **Summary** of what and why, then **Changes** as bullets, then **Testing** with what you ran and what you didn't.
- Write only what you know from this session and the diff. Don't invent test results.
- Never include secrets, tokens, or internal URLs that aren't already in the repo.

## 4. Add notes for the reviewer (optional)

Use `--note` for things the user should look at closely: risky changes, guesses you made, or things you couldn't test. Each `--note` becomes its own review comment, so keep each one to one point.

## 5. Run it

Pass the description on stdin so quotes and newlines survive:

```bash
ai-auditor "$(git rev-parse --show-toplevel)" --pr=origin/main \
  --title "Add retry to token refresh" \
  --note "The retry delay is a guess (200ms). Check it against the API's rate limits." \
  --body-file - <<'EOF'
## Summary
Token refresh failed when the token expired mid-request. It now retries once.

## Changes
- Retry the request once after a 401 with a fresh token
- Add a test for the expired-token path

## Testing
- `npm test` passes
- Not tested against the real API
EOF
```

If the app is already open, it switches to this worktree. Tell the user it's open, which mode you used, and that they can edit everything in the PR panel before submitting.
