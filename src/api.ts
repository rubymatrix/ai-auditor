import { invoke } from "@tauri-apps/api/core";
import type { CommitInfo, DiffSpec, FileContent, FileDiff, RepoInfo, ReviewState, Side } from "./types";

export const api = {
  openRepo: (path: string) => invoke<RepoInfo>("open_repo", { path }),
  initialRepo: () => invoke<string | null>("initial_repo"),
  listCommits: (root: string, limit = 100) => invoke<CommitInfo[]>("list_commits", { root, limit }),
  getDiff: (root: string, spec: DiffSpec) => invoke<FileDiff[]>("get_diff", { root, spec }),
  readFile: (root: string, spec: DiffSpec, side: Side, path: string) =>
    invoke<FileContent>("read_file", { root, spec, side, path }),
  loadReview: (root: string) => invoke<ReviewState | null>("load_review", { root }),
  saveReview: (root: string, review: ReviewState) => invoke<void>("save_review", { root, review }),
  claudeStatus: () => invoke<string | null>("claude_status"),
  runClaude: (root: string, prompt: string, permissionMode: string) =>
    invoke<void>("run_claude", { root, prompt, permissionMode }),
  cancelClaude: () => invoke<void>("cancel_claude"),
  openClaudeTerminal: (root: string, prompt: string) =>
    invoke<string>("open_claude_terminal", { root, prompt }),
};

export function specLabel(spec: DiffSpec): string {
  switch (spec.kind) {
    case "working":
      return "uncommitted changes (HEAD vs working tree, including untracked files)";
    case "staged":
      return "staged changes (HEAD vs index)";
    case "commit":
      return `commit ${spec.sha.slice(0, 10)}`;
    case "range":
      return `${spec.from} vs ${spec.to || "working tree"}`;
  }
}
