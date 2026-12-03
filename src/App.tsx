import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { ask, open as openDialog } from "@tauri-apps/plugin-dialog";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import "highlight.js/styles/github-dark.css";
import "./App.css";

import { api, specHasWorktree, specLabel } from "./api";
import { highlightLines } from "./highlight";
import { buildPrompt } from "./prompt";
import { auditDiff, RULE_LABEL } from "./audit";
import type {
  AuditFlag,
  Change,
  CommentAnchor,
  LaunchRequest,
  CommitInfo,
  DiffSpec,
  FileContent,
  FileDiff,
  RepoInfo,
  ReviewComment,
  PrContext,
  PrDraft,
  PrInfo,
  PrResult,
  PrSummary,
  PrTarget,
  StackBranch,
  ReviewState,
  Side,
  Worktree,
} from "./types";
import { filePath } from "./types";
import { DiffPane, buildDiffRows } from "./components/DiffPane";
import { FilePane } from "./components/FilePane";
import { FileList } from "./components/FileList";
import { Composer } from "./components/Composer";
import { ReviewPanel } from "./components/ReviewPanel";
import { SendDialog, type SendMode } from "./components/SendDialog";
import { ClaudeConsole, parseStreamLine, type ConsoleEntry } from "./components/ClaudeConsole";
import { SpecPicker } from "./components/SpecPicker";
import type { CommentActions } from "./components/InlineComments";
import { PrPanel, emptyDraft } from "./components/PrPanel";

const RECENT_KEY = "ai-auditor.recentRepos";
const UNTRACKED_KEY = "ai-auditor.showUntracked";
const prBaseKey = (root: string) => `ai-auditor.prBase:${root}`;
const CONTEXT_LINES = 3;
const MAX_HUNK_LINES = 150;

type PaneKind = "diff" | "file";
interface Pos { x: number; y: number }
interface Chip { pane: PaneKind; rows: [number, number]; text: string; pos: Pos }
interface ComposerState { anchor: CommentAnchor; pos: Pos; editId?: string; initial?: string; pane?: PaneKind; rows?: [number, number] }
interface Contents { key: string; old: FileContent | null; new: FileContent | null }

const emptyReview = (): ReviewState => ({ version: 1, comments: [], viewed: [] });

function loadRecent(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
  } catch {
    return [];
  }
}

function buildChanges(files: FileDiff[]): Change[] {
  const out: Change[] = [];
  files.forEach((f, fi) => {
    const path = filePath(f);
    if (f.hunks.length === 0) out.push({ id: `${path}#file#${f.status}`, fileIndex: fi, hunkIndex: -1 });
    f.hunks.forEach((h, hi) => out.push({ id: `${path}#${hi}#${h.header}`, fileIndex: fi, hunkIndex: hi }));
  });
  return out;
}

function splitLines(c: FileContent | null): string[] {
  if (!c || !c.exists || c.binary || c.tooLarge) return [];
  const t = c.text.endsWith("\n") ? c.text.slice(0, -1) : c.text;
  return t.split("\n");
}

/** Selected code text without line numbers, +/- signs, or inline comment cards. */
function selectedCode(range: Range): string {
  const frag = range.cloneContents();
  frag.querySelectorAll(".gutter, .sign, .inline-comments").forEach((el) => el.remove());
  const texts = frag.querySelectorAll(".text");
  const out = texts.length ? Array.from(texts, (t) => t.textContent ?? "").join("\n") : (frag.textContent ?? "");
  return out.replace(/^\n+|\n+$/g, "");
}

function hlFor(c: FileContent | null | undefined, path: string): string[] | null {
  return c && c.exists && !c.binary && !c.tooLarge ? highlightLines(c.text, path) : null;
}

export default function App() {
  const [repo, setRepo] = useState<RepoInfo | null>(null);
  const [spec, setSpec] = useState<DiffSpec>({ kind: "working" });
  const [files, setFiles] = useState<FileDiff[]>([]);
  const [commits, setCommits] = useState<CommitInfo[]>([]);
  const [cur, setCur] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [contents, setContents] = useState<Contents | null>(null);
  const [review, setReview] = useState<ReviewState>(emptyReview);
  const [chip, setChip] = useState<Chip | null>(null);
  const [composer, setComposer] = useState<ComposerState | null>(null);
  const [side, setSide] = useState<"review" | "pr" | null>(null);
  const [sendPrompt, setSendPrompt] = useState<{ prompt: string; ids: string[] } | null>(null);
  const [claudePath, setClaudePath] = useState<string | null>(null);
  const [consoleState, setConsoleState] = useState<{ open: boolean; running: boolean; code?: number | null; entries: ConsoleEntry[] }>({
    open: false,
    running: false,
    entries: [],
  });
  const [toast, setToast] = useState<string | null>(null);
  const [recent, setRecent] = useState<string[]>(loadRecent);
  const [refreshTick, setRefreshTick] = useState(0);
  const [prInfo, setPrInfo] = useState<PrInfo | null>(null);
  const [prSummary, setPrSummary] = useState<PrSummary | null>(null);
  const [fetching, setFetching] = useState(false);
  // The PR view to return to after drilling into one of its commits.
  const [prReturn, setPrReturn] = useState<DiffSpec | null>(null);
  const [prCtx, setPrCtx] = useState<PrContext | null>(null);
  const [stack, setStack] = useState<StackBranch[]>([]);
  const [stackLoading, setStackLoading] = useState(false);
  const [prBusy, setPrBusy] = useState(false);
  const [prResults, setPrResults] = useState<PrResult[] | null>(null);
  const [worktrees, setWorktrees] = useState<Worktree[]>([]);
  const repoRef = useRef<RepoInfo | null>(null);
  repoRef.current = repo;

  const gutterAnchor = useRef<{ pane: PaneKind; row: number } | null>(null);
  const reviewLoaded = useRef(false);
  const contentCache = useRef(new Map<string, FileContent>());
  const [showUntracked, setShowUntracked] = useState(() => localStorage.getItem(UNTRACKED_KEY) !== "false");
  // loadDiff reads the latest value without being recreated on every toggle.
  const untrackedRef = useRef(showUntracked);

  const flash = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((t) => (t === msg ? null : t)), 2500);
  }, []);

  // ---------- derived ----------
  const changes = useMemo(() => buildChanges(files), [files]);
  const change: Change | undefined = changes[cur];
  const file = change ? files[change.fileIndex] : null;
  const path = file ? filePath(file) : "";
  const hunkIndex = change?.hunkIndex ?? -1;
  const fileSide: Side = file?.status === "deleted" ? "old" : "new";
  const rows = useMemo(() => buildDiffRows(file), [file]);
  const viewed = useMemo(() => new Set(review.viewed), [review.viewed]);
  const specKey = JSON.stringify(spec);

  const contentKey = `${specKey}|${path}|${refreshTick}`;
  const ready = contents?.key === contentKey ? contents : null;
  const oldHl = useMemo(() => hlFor(ready?.old, path), [ready?.old, path]);
  const newHl = useMemo(() => hlFor(ready?.new, path), [ready?.new, path]);
  const oldLines = useMemo(() => splitLines(ready?.old ?? null), [ready?.old]);
  const newLines = useMemo(() => splitLines(ready?.new ?? null), [ready?.new]);
  const fileComments = useMemo(() => review.comments.filter((c) => c.file === path), [review.comments, path]);
  const openComments = review.comments.filter((c) => c.status === "open");
  const allFlags = useMemo(() => auditDiff(files), [files]);
  const dismissed = useMemo(() => new Set(review.dismissedFlags ?? []), [review.dismissedFlags]);
  const flags = useMemo(() => allFlags.filter((f) => !dismissed.has(f.id)), [allFlags, dismissed]);
  const fileFlags = useMemo(() => flags.filter((f) => f.file === path), [flags, path]);
  const sendCount = openComments.length + flags.length;

  // ---------- PR staging ----------
  const trunk =
    spec.kind === "pr"
      ? spec.base
      : spec.kind === "stack"
        ? spec.trunk
        : (repo && localStorage.getItem(prBaseKey(repo.root))) || prInfo?.defaultBase || "";
  const stackMode = spec.kind === "stack";
  const target: PrTarget = useMemo(() => {
    const saved = review.prTarget;
    const remotes = prCtx?.remotes ?? [];
    const trunkRemote = remotes
      .filter((r) => trunk.startsWith(`${r.name}/`))
      .sort((a, b) => b.name.length - a.name.length)[0];
    const headRemote = remotes.find((r) => r.name === "origin") ?? remotes[0];
    return {
      targetRepo: saved?.targetRepo || trunkRemote?.slug || headRemote?.slug || "",
      base: saved?.base || (trunkRemote ? trunk.slice(trunkRemote.name.length + 1) : trunk),
      headRemote: saved?.headRemote || headRemote?.name || "",
      force: saved?.force ?? false,
    };
  }, [review.prTarget, prCtx, trunk]);
  const prBranches = stackMode ? stack : stack.filter((b) => b.name === prCtx?.branch);
  const activeBranch = spec.kind === "stack" ? spec.head || null : (prCtx?.branch ?? null);

  // ---------- repo / diff loading ----------
  const loadDiff = useCallback(async (root: string, s: DiffSpec, keep?: { path: string; hunk: number }) => {
    setLoading(true);
    setError(null);
    if (s.kind === "stack") {
      localStorage.setItem(prBaseKey(root), s.trunk);
      try {
        const branches = await api.stackInfo(root, s.trunk, null);
        setStack(branches);
        const want = s.head;
        const pick =
          branches.find((b) => b.name === want) ?? branches.find((b) => b.current) ?? branches[branches.length - 1];
        if (!pick) {
          setFiles([]);
          setError(`No stack found on top of ${s.trunk}. Check out a branch that builds on it.`);
          setLoading(false);
          return;
        }
        if (pick.name !== s.head || pick.parent !== s.parent) {
          s = { ...s, parent: pick.parent, head: pick.name };
          setSpec(s);
        }
      } catch (e) {
        setError(String(e));
        setLoading(false);
        return;
      }
    }
    if (s.kind === "pr") {
      localStorage.setItem(prBaseKey(root), s.base);
      api.prSummary(root, s.base).then(setPrSummary, () => setPrSummary(null));
    } else {
      setPrSummary(null);
    }
    try {
      const next = await api.getDiff(root, s, untrackedRef.current);
      contentCache.current.clear();
      setFiles(next);
      setRefreshTick((t) => t + 1);
      const nextChanges = buildChanges(next);
      let idx = 0;
      if (keep) {
        const same = nextChanges.filter((c) => filePath(next[c.fileIndex]) === keep.path);
        const pick = same.find((c) => c.hunkIndex === keep.hunk) ?? same[Math.min(keep.hunk, same.length - 1)] ?? same[0];
        idx = pick ? nextChanges.indexOf(pick) : 0;
      }
      setCur(idx);
    } catch (e) {
      setError(String(e));
      setFiles([]);
    } finally {
      setLoading(false);
    }
  }, []);

  const openRepo = useCallback(
    /** `prBase`: open in pull request mode; "" = last used or detected default base. */
    async (dir: string, prBase?: string | null, stackTrunk?: string | null): Promise<RepoInfo | null> => {
      try {
        const info = await api.openRepo(dir);
        reviewLoaded.current = false;
        setRepo(info);
        setChip(null);
        setComposer(null);
        setStack([]);
        setPrResults(null);
        // Drop the old repo's diff so nothing loads its files against the new repo.
        setFiles([]);
        setContents(null);
        setError(null);
        const r = [info.root, ...loadRecent().filter((p) => p !== info.root)].slice(0, 8);
        localStorage.setItem(RECENT_KEY, JSON.stringify(r));
        setRecent(r);
        const [saved, cs, pr] = await Promise.all([
          api.loadReview(info.root),
          api.listCommits(info.root),
          api.prInfo(info.root).catch(() => null),
        ]);
        setReview(saved?.version === 1 ? saved : emptyReview());
        reviewLoaded.current = true;
        setCommits(cs);
        setPrInfo(pr);
        const base =
          prBase == null ? null : prBase || localStorage.getItem(prBaseKey(info.root)) || pr?.defaultBase || null;
        const trunk =
          stackTrunk == null ? null : stackTrunk || localStorage.getItem(prBaseKey(info.root)) || pr?.defaultBase || null;
        const s: DiffSpec = trunk
          ? { kind: "stack", trunk, parent: "", head: "" }
          : base
            ? { kind: "pr", base, worktree: false }
            : { kind: "working" };
        if (trunk) setSide("pr");
        setSpec(s);
        await loadDiff(info.root, s);
        return info;
      } catch (e) {
        setError(String(e));
        return null;
      }
    },
    [loadDiff],
  );

  const loadPrState = useCallback(async () => {
    if (!repo) return;
    setStackLoading(true);
    try {
      const ctx = await api.prContext(repo.root);
      setPrCtx(ctx);
      if (trunk) setStack(await api.stackInfo(repo.root, trunk, target.targetRepo || null));
    } catch (e) {
      flash(String(e));
    } finally {
      setStackLoading(false);
    }
  }, [repo, trunk, target.targetRepo, flash]);

  useEffect(() => {
    if (side === "pr") loadPrState();
    // Reload when the panel opens or the trunk changes, not on every draft edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [side, repo, trunk]);

  useEffect(() => {
    if (repo) api.prContext(repo.root).then(setPrCtx, () => setPrCtx(null));
  }, [repo]);

  const setDraft = (branch: string, d: PrDraft) =>
    setReview((r) => ({ ...r, prDrafts: { ...r.prDrafts, [branch]: d } }));

  const fillDraft = async (branch: string) => {
    if (!repo) return;
    const parent = stack.find((b) => b.name === branch)?.parent ?? trunk;
    try {
      const sum = await api.prSummary(repo.root, parent, branch);
      const cur = review.prDrafts?.[branch] ?? emptyDraft();
      if (cur.body.trim() && !(await ask("Replace the current title and description?", { title: "Fill from commits" }))) return;
      const oldest = [...sum.commits].reverse();
      const title =
        oldest.length === 1
          ? oldest[0].subject
          : branch.replace(/^[^/]+\//, "").replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());
      const body = ["## Summary", "", "", "## Changes", "", ...oldest.map((c) => `- ${c.subject}`)].join("\n");
      setDraft(branch, { ...cur, title, body });
    } catch (e) {
      flash(String(e));
    }
  };

  const submitPrs = async () => {
    if (!repo || !prBranches.length) return;
    const n = prBranches.length;
    const lines = [
      `Push ${n === 1 ? prBranches[0].name : `${n} branches`} to ${target.headRemote}${target.force ? " (force with lease)" : ""}`,
      `and create or update ${n === 1 ? "a pull request" : `${n} stacked pull requests`} on ${target.targetRepo}.`,
    ];
    if (flags.length) lines.push("", `${flags.length} comment-audit flag${flags.length === 1 ? " is" : "s are"} still open in this diff.`);
    if (!(await ask(lines.join("\n"), { title: "Submit pull request", kind: flags.length ? "warning" : "info" }))) return;
    setPrBusy(true);
    setPrResults(null);
    try {
      const split = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
      const res = await api.submitPrs(repo.root, {
        targetRepo: target.targetRepo.trim(),
        headRemote: target.headRemote,
        trunk: target.base.trim(),
        force: target.force,
        items: prBranches.map((b) => {
          const d = review.prDrafts?.[b.name] ?? emptyDraft();
          return { branch: b.name, title: d.title, body: d.body, draft: d.draft, reviewers: split(d.reviewers), labels: split(d.labels) };
        }),
      });
      setPrResults(res);
      const bad = res.find((r) => r.error);
      flash(bad ? `Stopped at ${bad.branch}` : `${res.length} pull request${res.length === 1 ? "" : "s"} submitted`);
      loadPrState();
    } catch (e) {
      setPrResults([{ branch: activeBranch ?? "", url: null, number: null, action: "", error: String(e) }]);
    } finally {
      setPrBusy(false);
    }
  };

  const pickRepo = async () => {
    const dir = await openDialog({ directory: true, multiple: false, title: "Open git repository" });
    if (typeof dir === "string") openRepo(dir);
  };

  const refresh = useCallback(() => {
    if (repo) loadDiff(repo.root, spec, { path, hunk: hunkIndex });
  }, [repo, spec, path, hunkIndex, loadDiff]);
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  const fetchBase = async (base: string) => {
    if (!repo) return;
    setFetching(true);
    try {
      await api.fetchBase(repo.root, base);
      flash(`Fetched ${base}`);
      api.prInfo(repo.root).then(setPrInfo, () => {});
      refresh();
    } catch (e) {
      setError(`Fetch failed: ${e}`);
    } finally {
      setFetching(false);
    }
  };

  const openCommit = (sha: string) => {
    if (!repo) return;
    const s: DiffSpec = { kind: "commit", sha };
    if (spec.kind === "pr") setPrReturn(spec);
    setSpec(s);
    loadDiff(repo.root, s);
  };

  const toggleUntracked = () => {
    const next = !untrackedRef.current;
    untrackedRef.current = next;
    setShowUntracked(next);
    localStorage.setItem(UNTRACKED_KEY, String(next));
    refresh();
  };

  /** Open what the CLI, a second launch, or an ai-auditor:// link asked for. */
  const applyLaunch = useCallback(
    async (req: LaunchRequest, cold: boolean) => {
      const changesMode = req.pr != null || req.stack != null;
      const dir = req.repo ?? (cold ? loadRecent()[0] : null) ?? (changesMode ? repoRef.current?.root : null);
      const info = dir ? await openRepo(dir, req.pr, req.stack) : repoRef.current;
      if (req.warnings.length) setError(req.warnings.join(" · "));
      if (!info) return;
      const branch = info.branch;
      if (req.title != null || req.body != null) {
        setReview((r) => {
          const cur = r.prDrafts?.[branch] ?? emptyDraft();
          const next = { ...cur, title: req.title ?? cur.title, body: req.body ?? cur.body };
          return { ...r, prDrafts: { ...r.prDrafts, [branch]: next } };
        });
      }
      if (req.notes.length) {
        const now = new Date().toISOString();
        const added: ReviewComment[] = req.notes.map((body) => ({
          file: "",
          pane: "general",
          side: "new",
          startLine: null,
          endLine: null,
          oldRange: null,
          newRange: null,
          hunkHeader: null,
          selectedText: "",
          codeLines: [],
          contextBefore: [],
          contextAfter: [],
          id: crypto.randomUUID(),
          body,
          createdAt: now,
          status: "open",
          specLabel: "a note passed in when the app was opened",
        }));
        setReview((r) => ({ ...r, comments: [...r.comments, ...added] }));
      }
      const panel = req.panel ?? (req.title != null || req.body != null ? "pr" : req.notes.length ? "review" : null);
      if (panel) setSide(panel);
    },
    [openRepo],
  );

  useEffect(() => {
    api.claudeStatus().then(setClaudePath).catch(() => setClaudePath(null));
  }, []);

  useEffect(() => {
    let cold = true;
    let busy = Promise.resolve();
    // Run requests one at a time, in the order they arrived.
    const drain = () => {
      busy = busy.then(async () => {
        const reqs = await api.takeLaunchRequests().catch(() => []);
        for (const r of reqs) {
          await applyLaunch(r, cold);
          cold = false;
        }
      });
    };
    const un = listen("launch://pending", drain);
    drain();
    return () => {
      un.then((f) => f());
    };
  }, [applyLaunch]);

  useEffect(() => {
    if (repo) api.listWorktrees(repo.root).then(setWorktrees, () => setWorktrees([]));
  }, [repo]);

  const installCli = async () => {
    try {
      const cli = await api.installCli();
      const skill = await api.installSkill();
      flash(
        `Installed ${cli.path} and the Claude Code skill at ${skill.path}` +
          (cli.onPath ? "" : `. Add ${cli.path.replace(/\/ai-auditor$/, "")} to your PATH.`),
      );
    } catch (e) {
      setError(`Install failed: ${e}`);
    }
  };

  const switchWorktree = (path: string) => {
    if (path === repo?.root) return;
    openRepo(path, spec.kind === "pr" ? spec.base : null, spec.kind === "stack" ? spec.trunk : null);
  };

  // Persist review state.
  useEffect(() => {
    if (!repo || !reviewLoaded.current) return;
    const t = window.setTimeout(() => api.saveReview(repo.root, review).catch((e) => flash(`Save failed: ${e}`)), 250);
    return () => window.clearTimeout(t);
  }, [review, repo, flash]);

  // Load both sides of the current file.
  useEffect(() => {
    if (!repo || !file || (spec.kind === "stack" && !spec.head)) return;
    let cancelled = false;
    const get = async (side: Side, p: string | null): Promise<FileContent | null> => {
      if (!p) return null;
      const k = `${specKey}|${side}|${p}`;
      const hit = contentCache.current.get(k);
      if (hit) return hit;
      const c = await api.readFile(repo.root, spec, side, p);
      contentCache.current.set(k, c);
      return c;
    };
    const needOld = file.status !== "added" && file.status !== "untracked";
    const needNew = file.status !== "deleted";
    Promise.all([needOld ? get("old", file.oldPath) : null, needNew ? get("new", file.newPath) : null])
      .then(([o, n]) => !cancelled && setContents({ key: contentKey, old: o, new: n }))
      .catch((e) => !cancelled && setError(String(e)));
    return () => {
      cancelled = true;
    };
    // contentKey captures spec, path and refreshes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo, contentKey]);

  // Claude headless output.
  useEffect(() => {
    const unLine = listen<{ stream: string; line: string }>("claude://line", (e) => {
      const add = parseStreamLine(e.payload.line, e.payload.stream);
      if (add.length) setConsoleState((s) => ({ ...s, entries: [...s.entries, ...add] }));
    });
    const unDone = listen<{ code: number | null }>("claude://done", (e) => {
      setConsoleState((s) => ({ ...s, running: false, code: e.payload.code }));
      refreshRef.current();
    });
    return () => {
      unLine.then((f) => f());
      unDone.then((f) => f());
    };
  }, []);

  // ---------- navigation ----------
  const go = useCallback(
    (i: number) => {
      if (!changes.length) return;
      setCur(Math.max(0, Math.min(changes.length - 1, i)));
      setChip(null);
    },
    [changes.length],
  );
  const goFile = (dir: 1 | -1) => {
    if (!change) return;
    const i = changes.findIndex((c) => c.fileIndex === change.fileIndex + dir);
    if (i >= 0) go(i);
  };
  const selectFile = (fi: number) => {
    const i = changes.findIndex((c) => c.fileIndex === fi);
    if (i >= 0) go(i);
  };
  const toggleViewed = useCallback((id: string) => {
    setReview((r) => ({ ...r, viewed: r.viewed.includes(id) ? r.viewed.filter((v) => v !== id) : [...r.viewed, id] }));
  }, []);

  // ---------- anchors ----------
  const hunkAnchor = useCallback(
    (h: number): CommentAnchor | null => {
      const hunk = file?.hunks[h];
      if (!file || !hunk) return null;
      const side: Side = hunk.newCount === 0 ? "old" : "new";
      const start = side === "new" ? hunk.newStart : hunk.oldStart;
      const count = side === "new" ? hunk.newCount : hunk.oldCount;
      let codeLines = hunk.lines.map((l) => (l.kind === "\\" ? "\\ No newline at end of file" : l.kind + l.text));
      if (codeLines.length > MAX_HUNK_LINES) {
        codeLines = [...codeLines.slice(0, MAX_HUNK_LINES), `… (${codeLines.length - MAX_HUNK_LINES} more lines)`];
      }
      return {
        file: path,
        pane: "hunk",
        side,
        startLine: start,
        endLine: start + Math.max(count, 1) - 1,
        oldRange: hunk.oldCount ? [hunk.oldStart, hunk.oldStart + hunk.oldCount - 1] : null,
        newRange: hunk.newCount ? [hunk.newStart, hunk.newStart + hunk.newCount - 1] : null,
        hunkHeader: hunk.header,
        selectedText: "",
        codeLines,
        contextBefore: [],
        contextAfter: [],
      };
    },
    [file, path],
  );

  const buildAnchor = useCallback(
    (pane: PaneKind, [a, b]: [number, number], selectedText: string): CommentAnchor | null => {
      if (!file) return null;
      if (pane === "file") {
        const lines = fileSide === "new" ? newLines : oldLines;
        if (!lines.length) return null;
        const hunk = file.hunks.find((h) => {
          const s = fileSide === "new" ? h.newStart : h.oldStart;
          const c = fileSide === "new" ? h.newCount : h.oldCount;
          return a <= s + c - 1 && b >= s;
        });
        return {
          file: path,
          pane: "file",
          side: fileSide,
          startLine: a,
          endLine: b,
          oldRange: fileSide === "old" ? [a, b] : null,
          newRange: fileSide === "new" ? [a, b] : null,
          hunkHeader: hunk?.header ?? null,
          selectedText,
          codeLines: lines.slice(a - 1, b),
          contextBefore: lines.slice(Math.max(0, a - 1 - CONTEXT_LINES), a - 1),
          contextAfter: lines.slice(b, b + CONTEXT_LINES),
        };
      }

      const picked = rows.slice(a, b + 1);
      const isLine = (r: (typeof rows)[number]): r is Extract<(typeof rows)[number], { t: "line" }> =>
        r.t === "line" && r.l.kind !== "\\";
      const lineRows = picked.filter(isLine);
      if (!lineRows.length) {
        const hr = picked.find((r) => r.t === "hunk");
        return hr ? hunkAnchor(hr.h) : null;
      }
      const newNums = lineRows.flatMap((r) => (r.l.newLine != null ? [r.l.newLine] : []));
      const oldNums = lineRows.flatMap((r) => (r.l.oldLine != null ? [r.l.oldLine] : []));
      const side: Side = newNums.length ? "new" : "old";
      const nums = side === "new" ? newNums : oldNums;
      const h = lineRows[0].h;
      const firstI = rows.indexOf(lineRows[0]);
      const lastI = rows.indexOf(lineRows[lineRows.length - 1]);
      const fmt = (r: { l: { kind: string; text: string } }) => r.l.kind + r.l.text;
      const hunkRows = rows.map((r, i) => ({ r, i })).filter(({ r }) => isLine(r) && r.h === h);
      return {
        file: path,
        pane: "diff",
        side,
        startLine: Math.min(...nums),
        endLine: Math.max(...nums),
        oldRange: oldNums.length ? [Math.min(...oldNums), Math.max(...oldNums)] : null,
        newRange: newNums.length ? [Math.min(...newNums), Math.max(...newNums)] : null,
        hunkHeader: file.hunks[h]?.header ?? null,
        selectedText,
        codeLines: lineRows.map(fmt),
        contextBefore: hunkRows.filter(({ i }) => i < firstI).slice(-CONTEXT_LINES).map(({ r }) => fmt(r as never)),
        contextAfter: hunkRows.filter(({ i }) => i > lastI).slice(0, CONTEXT_LINES).map(({ r }) => fmt(r as never)),
      };
    },
    [file, fileSide, newLines, oldLines, path, rows, hunkAnchor],
  );

  const posOfRow = (pane: PaneKind, row: number): Pos => {
    const el = document.querySelector<HTMLElement>(`[data-pane="${pane}"] [data-row="${row}"]`);
    const r = el?.getBoundingClientRect();
    return r ? { x: r.left + 60, y: r.bottom + 4 } : { x: window.innerWidth / 2 - 200, y: 140 };
  };

  // ---------- commenting ----------
  const onPaneMouseUp = (pane: PaneKind) => (e: React.MouseEvent<HTMLElement>) => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) {
      setChip(null);
      return;
    }
    const box = e.currentTarget;
    const rowOf = (n: Node | null) =>
      ((n instanceof Element ? n : n?.parentElement)?.closest("[data-row]") as HTMLElement | null) ?? null;
    const range = sel.getRangeAt(0);
    const a = rowOf(range.startContainer) ?? rowOf(sel.anchorNode);
    const b = rowOf(range.endContainer) ?? rowOf(sel.focusNode);
    if (!a || !b || !box.contains(a) || !box.contains(b)) return;
    let ra = Number(a.dataset.row);
    let rb = Number(b.dataset.row);
    if (ra > rb) [ra, rb] = [rb, ra];
    const rects = range.getClientRects();
    const last = rects[rects.length - 1] ?? range.getBoundingClientRect();
    setChip({ pane, rows: [ra, rb], text: selectedCode(range), pos: { x: last.right, y: last.bottom + 6 } });
  };

  const openComposerFromChip = () => {
    if (!chip) return;
    const anchor = buildAnchor(chip.pane, chip.rows, chip.text.replace(/\n+$/, ""));
    if (anchor) setComposer({ anchor, pos: { x: chip.pos.x - 40, y: chip.pos.y }, pane: chip.pane, rows: chip.rows });
    setChip(null);
  };

  const onGutterClick = (pane: PaneKind) => (row: number, shift: boolean) => {
    const prev = gutterAnchor.current;
    const sel: [number, number] =
      shift && prev?.pane === pane ? [Math.min(prev.row, row), Math.max(prev.row, row)] : [row, row];
    if (!shift) gutterAnchor.current = { pane, row };
    window.getSelection()?.removeAllRanges();
    setChip(null);
    const anchor = buildAnchor(pane, sel, "");
    if (anchor) setComposer({ anchor, pos: posOfRow(pane, sel[1]), pane, rows: sel });
  };

  const commentOnHunk = (h: number) => {
    const anchor = hunkAnchor(h);
    if (!anchor) return;
    const headerRow = rows.findIndex((r) => r.t === "hunk" && r.h === h);
    setComposer({ anchor, pos: posOfRow("diff", headerRow) });
  };

  const commentOnFile = (general = false) => {
    const anchor: CommentAnchor = {
      file: general ? "" : path,
      pane: "general",
      side: fileSide,
      startLine: null,
      endLine: null,
      oldRange: null,
      newRange: null,
      hunkHeader: null,
      selectedText: "",
      codeLines: [],
      contextBefore: [],
      contextAfter: [],
    };
    setComposer({ anchor, pos: { x: window.innerWidth / 2 - 210, y: 120 } });
  };

  const saveComment = (body: string) => {
    if (!composer) return;
    if (composer.editId) {
      const id = composer.editId;
      setReview((r) => ({ ...r, comments: r.comments.map((c) => (c.id === id ? { ...c, body } : c)) }));
    } else {
      const c: ReviewComment = {
        ...composer.anchor,
        id: crypto.randomUUID(),
        body,
        createdAt: new Date().toISOString(),
        status: "open",
        specLabel: specLabel(spec, showUntracked),
      };
      setReview((r) => ({ ...r, comments: [...r.comments, c] }));
    }
    setComposer(null);
    window.getSelection()?.removeAllRanges();
  };

  const actions: CommentActions = useMemo(
    () => ({
      edit: (c) => {
        const el = document.querySelector<HTMLElement>(`[data-comment-id="${c.id}"]`);
        const r = el?.getBoundingClientRect();
        setComposer({
          anchor: c,
          editId: c.id,
          initial: c.body,
          pos: r ? { x: r.left, y: r.top } : { x: window.innerWidth / 2 - 210, y: 120 },
        });
      },
      remove: (id) => setReview((r) => ({ ...r, comments: r.comments.filter((c) => c.id !== id) })),
      setStatus: (id, status) =>
        setReview((r) => ({ ...r, comments: r.comments.map((c) => (c.id === id ? { ...c, status } : c)) })),
    }),
    [],
  );

  const jumpToFlag = (f: AuditFlag) => {
    const fi = files.findIndex((x) => filePath(x) === f.file);
    if (fi < 0) return;
    const fileChanges = changes.filter((x) => x.fileIndex === fi);
    const hit =
      fileChanges.find((x) => {
        const h = files[fi].hunks[x.hunkIndex];
        return h && f.line >= h.newStart && f.line < h.newStart + h.newCount;
      }) ?? fileChanges[0];
    go(changes.indexOf(hit));
    window.setTimeout(() => {
      const el = document.querySelector<HTMLElement>(`[data-flag-id="${CSS.escape(f.id)}"]`);
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
      el?.classList.add("flash");
      window.setTimeout(() => el?.classList.remove("flash"), 1200);
    }, 450);
  };

  const dismissFlag = (id: string) =>
    setReview((r) => ({ ...r, dismissedFlags: [...(r.dismissedFlags ?? []), id] }));

  const flagToComment = (f: AuditFlag) => {
    const fd = files.find((x) => filePath(x) === f.file);
    const hunk = fd?.hunks.find((h) => f.line >= h.newStart && f.line < h.newStart + h.newCount);
    const line = hunk?.lines.find((l) => l.newLine === f.line);
    const c: ReviewComment = {
      file: f.file,
      pane: "diff",
      side: "new",
      startLine: f.line,
      endLine: f.line,
      oldRange: null,
      newRange: [f.line, f.line],
      hunkHeader: hunk?.header ?? null,
      selectedText: "",
      codeLines: line ? [line.kind + line.text] : [],
      contextBefore: [],
      contextAfter: [],
      id: crypto.randomUUID(),
      body: `${RULE_LABEL[f.rule]}: ${f.message}`,
      createdAt: new Date().toISOString(),
      status: "open",
      specLabel: specLabel(spec, showUntracked),
    };
    setReview((r) => ({ ...r, comments: [...r.comments, c], dismissedFlags: [...(r.dismissedFlags ?? []), f.id] }));
    flash("Flag turned into a review comment");
  };

  const jumpToComment = (c: ReviewComment) => {
    const fi = files.findIndex((f) => filePath(f) === c.file);
    if (fi < 0) {
      flash(c.file ? "That file is not part of the current diff" : "General note");
      return;
    }
    const fileChanges = changes.filter((x) => x.fileIndex === fi);
    const hit =
      fileChanges.find((x) => files[fi].hunks[x.hunkIndex]?.header === c.hunkHeader) ??
      fileChanges.find((x) => {
        const h = files[fi].hunks[x.hunkIndex];
        if (!h || c.startLine == null) return false;
        const s = c.side === "old" ? h.oldStart : h.newStart;
        const n = c.side === "old" ? h.oldCount : h.newCount;
        return c.startLine <= s + n && (c.endLine ?? c.startLine) >= s;
      }) ??
      fileChanges[0];
    go(changes.indexOf(hit));
    window.setTimeout(() => {
      document.querySelectorAll<HTMLElement>(`[data-comment-id="${c.id}"]`).forEach((el) => {
        el.scrollIntoView({ block: "center", behavior: "smooth" });
        el.classList.add("flash");
        window.setTimeout(() => el.classList.remove("flash"), 1200);
      });
    }, 450);
  };

  // ---------- send to Claude ----------
  const openSend = () => {
    if (!repo || !sendCount) return;
    setSendPrompt({
      prompt: buildPrompt(openComments, specLabel(spec, showUntracked), repo.name, flags),
      ids: openComments.map((c) => c.id),
    });
  };

  const doSend = async (mode: SendMode, prompt: string, opts: { markSent: boolean; permissionMode: string }) => {
    if (!repo || !sendPrompt) return;
    try {
      if (mode === "copy") {
        await writeText(prompt);
        flash("Prompt copied — paste it into Claude Code");
      } else if (mode === "terminal") {
        await api.openClaudeTerminal(repo.root, prompt);
        flash("Opened Claude Code in a terminal");
      } else {
        setConsoleState({ open: true, running: true, entries: [{ kind: "info", text: "Starting claude -p …" }] });
        await api.runClaude(repo.root, prompt, opts.permissionMode);
      }
      if (opts.markSent) {
        const ids = new Set(sendPrompt.ids);
        const now = new Date().toISOString();
        setReview((r) => ({
          ...r,
          comments: r.comments.map((c) => (ids.has(c.id) && c.status === "open" ? { ...c, status: "sent", sentAt: now } : c)),
        }));
      }
      setSendPrompt(null);
    } catch (e) {
      if (mode === "headless") {
        setConsoleState((s) => ({ ...s, running: false, entries: [...s.entries, { kind: "error", text: String(e) }] }));
      }
      flash(String(e));
    }
  };

  // ---------- keyboard ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (composer || sendPrompt || t.closest("input, textarea, select")) return;
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        openSend();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      switch (e.key) {
        case "j":
        case "n":
        case "]":
          go(cur + 1);
          break;
        case "k":
        case "p":
        case "[":
          go(cur - 1);
          break;
        case "J":
          goFile(1);
          break;
        case "K":
          goFile(-1);
          break;
        case "v":
          if (change) toggleViewed(change.id);
          break;
        case " ":
          if (change) {
            e.preventDefault();
            if (!viewed.has(change.id)) toggleViewed(change.id);
            go(cur + 1);
          }
          break;
        case "c":
          e.preventDefault();
          if (hunkIndex >= 0) commentOnHunk(hunkIndex);
          else if (file) commentOnFile();
          break;
        case "u":
          if (specHasWorktree(spec)) toggleUntracked();
          break;
        case "r":
          refresh();
          break;
        case "Escape":
          setChip(null);
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // ---------- render ----------
  if (!repo) {
    return (
      <div className="welcome">
        <div className="welcome-card">
          <h1>AI Auditor</h1>
          <p className="muted">
            Step through every change in a git repository, comment on anything, and hand the review to Claude Code.
          </p>
          <button className="primary big" onClick={pickRepo}>Open repository…</button>
          <p className="muted small">
            From a terminal or a Claude Code session: <code>ai-auditor [path] --pr</code>.{" "}
            <a href="#" onClick={(e) => (e.preventDefault(), installCli())}>Install the command and Claude Code skill</a>
          </p>
          {error && <div className="error">{error}</div>}
          {recent.length > 0 && (
            <div className="recent">
              <h4>Recent</h4>
              {recent.map((r) => (
                <div key={r} className="recent-item" onClick={() => openRepo(r)}>
                  {r}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  const viewedCount = changes.filter((c) => viewed.has(c.id)).length;
  const fileContent = fileSide === "new" ? (ready?.new ?? null) : (ready?.old ?? null);
  const selFor = (pane: PaneKind) =>
    composer?.pane === pane ? (composer.rows ?? null) : chip?.pane === pane ? chip.rows : null;

  return (
    <div className={`app ${side ? "with-review" : ""} ${consoleState.open ? "with-console" : ""}`}>
      <header className="toolbar">
        <button className="ghost" onClick={pickRepo} title="Open another repository">📂</button>
        <div className="repo-name" title={repo.root}>
          <strong>{repo.name}</strong> <span className="muted">⎇ {repo.branch}</span>
        </div>
        {worktrees.length > 1 && (
          <select
            className="worktree-select"
            value={repo.root}
            onChange={(e) => switchWorktree(e.target.value)}
            title="Switch to another worktree of this repository"
          >
            {worktrees.map((w) => (
              <option key={w.path} value={w.path}>
                {w.branch ?? w.head?.slice(0, 7) ?? "?"} · {w.path.split("/").pop()}
              </option>
            ))}
          </select>
        )}
        <SpecPicker
          key={repo.root}
          spec={spec}
          commits={commits}
          pr={prInfo}
          prSummary={prSummary}
          prBase={localStorage.getItem(prBaseKey(repo.root)) ?? prInfo?.defaultBase ?? null}
          fetching={fetching}
          onFetch={fetchBase}
          stack={stack}
          onChange={(s) => {
            setSpec(s);
            setPrReturn(null);
            if (s.kind === "stack" && spec.kind !== "stack") setSide("pr");
            loadDiff(repo.root, s);
          }}
        />
        {spec.kind === "commit" && prReturn && (
          <button
            className="small"
            onClick={() => {
              setSpec(prReturn);
              loadDiff(repo.root, prReturn);
              setPrReturn(null);
            }}
          >
            ← Back to PR
          </button>
        )}
        {specHasWorktree(spec) && (
          <label className="toggle" title="Show files git isn't tracking yet (u)">
            <input type="checkbox" checked={showUntracked} onChange={toggleUntracked} />
            Untracked
          </label>
        )}
        <span className="spacer" />
        <div className="stepper">
          <button onClick={() => go(cur - 1)} disabled={cur <= 0} title="Previous change (k)">◀</button>
          <span className="step-label">{changes.length ? `Change ${cur + 1} / ${changes.length}` : "No changes"}</span>
          <button onClick={() => go(cur + 1)} disabled={cur >= changes.length - 1} title="Next change (j)">▶</button>
        </div>
        <span className="muted small progress" title="Changes marked viewed">
          ✓ {viewedCount}/{changes.length}
        </span>
        <button className="ghost" onClick={refresh} disabled={loading} title="Refresh (r)">
          {loading ? "…" : "⟳"}
        </button>
        <button className={`ghost ${side === "review" ? "on" : ""}`} onClick={() => setSide((v) => (v === "review" ? null : "review"))} title="Review comments and comment audit">
          💬 {review.comments.filter((c) => c.status !== "resolved").length}
          {flags.length > 0 && <span className="flag-count"> ⚑ {flags.length}</span>}
        </button>
        <button className={`ghost ${side === "pr" ? "on" : ""}`} onClick={() => setSide((v) => (v === "pr" ? null : "pr"))} title="Stage and submit the pull request">
          ⇪ {stackMode ? "Stack" : "PR"}
        </button>
        <button className="primary" disabled={!sendCount} onClick={openSend} title="⌘/Ctrl + Enter">
          Send to Claude ({sendCount})
        </button>
      </header>

      {error && (
        <div className="error-bar">
          {error}
          <button className="ghost small" onClick={() => setError(null)}>✕</button>
        </div>
      )}

      <FileList
        files={files}
        changes={changes}
        currentFile={change?.fileIndex ?? -1}
        viewed={viewed}
        comments={review.comments}
        onSelectFile={selectFile}
        prCommits={spec.kind === "pr" ? (prSummary?.commits ?? []) : undefined}
        onOpenCommit={openCommit}
        flags={flags}
      />

      <main className="panes">
        <section className="pane-wrap" onMouseUp={onPaneMouseUp("diff")}>
          <DiffPane
            file={file}
            rows={rows}
            currentHunk={hunkIndex}
            oldHl={oldHl}
            newHl={newHl}
            comments={fileComments}
            viewed={viewed}
            changeIdFor={(h) => changes.find((c) => c.fileIndex === change?.fileIndex && c.hunkIndex === h)?.id ?? ""}
            selectedRows={selFor("diff")}
            onGutterClick={onGutterClick("diff")}
            onSelectHunk={(h) => {
              const i = changes.findIndex((c) => c.fileIndex === change?.fileIndex && c.hunkIndex === h);
              if (i >= 0 && !window.getSelection()?.toString()) go(i);
            }}
            onCommentHunk={commentOnHunk}
            onCommentFile={() => commentOnFile()}
            onToggleViewed={toggleViewed}
            actions={actions}
            flags={fileFlags}
            onDismissFlag={dismissFlag}
            onFlagToComment={flagToComment}
          />
        </section>
        <section className="pane-wrap" onMouseUp={onPaneMouseUp("file")}>
          <FilePane
            file={file}
            side={fileSide}
            content={fileContent}
            hl={fileSide === "new" ? newHl : oldHl}
            currentHunk={hunkIndex}
            comments={fileComments}
            selectedRows={selFor("file")}
            onGutterClick={onGutterClick("file")}
            actions={actions}
          />
        </section>
      </main>

      {side === "pr" && (
        <PrPanel
          mode={stackMode ? "stack" : "single"}
          ctx={prCtx}
          target={target}
          onTarget={(t) => setReview((r) => ({ ...r, prTarget: t }))}
          branches={prBranches}
          active={activeBranch}
          onSelectBranch={(name) => {
            const b = stack.find((x) => x.name === name);
            if (b && spec.kind === "stack") {
              const s: DiffSpec = { ...spec, parent: b.parent, head: b.name };
              setSpec(s);
              loadDiff(repo.root, s);
            }
          }}
          drafts={review.prDrafts ?? {}}
          onDraft={setDraft}
          onFill={fillDraft}
          auditCount={flags.length}
          busy={prBusy}
          results={prResults}
          loading={stackLoading}
          onRefresh={loadPrState}
          onSubmit={submitPrs}
          onClose={() => setSide(null)}
        />
      )}

      {side === "review" && (
        <ReviewPanel
          comments={review.comments}
          onJump={jumpToComment}
          onEdit={actions.edit}
          onRemove={actions.remove}
          onSetStatus={actions.setStatus}
          onAddGeneral={() => commentOnFile(true)}
          onSend={openSend}
          onClearResolved={() => setReview((r) => ({ ...r, comments: r.comments.filter((c) => c.status !== "resolved") }))}
          onClose={() => setSide(null)}
          flags={flags}
          onJumpFlag={jumpToFlag}
          onDismissFlag={dismissFlag}
          onResetFlags={() => setReview((r) => ({ ...r, dismissedFlags: [] }))}
          dismissedCount={allFlags.length - flags.length}
        />
      )}

      {consoleState.open && (
        <ClaudeConsole
          entries={consoleState.entries}
          running={consoleState.running}
          exitCode={consoleState.code}
          onCancel={() => api.cancelClaude()}
          onClose={() => setConsoleState((s) => ({ ...s, open: false }))}
        />
      )}

      <footer className="statusbar">
        <span>{specLabel(spec, showUntracked)}</span>
        <span className="spacer" />
        <button className="ghost small" onClick={installCli} title="Install the ai-auditor command and the Claude Code skill">
          Install CLI + skill
        </button>
        <span className="muted">
          j/k change · J/K file · space viewed+next · c comment · u untracked · select code or click a line number to comment · ⌘↵ send
        </span>
      </footer>

      {chip && !composer && (
        <button
          className="comment-chip"
          style={{ left: Math.min(chip.pos.x, window.innerWidth - 120), top: chip.pos.y }}
          onMouseDown={(e) => e.preventDefault()}
          onClick={openComposerFromChip}
        >
          💬 Comment
        </button>
      )}

      {composer && (
        <Composer
          key={composer.editId ?? `${composer.anchor.file}:${composer.anchor.startLine}:${composer.anchor.endLine}:${composer.anchor.pane}`}
          anchor={composer.anchor}
          pos={composer.pos}
          initial={composer.initial}
          onSave={saveComment}
          onCancel={() => setComposer(null)}
        />
      )}

      {sendPrompt && (
        <SendDialog
          prompt={sendPrompt.prompt}
          count={sendPrompt.ids.length + flags.length}
          claudePath={claudePath}
          busy={consoleState.running}
          onSend={doSend}
          onClose={() => setSendPrompt(null)}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
