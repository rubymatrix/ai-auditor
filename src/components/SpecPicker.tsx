import { useState } from "react";
import type { CommitInfo, DiffSpec } from "../types";

interface Props {
  spec: DiffSpec;
  commits: CommitInfo[];
  onChange: (s: DiffSpec) => void;
}

export function SpecPicker({ spec, commits, onChange }: Props) {
  const [from, setFrom] = useState(spec.kind === "range" ? spec.from : "main");
  const [to, setTo] = useState(spec.kind === "range" ? spec.to : "");

  return (
    <div className="spec-picker">
      <select
        value={spec.kind}
        onChange={(e) => {
          const k = e.target.value as DiffSpec["kind"];
          if (k === "working" || k === "staged") onChange({ kind: k });
          else if (k === "commit" && commits[0]) onChange({ kind: "commit", sha: commits[0].sha });
          else if (k === "range") onChange({ kind: "range", from, to });
        }}
      >
        <option value="working">Uncommitted changes</option>
        <option value="staged">Staged only</option>
        <option value="commit" disabled={!commits.length}>Single commit</option>
        <option value="range">Compare refs</option>
      </select>
      {spec.kind === "commit" && (
        <select className="commit-select" value={spec.sha} onChange={(e) => onChange({ kind: "commit", sha: e.target.value })}>
          {commits.map((c) => (
            <option key={c.sha} value={c.sha}>
              {c.short} {c.subject.slice(0, 60)} · {c.when}
            </option>
          ))}
        </select>
      )}
      {spec.kind === "range" && (
        <form
          className="range-form"
          onSubmit={(e) => {
            e.preventDefault();
            onChange({ kind: "range", from: from.trim(), to: to.trim() });
          }}
        >
          <input value={from} onChange={(e) => setFrom(e.target.value)} placeholder="base (e.g. main)" />
          <span className="muted">→</span>
          <input value={to} onChange={(e) => setTo(e.target.value)} placeholder="working tree" />
          <button type="submit" className="small">Go</button>
        </form>
      )}
    </div>
  );
}
