import { useEffect, useMemo, useRef } from "react";
import { escapeHtml } from "../highlight";
import { RULE_LABEL } from "../audit";
import type { AuditFlag, DiffLine, FileDiff, ReviewComment } from "../types";
import { filePath } from "../types";
import { InlineComments, type CommentActions } from "./InlineComments";

export type DiffRow =
  | { t: "hunk"; h: number }
  | { t: "line"; h: number; l: DiffLine };

export function buildDiffRows(file: FileDiff | null): DiffRow[] {
  if (!file) return [];
  const rows: DiffRow[] = [];
  file.hunks.forEach((hunk, h) => {
    rows.push({ t: "hunk", h });
    for (const l of hunk.lines) rows.push({ t: "line", h, l });
  });
  return rows;
}

interface Props {
  file: FileDiff | null;
  rows: DiffRow[];
  currentHunk: number;
  oldHl: string[] | null;
  newHl: string[] | null;
  comments: ReviewComment[];
  viewed: Set<string>;
  changeIdFor: (hunk: number) => string;
  selectedRows: [number, number] | null;
  onGutterClick: (row: number, shift: boolean) => void;
  onSelectHunk: (hunk: number) => void;
  onCommentHunk: (hunk: number) => void;
  onCommentFile: () => void;
  onToggleViewed: (id: string) => void;
  actions: CommentActions;
  flags: AuditFlag[];
  onDismissFlag: (id: string) => void;
  onFlagToComment: (f: AuditFlag) => void;
}

function FlagRows({ flags, onDismiss, onComment }: { flags: AuditFlag[]; onDismiss: (id: string) => void; onComment: (f: AuditFlag) => void }) {
  return (
    <div className="audit-flags" onMouseUp={(e) => e.stopPropagation()}>
      {flags.map((f) => (
        <div key={f.id} className="audit-flag" data-flag-id={f.id}>
          <span className="af-rule">⚑ {RULE_LABEL[f.rule]}</span>
          <span className="af-msg">{f.message}</span>
          <button className="ghost small" onClick={() => onComment(f)} title="Turn into a review comment you can edit">💬</button>
          <button className="ghost small" onClick={() => onDismiss(f.id)} title="Ignore this flag">Dismiss</button>
        </div>
      ))}
    </div>
  );
}

/** Row index a comment card renders under; -1 = top of the pane. */
function rowKeyForComment(c: ReviewComment, rows: DiffRow[], file: FileDiff): number {
  if (c.pane === "general") return -1;
  if (c.pane === "hunk") {
    const h = file.hunks.findIndex((x) => x.header === c.hunkHeader);
    if (h >= 0) {
      let last = -1;
      rows.forEach((r, i) => r.h === h && (last = i));
      return last;
    }
  }
  if (c.endLine == null) return -1;
  let idx = -1;
  rows.forEach((r, i) => {
    if (r.t !== "line") return;
    const n = c.side === "old" ? r.l.oldLine : r.l.newLine;
    if (n === c.endLine) idx = i;
  });
  return idx;
}

export function DiffPane(props: Props) {
  const { file, rows, currentHunk, oldHl, newHl, comments, viewed, selectedRows, actions } = props;
  const scrollRef = useRef<HTMLDivElement>(null);

  const byRow = useMemo(() => {
    const m = new Map<number, ReviewComment[]>();
    if (!file) return m;
    for (const c of comments) {
      const k = rowKeyForComment(c, rows, file);
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(c);
    }
    return m;
  }, [comments, rows, file]);

  const flagsByLine = useMemo(() => {
    const m = new Map<number, AuditFlag[]>();
    for (const f of props.flags) m.set(f.line, [...(m.get(f.line) ?? []), f]);
    return m;
  }, [props.flags]);

  const commentedRows = useMemo(() => {
    const s = new Set<number>();
    for (const c of comments) {
      if (c.startLine == null || c.pane === "general") continue;
      rows.forEach((r, i) => {
        if (r.t !== "line") return;
        const n = c.side === "old" ? r.l.oldLine : r.l.newLine;
        if (n != null && n >= c.startLine! && n <= (c.endLine ?? c.startLine!)) s.add(i);
      });
    }
    return s;
  }, [comments, rows]);

  useEffect(() => {
    const el = scrollRef.current?.querySelector<HTMLElement>(`[data-hunk-header="${currentHunk}"]`);
    const box = scrollRef.current;
    if (el && box) {
      box.scrollTo({ top: Math.max(0, el.offsetTop - 12), behavior: "smooth" });
    } else if (box) {
      box.scrollTo({ top: 0 });
    }
  }, [currentHunk, file]);

  if (!file) return <div className="pane-empty">No changes</div>;
  const path = filePath(file);

  const lineHtml = (l: DiffLine) => {
    const src = l.kind === "-" ? oldHl?.[l.oldLine! - 1] : newHl?.[l.newLine! - 1];
    return src ?? escapeHtml(l.text);
  };

  return (
    <div className="pane diff-pane">
      <div className="pane-title">
        <span className={`status-badge s-${file.status}`}>{file.status}</span>
        <span className="path" title={path}>
          {file.status === "renamed" && file.oldPath ? `${file.oldPath} → ` : ""}
          {path}
        </span>
        <button className="ghost small" onClick={props.onCommentFile} title="Comment on the whole file">
          💬 File
        </button>
      </div>
      <div className="pane-scroll code" ref={scrollRef} data-pane="diff">
        {byRow.get(-1) && <InlineComments comments={byRow.get(-1)!} actions={actions} />}
        {file.binary && <div className="pane-note">Binary file — no textual diff.</div>}
        {!file.binary && file.hunks.length === 0 && (
          <div className="pane-note">
            {file.status === "renamed" ? "Renamed without content changes." : "No content changes (mode change or empty file)."}
          </div>
        )}
        {rows.map((r, i) => {
          if (r.t === "hunk") {
            const id = props.changeIdFor(r.h);
            const isViewed = viewed.has(id);
            return (
              <div
                key={i}
                data-row={i}
                data-hunk-header={r.h}
                className={`hunk-header ${r.h === currentHunk ? "current" : ""}`}
                onClick={() => props.onSelectHunk(r.h)}
              >
                <span className="hh-text">{file.hunks[r.h].header}</span>
                <span className="hh-actions" onMouseDown={(e) => e.stopPropagation()}>
                  <button
                    className="ghost small"
                    onClick={(e) => {
                      e.stopPropagation();
                      props.onCommentHunk(r.h);
                    }}
                  >
                    💬 Change
                  </button>
                  <button
                    className={`ghost small ${isViewed ? "on" : ""}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      props.onToggleViewed(id);
                    }}
                  >
                    {isViewed ? "✓ Viewed" : "Mark viewed"}
                  </button>
                </span>
              </div>
            );
          }
          const l = r.l;
          const cls =
            l.kind === "+" ? "add" : l.kind === "-" ? "del" : l.kind === "\\" ? "nonl" : "ctx";
          const sel = selectedRows && i >= selectedRows[0] && i <= selectedRows[1];
          const rowComments = byRow.get(i);
          return (
            <div key={i}>
              <div
                data-row={i}
                className={`line ${cls} ${r.h === currentHunk ? "in-current" : ""} ${sel ? "selected" : ""} ${commentedRows.has(i) ? "commented" : ""}`}
              >
                <span className="gutter" onMouseDown={(e) => { e.preventDefault(); props.onGutterClick(i, e.shiftKey); }}>
                  <span className="ln">{l.oldLine ?? ""}</span>
                  <span className="ln">{l.newLine ?? ""}</span>
                </span>
                <span className="sign">{l.kind === "\\" ? "" : l.kind}</span>
                {l.kind === "\\" ? (
                  <span className="text">\ No newline at end of file</span>
                ) : (
                  <span className="text" dangerouslySetInnerHTML={{ __html: lineHtml(l) || " " }} />
                )}
              </div>
              {l.kind === "+" && l.newLine != null && flagsByLine.get(l.newLine) && (
                <FlagRows flags={flagsByLine.get(l.newLine)!} onDismiss={props.onDismissFlag} onComment={props.onFlagToComment} />
              )}
              {rowComments && <InlineComments comments={rowComments} actions={actions} />}
            </div>
          );
        })}
      </div>
    </div>
  );
}
