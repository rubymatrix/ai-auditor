import type { ReviewComment } from "../types";

interface Props {
  comments: ReviewComment[];
  onJump: (c: ReviewComment) => void;
  onEdit: (c: ReviewComment) => void;
  onRemove: (id: string) => void;
  onSetStatus: (id: string, s: ReviewComment["status"]) => void;
  onAddGeneral: () => void;
  onSend: () => void;
  onClearResolved: () => void;
  onClose: () => void;
}

const GROUPS: { status: ReviewComment["status"]; title: string }[] = [
  { status: "open", title: "Open" },
  { status: "sent", title: "Sent to Claude" },
  { status: "resolved", title: "Resolved" },
];

export function ReviewPanel(p: Props) {
  const open = p.comments.filter((c) => c.status === "open").length;
  return (
    <aside className="review-panel">
      <div className="pane-title">
        <span>Review comments</span>
        <span className="spacer" />
        <button className="ghost small" onClick={p.onAddGeneral}>+ General note</button>
        <button className="ghost small" onClick={p.onClose}>✕</button>
      </div>
      <div className="pane-scroll">
        {p.comments.length === 0 && (
          <div className="pane-note">
            No comments yet. Select code in either pane, or click a line number (shift-click for a range), then add a
            comment.
          </div>
        )}
        {GROUPS.map(({ status, title }) => {
          const list = p.comments.filter((c) => c.status === status);
          if (!list.length) return null;
          return (
            <section key={status}>
              <h4>
                {title} <span className="muted">({list.length})</span>
                {status === "resolved" && (
                  <button className="ghost small" onClick={p.onClearResolved}>Clear</button>
                )}
              </h4>
              {list.map((c) => (
                <div key={c.id} className={`rp-item st-${c.status}`}>
                  <div className="rp-loc" onClick={() => p.onJump(c)}>
                    {c.file || "General"}
                    {c.startLine != null && (
                      <span className="muted">
                        :{c.startLine}
                        {c.endLine && c.endLine !== c.startLine ? `-${c.endLine}` : ""}
                      </span>
                    )}
                  </div>
                  <div className="rp-body">{c.body}</div>
                  <div className="rp-actions">
                    <button className="ghost small" onClick={() => p.onEdit(c)}>Edit</button>
                    {c.status === "resolved" ? (
                      <button className="ghost small" onClick={() => p.onSetStatus(c.id, "open")}>Reopen</button>
                    ) : (
                      <button className="ghost small" onClick={() => p.onSetStatus(c.id, "resolved")}>Resolve</button>
                    )}
                    {c.status === "sent" && (
                      <button className="ghost small" onClick={() => p.onSetStatus(c.id, "open")}>Re-queue</button>
                    )}
                    <button className="ghost small danger" onClick={() => p.onRemove(c.id)}>Delete</button>
                  </div>
                </div>
              ))}
            </section>
          );
        })}
      </div>
      <div className="rp-footer">
        <button className="primary wide" disabled={!open} onClick={p.onSend}>
          Send {open} comment{open === 1 ? "" : "s"} to Claude Code
        </button>
      </div>
    </aside>
  );
}
