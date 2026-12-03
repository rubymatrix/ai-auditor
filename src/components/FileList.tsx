import { useState } from "react";
import type { AuditFlag, Change, CommitInfo, FileDiff, ReviewComment } from "../types";
import { filePath } from "../types";

interface Props {
  files: FileDiff[];
  changes: Change[];
  currentFile: number;
  viewed: Set<string>;
  comments: ReviewComment[];
  onSelectFile: (fileIndex: number) => void;
  /** Commits in the pull request, newest first (PR mode only). */
  prCommits?: CommitInfo[];
  onOpenCommit?: (sha: string) => void;
  flags: AuditFlag[];
}

const STATUS_LETTER: Record<FileDiff["status"], string> = {
  added: "A",
  untracked: "U",
  deleted: "D",
  modified: "M",
  renamed: "R",
};

export function FileList({ files, changes, currentFile, viewed, comments, onSelectFile, prCommits, onOpenCommit, flags }: Props) {
  const [showCommits, setShowCommits] = useState(true);
  return (
    <div className="file-list">
      {prCommits && (
        <div className={`pr-commits ${showCommits ? "open" : ""}`}>
          <div className="pane-title clickable" onClick={() => setShowCommits((v) => !v)}>
            <span>{showCommits ? "▾" : "▸"} Commits</span>
            <span className="muted small">{prCommits.length}</span>
          </div>
          {showCommits && (
            <div className="pane-scroll">
              {prCommits.length === 0 && <div className="pane-note small">No commits ahead of the base.</div>}
              {prCommits.map((c) => (
                <div
                  key={c.sha}
                  className="commit-item"
                  onClick={() => onOpenCommit?.(c.sha)}
                  title={`${c.subject}\n${c.author} · ${c.when}\nClick to review just this commit`}
                >
                  <span className="sha">{c.short}</span>
                  <span className="subject">{c.subject}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="pane-title">
        <span>Files</span>
        <span className="muted small">{files.length}</span>
      </div>
      <div className="pane-scroll">
        {files.map((f, i) => {
          const path = filePath(f);
          const fc = changes.filter((c) => c.fileIndex === i);
          const done = fc.filter((c) => viewed.has(c.id)).length;
          const nComments = comments.filter((c) => c.file === path && c.status !== "resolved").length;
          const nFlags = flags.filter((x) => x.file === path).length;
          const slash = path.lastIndexOf("/");
          return (
            <div
              key={path}
              className={`file-item ${i === currentFile ? "active" : ""} ${done === fc.length ? "done" : ""}`}
              onClick={() => onSelectFile(i)}
              title={path}
            >
              <span className={`st st-${f.status}`}>{STATUS_LETTER[f.status]}</span>
              <span className="fname">
                <span className="base">{path.slice(slash + 1)}</span>
                {slash > 0 && <span className="dir">{path.slice(0, slash)}</span>}
              </span>
              {nComments > 0 && <span className="pill">💬{nComments}</span>}
              {nFlags > 0 && <span className="pill flag" title="Comment-audit flags">⚑{nFlags}</span>}
              <span className="count">
                {done}/{fc.length}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
