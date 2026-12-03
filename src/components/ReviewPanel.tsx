import { COMMENT_RULES, RULE_LABEL } from "../audit";
import type { AuditFlag, ReviewComment } from "../types";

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
  flags: AuditFlag[];
  onJumpFlag: (f: AuditFlag) => void;
  onDismissFlag: (id: string) => void;
  onResetFlags: () => void;
  dismissedCount: number;
}

const GROUPS: { status: ReviewComment["status"]; title: string }[] = [
  { status: "open", title: "Open" },
  { status: "sent", title: "Sent to Claude" },
  { status: "resolved", title: "Resolved" },
];

export function ReviewPanel(p: Props) {
  const open = p.comments.filter((c) => c.status === "open").length;
  const toSend = open + p.flags.length;
  return (
    <aside className="review-panel">
      <div className="pane-title">
        <span>Review comments</span>
        <span className="spacer" />
        <button className="ghost small" onClick={p.onAddGeneral}>+ General note</button>
        <button className="ghost small" onClick={p.onClose}>✕</button>
      </div>
      <div className="pane-scroll">
        <section className="audit-section">
          <h4 title={COMMENT_RULES.join("\n")}>
            Comment audit <span className="muted">({p.flags.length})</span>
            {p.dismissedCount > 0 && (
              <button className="ghost small" onClick={p.onResetFlags} title="Show dismissed flags again">
                Restore {p.dismissedCount}
              </button>
            )}
          </h4>
          {p.flags.length === 0 && <div className="pane-note small">Added comments follow the comment rules.</div>}
          {p.flags.map((f) => (
            <div key={f.id} className="rp-item flag">
              <div className="rp-loc" onClick={() => p.onJumpFlag(f)}>
                {f.file}
                <span className="muted">:{f.line}</span> · {RULE_LABEL[f.rule]}
              </div>
              {f.comment && <div className="rp-quote">{f.comment}</div>}
              <div className="rp-body">{f.message}</div>
              <div className="rp-actions">
                <button className="ghost small" onClick={() => p.onDismissFlag(f.id)}>Dismiss</button>
              </div>
            </div>
          ))}
        </section>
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
        <button className="primary wide" disabled={!toSend} onClick={p.onSend}>
          Send {toSend} item{toSend === 1 ? "" : "s"} to Claude Code
        </button>
      </div>
    </aside>
  );
}
