import { openUrl } from "@tauri-apps/plugin-opener";
import type { PrContext, PrDraft, PrResult, PrTarget, StackBranch } from "../types";

interface Props {
  mode: "single" | "stack";
  ctx: PrContext | null;
  target: PrTarget;
  onTarget: (t: PrTarget) => void;
  /** Single mode: the current branch. Stack mode: the whole stack, bottom first. */
  branches: StackBranch[];
  active: string | null;
  onSelectBranch: (name: string) => void;
  drafts: Record<string, PrDraft>;
  onDraft: (branch: string, d: PrDraft) => void;
  onFill: (branch: string) => void;
  auditCount: number;
  busy: boolean;
  results: PrResult[] | null;
  loading: boolean;
  onRefresh: () => void;
  onSubmit: () => void;
  onClose: () => void;
}

export const emptyDraft = (): PrDraft => ({ title: "", body: "", draft: false, reviewers: "", labels: "" });

function BranchStatus({ b }: { b: StackBranch }) {
  return (
    <span className="pr-badges">
      {b.existing ? (
        <span className="badge ok" title={b.existing.url}>#{b.existing.number}{b.existing.isDraft ? " draft" : ""}</span>
      ) : (
        <span className="badge new">new</span>
      )}
      {b.upstream == null ? (
        <span className="badge warn">not pushed</span>
      ) : b.unpushed ? (
        <span className="badge warn">{b.unpushed} to push</span>
      ) : null}
    </span>
  );
}

export function PrPanel(p: Props) {
  const { ctx, target, mode, branches } = p;
  const branch = branches.find((b) => b.name === p.active) ?? null;
  const draft = (p.active && p.drafts[p.active]) || emptyDraft();
  const set = (patch: Partial<PrDraft>) => p.active && p.onDraft(p.active, { ...draft, ...patch });
  const slugs = Array.from(new Set(ctx?.remotes.flatMap((r) => (r.slug ? [r.slug] : [])) ?? []));
  const missingTitles = branches.filter((b) => !p.drafts[b.name]?.title.trim()).map((b) => b.name);
  const baseOf = (b: StackBranch, i: number) => (i === 0 ? target.base : b.parent);

  const blocked = p.loading && !branches.length
    ? "Loading branches and open PRs…"
    : !ctx?.ghPath
    ? "GitHub CLI (gh) not found. Install it and run `gh auth login`."
    : !ctx.branch
      ? "HEAD is detached. Check out a branch first."
      : !branches.length
        ? mode === "stack"
          ? "No stack found. Check the trunk ref and that your branches build on each other."
          : `This branch has no commits ahead of ${target.base || "the base"}.`
        : !target.targetRepo.trim() || !target.base.trim() || !target.headRemote
          ? "Pick the target repo, base branch and push remote."
          : missingTitles.length
            ? `Add a title for ${missingTitles.join(", ")}.`
            : null;

  const submitLabel =
    mode === "stack"
      ? `Submit stack (${branches.length} PR${branches.length === 1 ? "" : "s"})`
      : branch?.existing
        ? `Update PR #${branch.existing.number}`
        : "Create pull request";

  return (
    <aside className="review-panel pr-panel">
      <div className="pane-title">
        <span>{mode === "stack" ? "Stack" : "Pull request"}</span>
        <span className="spacer" />
        <button className="ghost small" onClick={p.onRefresh} disabled={p.loading} title="Reload branches and open PRs">
          {p.loading ? "…" : "⟳"}
        </button>
        <button className="ghost small" onClick={p.onClose}>✕</button>
      </div>
      <div className="pane-scroll">
        <section className="pr-target">
          <h4>Target</h4>
          <label className="field">
            <span>Repository</span>
            <input
              list="pr-repos"
              value={target.targetRepo}
              placeholder="owner/repo"
              onChange={(e) => p.onTarget({ ...target, targetRepo: e.target.value })}
            />
            <datalist id="pr-repos">{slugs.map((s) => <option key={s} value={s} />)}</datalist>
          </label>
          <label className="field">
            <span>{mode === "stack" ? "Bottom PR into" : "Base branch"}</span>
            <input value={target.base} placeholder="main" onChange={(e) => p.onTarget({ ...target, base: e.target.value })} />
          </label>
          <label className="field">
            <span>Push to</span>
            <select value={target.headRemote} onChange={(e) => p.onTarget({ ...target, headRemote: e.target.value })}>
              {ctx?.remotes.map((r) => (
                <option key={r.name} value={r.name}>
                  {r.name}
                  {r.slug ? ` (${r.slug})` : ""}
                </option>
              ))}
            </select>
          </label>
          <label className="toggle" title="Needed after a rebase. Refuses to overwrite commits you haven't fetched.">
            <input type="checkbox" checked={target.force} onChange={(e) => p.onTarget({ ...target, force: e.target.checked })} />
            Force push (with lease)
          </label>
        </section>

        {mode === "stack" && branches.length > 0 && (
          <section>
            <h4>Branches <span className="muted">bottom → top</span></h4>
            {branches.map((b, i) => (
              <div
                key={b.name}
                className={`stack-item ${b.name === p.active ? "active" : ""}`}
                onClick={() => p.onSelectBranch(b.name)}
              >
                <span className="stack-idx">{i + 1}</span>
                <span className="stack-main">
                  <span className="stack-name">
                    {b.name}
                    {b.current && <span className="muted"> (checked out)</span>}
                  </span>
                  <span className="stack-title muted">{p.drafts[b.name]?.title || "No title yet"}</span>
                  <span className="muted small">
                    into {baseOf(b, i)} · {b.ahead} commit{b.ahead === 1 ? "" : "s"}
                  </span>
                </span>
                <BranchStatus b={b} />
              </div>
            ))}
          </section>
        )}

        {p.active && (
          <section className="pr-draft">
            <h4>
              {mode === "stack" ? p.active : "Description"}
              <span className="spacer" />
              <button className="ghost small" onClick={() => p.active && p.onFill(p.active)} title="Fill title and description from the commits">
                Fill from commits
              </button>
            </h4>
            {branch && mode === "single" && (
              <div className="muted small pr-meta">
                {branch.name} → {target.base || "?"} <BranchStatus b={branch} />
              </div>
            )}
            {branch?.existing && (
              <div className="small pr-meta">
                Open PR:{" "}
                <a href="#" onClick={(e) => (e.preventDefault(), openUrl(branch.existing!.url))}>
                  #{branch.existing.number} {branch.existing.title}
                </a>
                . Submitting replaces its title and description.
              </div>
            )}
            <input className="pr-title" value={draft.title} placeholder="Title" onChange={(e) => set({ title: e.target.value })} />
            <textarea
              className="pr-body"
              value={draft.body}
              placeholder="Describe what changed and why (Markdown)"
              onChange={(e) => set({ body: e.target.value })}
            />
            <label className="field">
              <span>Reviewers</span>
              <input value={draft.reviewers} placeholder="user, org/team" onChange={(e) => set({ reviewers: e.target.value })} />
            </label>
            <label className="field">
              <span>Labels</span>
              <input value={draft.labels} placeholder="bug, ui" onChange={(e) => set({ labels: e.target.value })} />
            </label>
            <label className="toggle">
              <input type="checkbox" checked={draft.draft} onChange={(e) => set({ draft: e.target.checked })} />
              Open as draft
            </label>
          </section>
        )}

        {p.results && (
          <section>
            <h4>Result</h4>
            {p.results.map((r) => (
              <div key={r.branch} className={`pr-result ${r.error ? "err" : "ok"}`}>
                <strong>{r.branch}</strong>{" "}
                {r.url && (
                  <a href="#" onClick={(e) => (e.preventDefault(), openUrl(r.url!))}>
                    {r.action} #{r.number ?? ""}
                  </a>
                )}
                {r.error && <pre className="pr-error">{r.error}</pre>}
              </div>
            ))}
          </section>
        )}
      </div>
      <div className="rp-footer">
        {p.auditCount > 0 && (
          <div className="pr-warn small">⚑ {p.auditCount} comment-audit flag{p.auditCount === 1 ? "" : "s"} still open in this diff.</div>
        )}
        {blocked && <div className="muted small pr-blocked">{blocked}</div>}
        <button className="primary wide" disabled={!!blocked || p.busy} onClick={p.onSubmit}>
          {p.busy ? "Submitting…" : submitLabel}
        </button>
      </div>
    </aside>
  );
}
