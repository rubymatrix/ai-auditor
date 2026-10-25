import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CommentAnchor } from "../types";

interface Props {
  anchor: CommentAnchor;
  pos: { x: number; y: number };
  initial?: string;
  onSave: (body: string) => void;
  onCancel: () => void;
}

function describe(a: CommentAnchor): string {
  if (a.pane === "general") return a.file ? `${a.file} · whole file` : "General note";
  if (a.pane === "hunk") return `${a.file} · ${a.hunkHeader ?? "change"}`;
  const r = a.endLine && a.endLine !== a.startLine ? `${a.startLine}–${a.endLine}` : `${a.startLine}`;
  return `${a.file}:${r}${a.side === "old" ? " (old)" : ""}`;
}

export function Composer({ anchor, pos, initial = "", onSave, onCancel }: Props) {
  const [body, setBody] = useState(initial);
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState(pos);

  // Keep the popover on screen.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPlace({
      x: Math.max(8, Math.min(pos.x, window.innerWidth - r.width - 8)),
      y: pos.y + r.height > window.innerHeight - 8 ? Math.max(8, pos.y - r.height - 28) : pos.y,
    });
  }, [pos]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const save = () => body.trim() && onSave(body.trim());
  const preview = anchor.selectedText || anchor.codeLines.slice(0, 6).join("\n");

  return (
    <div className="composer" ref={ref} style={{ left: place.x, top: place.y }} onMouseUp={(e) => e.stopPropagation()}>
      <div className="composer-loc">{describe(anchor)}</div>
      {preview && <pre className="composer-quote">{preview}</pre>}
      <textarea
        autoFocus
        value={body}
        placeholder="What should Claude change here?"
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            save();
          }
        }}
      />
      <div className="composer-actions">
        <span className="muted small">⌘/Ctrl + Enter to save · Esc to cancel</span>
        <span className="spacer" />
        <button className="ghost" onClick={onCancel}>Cancel</button>
        <button className="primary" onClick={save} disabled={!body.trim()}>
          {initial ? "Update" : "Comment"}
        </button>
      </div>
    </div>
  );
}
