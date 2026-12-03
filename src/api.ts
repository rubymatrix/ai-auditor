import { invoke } from "@tauri-apps/api/core";
import type {
  CommitInfo,
  DiffSpec,
  FileContent,
  FileDiff,
  LaunchRequest,
  PrContext,
  PrInfo,
  PrResult,
  PrSummary,
  RepoInfo,
  ReviewState,
  Side,
  StackBranch,
  Worktree,
} from "./types";

export interface SubmitPrs {
  targetRepo: string;
  headRemote: string;
  trunk: string;
  force: boolean;
  items: { branch: string; title: string; body: string; draft: boolean; reviewers: string[]; labels: string[] }[];
}

export const api = {
  openRepo: (path: string) => invoke<RepoInfo>("open_repo", { path }),
  takeLaunchRequests: () => invoke<LaunchRequest[]>("take_launch_requests"),
  listWorktrees: (root: string) => invoke<Worktree[]>("list_worktrees", { root }),
  installCli: () => invoke<{ path: string; onPath: boolean }>("install_cli"),
  installSkill: () => invoke<{ path: string }>("install_skill"),
  listCommits: (root: string, limit = 100) => invoke<CommitInfo[]>("list_commits", { root, limit }),
  getDiff: (root: string, spec: DiffSpec, includeUntracked: boolean) =>
    invoke<FileDiff[]>("get_diff", { root, spec, includeUntracked }),
  prInfo: (root: string) => invoke<PrInfo>("pr_info", { root }),
  prSummary: (root: string, base: string, head?: string) =>
    invoke<PrSummary>("pr_summary", { root, base, head: head ?? null }),
  fetchBase: (root: string, base: string) => invoke<string>("fetch_base", { root, base }),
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
  prContext: (root: string) => invoke<PrContext>("pr_context", { root }),
  stackInfo: (root: string, trunk: string, targetRepo: string | null) =>
    invoke<StackBranch[]>("stack_info", { root, trunk, targetRepo }),
  submitPrs: (root: string, req: SubmitPrs) => invoke<PrResult[]>("submit_prs", { root, req }),
};

/** Untracked files only exist when the new side of the comparison is the working tree. */
export function specHasWorktree(spec: DiffSpec): boolean {
  return (
    spec.kind === "working" ||
    (spec.kind === "range" && !spec.to.trim()) ||
    (spec.kind === "pr" && spec.worktree)
  );
}

export function specLabel(spec: DiffSpec, includeUntracked = true): string {
  const untracked = specHasWorktree(spec)
    ? includeUntracked
      ? ", including untracked files"
      : ", excluding untracked files"
    : "";
  switch (spec.kind) {
    case "working":
      return `uncommitted changes (HEAD vs working tree${untracked})`;
    case "staged":
      return "staged changes (HEAD vs index)";
    case "commit":
      return `commit ${spec.sha.slice(0, 10)}`;
    case "range":
      return `${spec.from} vs ${spec.to || "working tree"}${untracked ? ` (${untracked.slice(2)})` : ""}`;
    case "pr":
      return `the pull request into ${spec.base} (everything on this branch since it diverged from ${spec.base}${
        spec.worktree ? `, plus uncommitted changes${untracked}` : ""
      })`;
    case "stack":
      return `stack branch ${spec.head} (changes since it left ${spec.parent})`;
  }
}
