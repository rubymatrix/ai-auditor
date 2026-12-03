import { useEffect, useState } from "react";
import type { CommitInfo, DiffSpec, PrInfo, PrSummary, StackBranch } from "../types";

interface Props {
  spec: DiffSpec;
  commits: CommitInfo[];
  pr: PrInfo | null;
  prSummary: PrSummary | null;
  /** Base to use when switching into PR mode (last used, else detected default). */
  prBase: string | null;
  fetching: boolean;
  onFetch: (base: string) => void;
  onChange: (s: DiffSpec) => void;
  stack: StackBranch[];
}

export function SpecPicker({ spec, commits, pr, prSummary, prBase, fetching, onFetch, onChange, stack }: Props) {
  const [from, setFrom] = useState(spec.kind === "range" ? spec.from : "main");
  const [to, setTo] = useState(spec.kind === "range" ? spec.to : "");
  const [base, setBase] = useState(spec.kind === "pr" ? spec.base : spec.kind === "stack" ? spec.trunk : (prBase ?? ""));

  useEffect(() => {
    if (spec.kind === "pr") setBase(spec.base);
    if (spec.kind === "stack") setBase(spec.trunk);
  }, [spec]);

  const commitOptions =
    spec.kind === "commit" && !commits.some((c) => c.sha === spec.sha)
      ? [{ sha: spec.sha, short: spec.sha.slice(0, 7), subject: "", author: "", when: "" }, ...commits]
      : commits;

  return (
    <div className="spec-picker">
      <select
        value={spec.kind}
        onChange={(e) => {
          const k = e.target.value as DiffSpec["kind"];
          if (k === "working" || k === "staged") onChange({ kind: k });
          else if (k === "commit" && commits[0]) onChange({ kind: "commit", sha: commits[0].sha });
          else if (k === "range") onChange({ kind: "range", from, to });
          else if (k === "pr") onChange({ kind: "pr", base: prBase ?? pr?.remoteBranches[0] ?? "origin/main", worktree: false });
          else if (k === "stack")
            onChange({ kind: "stack", trunk: prBase ?? pr?.remoteBranches[0] ?? "origin/main", parent: "", head: "" });
        }}
      >
        <option value="working">Uncommitted changes</option>
        <option value="staged">Staged only</option>
        <option value="pr">Pull request</option>
        <option value="stack">PR stack</option>
        <option value="commit" disabled={!commits.length}>Single commit</option>
        <option value="range">Compare refs</option>
      </select>

      {spec.kind === "commit" && (
        <select className="commit-select" value={spec.sha} onChange={(e) => onChange({ kind: "commit", sha: e.target.value })}>
          {commitOptions.map((c) => (
            <option key={c.sha} value={c.sha}>
              {c.short} {c.subject.slice(0, 60)}
              {c.when ? ` · ${c.when}` : ""}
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

      {spec.kind === "stack" && (
        <form
          className="range-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (base.trim()) onChange({ ...spec, trunk: base.trim(), parent: "" });
          }}
        >
          <span className="muted">on</span>
          <input
            className="base-input"
            list="remote-branches"
            value={base}
            onChange={(e) => setBase(e.target.value)}
            onBlur={() => base.trim() && base.trim() !== spec.trunk && onChange({ ...spec, trunk: base.trim(), parent: "" })}
            placeholder="origin/main"
            title="Trunk the bottom of the stack branches off"
          />
          <datalist id="remote-branches">
            {pr?.remoteBranches.map((b) => <option key={b} value={b} />)}
          </datalist>
          <select
            className="commit-select"
            value={spec.head}
            disabled={!stack.length}
            onChange={(e) => {
              const b = stack.find((x) => x.name === e.target.value);
              if (b) onChange({ ...spec, parent: b.parent, head: b.name });
            }}
            title="Branch of the stack to review"
          >
            {!stack.length && <option value="">No stack found</option>}
            {stack.map((b, i) => (
              <option key={b.name} value={b.name}>
                {i + 1}. {b.name} ({b.ahead} commit{b.ahead === 1 ? "" : "s"})
              </option>
            ))}
          </select>
          <button
            type="button"
            className="small"
            disabled={fetching || !spec.trunk}
            onClick={() => onFetch(spec.trunk)}
            title={`git fetch ${spec.trunk.replace("/", " ")}`}
          >
            {fetching ? "Fetching…" : "Fetch"}
          </button>
        </form>
      )}

      {spec.kind === "pr" && (
        <form
          className="range-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (base.trim()) onChange({ ...spec, base: base.trim() });
          }}
        >
          <span className="muted">into</span>
          <input
            className="base-input"
            list="remote-branches"
            value={base}
            onChange={(e) => setBase(e.target.value)}
            onBlur={() => base.trim() && base.trim() !== spec.base && onChange({ ...spec, base: base.trim() })}
            placeholder="upstream/develop"
            title="Base branch the PR targets"
          />
          <datalist id="remote-branches">
            {pr?.remoteBranches.map((b) => <option key={b} value={b} />)}
          </datalist>
          <button
            type="button"
            className="small"
            disabled={fetching || !spec.base}
            onClick={() => onFetch(spec.base)}
            title={`git fetch ${spec.base.replace("/", " ")}`}
          >
            {fetching ? "Fetching…" : "Fetch"}
          </button>
          <label className="toggle" title="Also include changes you haven't committed yet">
            <input type="checkbox" checked={spec.worktree} onChange={(e) => onChange({ ...spec, worktree: e.target.checked })} />
            Uncommitted
          </label>
          {prSummary && (
            <span
              className="muted small pr-stats"
              title={`Merge base ${prSummary.mergeBase.slice(0, 10)}. Behind = commits on ${spec.base} not in this branch.`}
            >
              {prSummary.ahead} commit{prSummary.ahead === 1 ? "" : "s"}
              {prSummary.behind > 0 && <span className="behind"> · {prSummary.behind} behind</span>}
            </span>
          )}
        </form>
      )}
    </div>
  );
}
