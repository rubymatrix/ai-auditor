import type { Change, FileDiff, ReviewComment } from "../types";
import { filePath } from "../types";

interface Props {
  files: FileDiff[];
  changes: Change[];
  currentFile: number;
  viewed: Set<string>;
  comments: ReviewComment[];
  onSelectFile: (fileIndex: number) => void;
}

const STATUS_LETTER: Record<FileDiff["status"], string> = {
  added: "A",
  untracked: "U",
  deleted: "D",
  modified: "M",
  renamed: "R",
};

export function FileList({ files, changes, currentFile, viewed, comments, onSelectFile }: Props) {
  return (
    <div className="file-list">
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
