import { useEffect, useMemo, useRef } from "react";
import type { FileContent, FileDiff, ReviewComment, Side } from "../types";
import { InlineComments, type CommentActions } from "./InlineComments";

interface Props {
  file: FileDiff | null;
  side: Side;
  content: FileContent | null;
  hl: string[] | null;
  currentHunk: number;
  comments: ReviewComment[];
  selectedRows: [number, number] | null;
  onGutterClick: (line: number, shift: boolean) => void;
  actions: CommentActions;
}

export function FilePane({ file, side, content, hl, currentHunk, comments, selectedRows, onGutterClick, actions }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);

  // Changed-line markers for the side being shown.
  const { changed, deletedAfter } = useMemo(() => {
    const changed = new Set<number>();
    const deletedAfter = new Map<number, number>();
    if (!file) return { changed, deletedAfter };
    for (const h of file.hunks) {
      if (side === "old") {
        for (const l of h.lines) if (l.kind === "-" && l.oldLine) changed.add(l.oldLine);
        continue;
      }
      let prev = h.newCount === 0 ? h.newStart : h.newStart - 1;
      for (const l of h.lines) {
        if (l.kind === "+" && l.newLine) changed.add(l.newLine);
        if (l.newLine) prev = l.newLine;
        if (l.kind === "-") deletedAfter.set(prev, (deletedAfter.get(prev) ?? 0) + 1);
      }
    }
    return { changed, deletedAfter };
  }, [file, side]);

  // Line range of the current change on this side.
  const range = useMemo((): [number, number, number] | null => {
    const h = file?.hunks[currentHunk];
    if (!h) return null;
    const start = side === "old" ? h.oldStart : h.newStart;
    const count = side === "old" ? h.oldCount : h.newCount;
    // Focus line: first actual change in the hunk, not the leading context.
    let focus = start;
    let prev = h.newCount === 0 ? h.newStart : h.newStart - 1;
    for (const l of h.lines) {
      if (side === "old" && l.kind === "-") { focus = l.oldLine!; break; }
      if (side === "new" && l.kind === "+") { focus = l.newLine!; break; }
      if (side === "new" && l.kind === "-") { focus = Math.max(1, prev); break; }
      if (l.newLine) prev = l.newLine;
    }
    return [start, Math.max(start, start + count - 1), focus];
  }, [file, currentHunk, side]);

  const byLine = useMemo(() => {
    const m = new Map<number, ReviewComment[]>();
    for (const c of comments) {
      if (c.side !== side || c.endLine == null || c.pane === "general") continue;
      if (!m.has(c.endLine)) m.set(c.endLine, []);
      m.get(c.endLine)!.push(c);
    }
    return m;
  }, [comments, side]);

  const commented = useMemo(() => {
    const s = new Set<number>();
    for (const c of comments) {
      if (c.side !== side || c.startLine == null || c.pane === "general") continue;
      for (let n = c.startLine; n <= (c.endLine ?? c.startLine); n++) s.add(n);
    }
    return s;
  }, [comments, side]);

  // Keep the current change in view as the user steps through.
  useEffect(() => {
    const box = scrollRef.current;
    if (!box) return;
    if (!range) {
      box.scrollTo({ top: 0 });
      return;
    }
    const el = box.querySelector<HTMLElement>(`[data-row="${range[2]}"]`);
    if (el) box.scrollTo({ top: Math.max(0, el.offsetTop - box.clientHeight / 3), behavior: "smooth" });
  }, [range, hl]);

  if (!file) return <div className="pane-empty">Nothing selected</div>;

  return (
    <div className="pane file-pane">
      <div className="pane-title">
        <span className="muted">{side === "old" ? "Before (deleted file)" : "Full file"}</span>
        {range && (
          <span className="muted small">
            · lines {range[0]}–{range[1]}
          </span>
        )}
      </div>
      <div className="pane-scroll code" ref={scrollRef} data-pane="file">
        {!content && <div className="pane-note">Loading…</div>}
        {content && !content.exists && <div className="pane-note">File does not exist on this side.</div>}
        {content?.binary && <div className="pane-note">Binary file.</div>}
        {content?.tooLarge && <div className="pane-note">File too large to display.</div>}
        {hl?.map((html, i) => {
          const n = i + 1;
          const inRange = range && n >= range[0] && n <= range[1];
          const sel = selectedRows && n >= selectedRows[0] && n <= selectedRows[1];
          const dels = deletedAfter.get(n);
          const lineComments = byLine.get(n);
          return (
            <div key={n}>
              {n === 1 && deletedAfter.get(0) && <div className="del-marker" title={`${deletedAfter.get(0)} line(s) removed`} />}
              <div
                data-row={n}
                className={`line ${changed.has(n) ? (side === "old" ? "del" : "add") : "ctx"} ${inRange ? "in-current" : ""} ${sel ? "selected" : ""} ${commented.has(n) ? "commented" : ""}`}
              >
                <span className="gutter" onMouseDown={(e) => { e.preventDefault(); onGutterClick(n, e.shiftKey); }}>
                  <span className="ln">{n}</span>
                </span>
                <span className="text" dangerouslySetInnerHTML={{ __html: html || " " }} />
              </div>
              {dels && <div className="del-marker" title={`${dels} line(s) removed here`} />}
              {lineComments && <InlineComments comments={lineComments} actions={actions} />}
            </div>
          );
        })}
      </div>
    </div>
  );
}
