export type DiffSpec =
  | { kind: "working" }
  | { kind: "staged" }
  | { kind: "commit"; sha: string }
  | { kind: "range"; from: string; to: string };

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
}

export function filePath(f: FileDiff): string {
  return (f.newPath ?? f.oldPath)!;
}
