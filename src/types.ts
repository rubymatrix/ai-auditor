export type DiffSpec =
  | { kind: "working" }
  | { kind: "staged" }
  | { kind: "commit"; sha: string }
  | { kind: "range"; from: string; to: string }
  | { kind: "pr"; base: string; worktree: boolean }
  /** One branch of a stack: `trunk` is the stack's base ref, `parent` the branch below `head`. */
  | { kind: "stack"; trunk: string; parent: string; head: string };

export interface PrInfo {
  remoteBranches: string[];
  defaultBase: string | null;
}

export interface PrSummary {
  mergeBase: string;
  ahead: number;
  behind: number;
  commits: CommitInfo[];
}

export interface RepoInfo {
  root: string;
  name: string;
  branch: string;
  head: string | null;
}

export interface CommitInfo {
  sha: string;
  short: string;
  subject: string;
  author: string;
  when: string;
}

export interface DiffLine {
  kind: " " | "+" | "-" | "\\";
  text: string;
  oldLine: number | null;
  newLine: number | null;
}

export interface Hunk {
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: DiffLine[];
}

export interface FileDiff {
  oldPath: string | null;
  newPath: string | null;
  status: "added" | "deleted" | "modified" | "renamed" | "untracked";
  binary: boolean;
  hunks: Hunk[];
}

export interface FileContent {
  exists: boolean;
  binary: boolean;
  tooLarge: boolean;
  text: string;
}

/** One stop in the step-through: a hunk, or a whole file when it has no hunks. */
export interface Change {
  id: string;
  fileIndex: number;
  hunkIndex: number; // -1 => file-level change (binary, rename-only, empty)
}

export type Side = "old" | "new";

export interface CommentAnchor {
  file: string;
  /** Where the comment was made from. */
  pane: "diff" | "file" | "hunk" | "general";
  side: Side;
  startLine: number | null;
  endLine: number | null;
  oldRange: [number, number] | null;
  newRange: [number, number] | null;
  hunkHeader: string | null;
  /** The exact text the reviewer highlighted, if any. */
  selectedText: string;
  /** Lines covered by the anchor. Diff-pane anchors keep their +/-/space prefix. */
  codeLines: string[];
  contextBefore: string[];
  contextAfter: string[];
}

export interface ReviewComment extends CommentAnchor {
  id: string;
  body: string;
  createdAt: string;
  status: "open" | "sent" | "resolved";
  sentAt?: string;
  specLabel: string;
}

export interface ReviewState {
  version: 1;
  comments: ReviewComment[];
  viewed: string[];
  /** Staged PR text, keyed by branch name. */
  prDrafts?: Record<string, PrDraft>;
  prTarget?: PrTarget;
  /** Audit flags the reviewer dismissed, by AuditFlag.id. */
  dismissedFlags?: string[];
}

export interface PrDraft {
  title: string;
  body: string;
  draft: boolean;
  reviewers: string;
  labels: string;
}

export interface PrTarget {
  targetRepo: string;
  headRemote: string;
  /** Branch in the target repo the PR (or the bottom of a stack) merges into. */
  base: string;
  force: boolean;
}

export interface Remote {
  name: string;
  url: string;
  slug: string | null;
  host: string | null;
}

export interface ExistingPr {
  number: number;
  url: string;
  state: string;
  title: string;
  isDraft: boolean;
  baseRefName: string;
}

export interface PrContext {
  branch: string | null;
  remotes: Remote[];
  ghPath: string | null;
}

export interface StackBranch {
  name: string;
  parent: string;
  ahead: number;
  upstream: string | null;
  unpushed: number | null;
  current: boolean;
  existing: ExistingPr | null;
}

export interface PrResult {
  branch: string;
  url: string | null;
  number: number | null;
  action: string;
  error: string | null;
}

export interface LaunchRequest {
  repo: string | null;
  pr: string | null;
  stack: string | null;
  title: string | null;
  body: string | null;
  notes: string[];
  panel: "pr" | "review" | null;
  warnings: string[];
}

export interface Worktree {
  path: string;
  branch: string | null;
  head: string | null;
  current: boolean;
}

export interface AuditFlag {
  id: string;
  rule: "over-commented" | "restates-code" | "plain-english";
  file: string;
  line: number;
  comment: string;
  message: string;
}

export function filePath(f: FileDiff): string {
  return (f.newPath ?? f.oldPath)!;
}
