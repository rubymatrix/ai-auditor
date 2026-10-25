import { useState } from "react";

export type SendMode = "copy" | "terminal" | "headless";

interface Props {
  prompt: string;
  count: number;
  claudePath: string | null;
  busy: boolean;
  onSend: (mode: SendMode, prompt: string, opts: { markSent: boolean; permissionMode: string }) => void;
  onClose: () => void;
}

export function SendDialog({ prompt: initial, count, claudePath, busy, onSend, onClose }: Props) {
  const [prompt, setPrompt] = useState(initial);
  const [markSent, setMarkSent] = useState(true);
  const [permissionMode, setPermissionMode] = useState("acceptEdits");
  const send = (mode: SendMode) => onSend(mode, prompt, { markSent, permissionMode });

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>Send {count} comment{count === 1 ? "" : "s"} to Claude Code</h3>
          <span className="spacer" />
          <button className="ghost" onClick={onClose}>✕</button>
        </div>
        <p className="muted small">
          This is the exact prompt Claude will receive. Edit it freely before sending.
          {!claudePath && " · `claude` CLI not found on PATH — only copying is available."}
        </p>
        <textarea className="prompt-edit" value={prompt} onChange={(e) => setPrompt(e.target.value)} spellCheck={false} />
        <div className="modal-opts">
          <label>
            <input type="checkbox" checked={markSent} onChange={(e) => setMarkSent(e.target.checked)} /> Mark comments as
            sent
          </label>
          <label>
            Headless permission mode{" "}
            <select value={permissionMode} onChange={(e) => setPermissionMode(e.target.value)}>
              <option value="acceptEdits">acceptEdits (edit files, ask for nothing else)</option>
              <option value="plan">plan (propose only, no edits)</option>
              <option value="bypassPermissions">bypassPermissions (run anything)</option>
            </select>
          </label>
        </div>
        <div className="modal-actions">
          <button onClick={() => send("copy")}>Copy prompt</button>
          <span className="spacer" />
          <button disabled={!claudePath} onClick={() => send("terminal")} title="Opens an interactive Claude Code session in a new terminal window">
            Open in terminal
          </button>
          <button
            className="primary"
            disabled={!claudePath || busy}
            onClick={() => send("headless")}
            title="Runs `claude -p` in the repository and streams its output here"
          >
            {busy ? "Claude is running…" : "Run Claude here"}
          </button>
        </div>
      </div>
    </div>
  );
}
