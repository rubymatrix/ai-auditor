import { languageFor } from "./highlight";
import { COMMENT_RULES, RULE_LABEL } from "./audit";
import type { AuditFlag, ReviewComment } from "./types";

function fence(lines: string[], lang: string): string {
  const body = lines.join("\n");
  const ticks = body.includes("```") ? "~~~~" : "```";
  return `${ticks}${lang}\n${body}\n${ticks}`;
}

function location(c: ReviewComment): string {
  if (c.pane === "general") return c.file ? `${c.file} (whole file)` : "General";
  if (c.startLine == null) return c.file;
  const range = c.endLine && c.endLine !== c.startLine ? `${c.startLine}-${c.endLine}` : `${c.startLine}`;
  return `${c.file}:${range}${c.side === "old" ? " (pre-change version)" : ""}`;
}

export function buildPrompt(
  comments: ReviewComment[],
  specLabel: string,
  repoName: string,
  flags: AuditFlag[] = [],
): string {
  const out: string[] = [];
  const parts = [
    comments.length && `${comments.length} review comment${comments.length === 1 ? "" : "s"}`,
    flags.length && `${flags.length} comment-audit flag${flags.length === 1 ? "" : "s"}`,
  ].filter(Boolean);
  out.push(
    `I reviewed ${specLabel} in \`${repoName}\` and left ${parts.join(" and ")}.`,
    "",
    "Our comment rules apply to all code you write or change:",
    ...COMMENT_RULES.map((r) => `- ${r}`),
    "",
    "Please address every item below. Each one includes the file, line numbers, the exact code it refers to, and surrounding context.",
    "- Line numbers refer to the current (post-change) version of the file unless marked as the pre-change version.",
    "- Diff excerpts use `+` for added lines, `-` for removed lines, and a space for unchanged context.",
    "- Fix the code directly. If a comment is a question, or you believe the current code is correct, answer it briefly instead of changing code.",
    "- When you are done, give a short per-comment summary of what you changed.",
    "",
  );

  comments.forEach((c, i) => {
    out.push(`## ${i + 1}. ${location(c)}`, "");
    if (c.hunkHeader) out.push(`Hunk: \`${c.hunkHeader}\``, "");

    const lang = c.pane === "diff" || c.pane === "hunk" ? "diff" : (languageFor(c.file) ?? "");
    if (c.codeLines.length && c.codeLines.every((l) => !l.trim())) {
      out.push(`(blank line${c.codeLines.length > 1 ? "s" : ""})`, "");
      if (c.contextBefore.length) out.push("Context before:", fence(c.contextBefore, languageFor(c.file) ?? ""), "");
      if (c.contextAfter.length) out.push("Context after:", fence(c.contextAfter, languageFor(c.file) ?? ""), "");
    } else if (c.codeLines.length) {
      if (c.contextBefore.length || c.contextAfter.length) {
        const ctxLang = languageFor(c.file) ?? "";
        if (c.contextBefore.length) out.push("Context before:", fence(c.contextBefore, ctxLang), "");
        out.push(c.pane === "diff" || c.pane === "hunk" ? "Commented diff lines:" : "Commented lines:");
        out.push(fence(c.codeLines, lang), "");
        if (c.contextAfter.length) out.push("Context after:", fence(c.contextAfter, ctxLang), "");
      } else {
        out.push(fence(c.codeLines, lang), "");
      }
    }
    const sel = c.selectedText.trim();
    if (sel && sel !== c.codeLines.map((l) => l.replace(/^[ +-]/, "")).join("\n").trim()) {
      out.push(`Specifically highlighted: \`${sel.replace(/`/g, "'").replace(/\s*\n\s*/g, " ⏎ ")}\``, "");
    }
    out.push("**Review comment:**", ...c.body.trim().split("\n").map((l) => `> ${l}`), "");
  });

  if (flags.length) {
    out.push("## Comment audit", "", "These added comments break the rules above. Fix or remove each one.", "");
    for (const f of flags) {
      out.push(`- \`${f.file}:${f.line}\` (${RULE_LABEL[f.rule]}) ${f.message}`);
      if (f.comment) out.push(`  > ${f.comment.replace(/\n/g, " ")}`);
    }
    out.push("");
  }

  return out.join("\n").trimEnd() + "\n";
}
