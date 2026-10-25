import type { ReviewComment } from "../types";

export interface CommentActions {
  edit: (c: ReviewComment) => void;
  remove: (id: string) => void;
  setStatus: (id: string, status: ReviewComment["status"]) => void;
}

export function InlineComments({ comments, actions }: { comments: ReviewComment[]; actions: CommentActions }) {
  return (
    <div className="inline-comments" onMouseUp={(e) => e.stopPropagation()}>
      {comments.map((c) => (
        <div key={c.id} className={`inline-comment st-${c.status}`} data-comment-id={c.id}>
          <div className="ic-head">
            <span className="ic-loc">
              {c.startLine != null
                ? `L${c.startLine}${c.endLine && c.endLine !== c.startLine ? `–${c.endLine}` : ""}`
                : c.pane === "hunk"
                  ? "change"
                  : "file"}
              {c.side === "old" ? " (old)" : ""}
            </span>
            <span className={`ic-status st-${c.status}`}>{c.status}</span>
            <span className="spacer" />
            <button className="ghost small" onClick={() => actions.edit(c)}>Edit</button>
            {c.status !== "resolved" ? (
              <button className="ghost small" onClick={() => actions.setStatus(c.id, "resolved")}>Resolve</button>
            ) : (
              <button className="ghost small" onClick={() => actions.setStatus(c.id, "open")}>Reopen</button>
            )}
            <button className="ghost small danger" onClick={() => actions.remove(c.id)}>Delete</button>
          </div>
          {c.selectedText && <div className="ic-quote">{c.selectedText}</div>}
          <div className="ic-body">{c.body}</div>
        </div>
      ))}
    </div>
  );
}
