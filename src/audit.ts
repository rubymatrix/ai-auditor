import type { AuditFlag, FileDiff } from "./types";
import { filePath } from "./types";

/** The team's comment rules. Also sent to Claude with every review. */
export const COMMENT_RULES = [
  "Code should not be over-commented. Only comment when the code is not obvious.",
  "Comments should be plain English and as simple as possible.",
];

type Style = "slash" | "hash" | "dash";

const STYLE_BY_EXT: Record<string, Style> = {};
for (const e of "ts tsx js jsx mjs cjs rs go java kt kts swift c h cc cpp hpp cs scala dart php css scss less groovy".split(" "))
  STYLE_BY_EXT[e] = "slash";
for (const e of "py rb sh bash zsh yml yaml toml r pl ex exs tf nix ps1".split(" ")) STYLE_BY_EXT[e] = "hash";
for (const e of "sql lua hs elm".split(" ")) STYLE_BY_EXT[e] = "dash";

function styleFor(path: string): Style | null {
  const name = path.split("/").pop()!.toLowerCase();
  if (name === "dockerfile" || name === "makefile") return "hash";
  const ext = name.includes(".") ? name.split(".").pop()! : "";
  return STYLE_BY_EXT[ext] ?? null;
}

// Tool directives and legal headers are not prose; leave them alone.
const PRAGMA =
  /^(eslint|prettier|@ts-|tslint|biome-|noqa|type:\s*ignore|pylint|mypy|istanbul|c8|nolint|go:|#?region|#?endregion|spdx|copyright|license|-\*-|swiftlint|rubocop|clippy|allow\(|jshint|global\s)/i;

const STOP = new Set(
  "the a an and or but of to in on for with at by from is are was were be been this that these those it its as if then else we our you your can will should would could may might just so also not no do does did has have had which who what when where why how here there into out up down over all any each than".split(
    " ",
  ),
);

// Wordy phrase → plainer choice.
const WORDY: [RegExp, string][] = [
  [/\butili[sz](e|es|ed|ing|ation)\b/i, "use"],
  [/\bleverag(e|es|ed|ing)\b/i, "use"],
  [/\bfacilitat(e|es|ed|ing)\b/i, "help"],
  [/\bin order to\b/i, "to"],
  [/\bdue to the fact that\b/i, "because"],
  [/\bprior to\b/i, "before"],
  [/\bsubsequent(ly)?\b/i, "later / after"],
  [/\bin the event that\b/i, "if"],
  [/\bat this point in time\b/i, "now"],
  [/\bfor the purpose of\b/i, "for"],
  [/\bwith (respect|regard) to\b/i, "about"],
  [/\bin terms of\b/i, "for / in"],
  [/\b(is|are) able to\b/i, "can"],
  [/\bha(s|ve) the ability to\b/i, "can"],
  [/\bmake use of\b/i, "use"],
  [/\ba (large )?number of\b/i, "some / many"],
  [/\bcommenc(e|es|ed|ing)\b/i, "start"],
  [/\bendeavou?r\b/i, "try"],
  [/\bascertain\b/i, "find out"],
  [/\baforementioned\b/i, "this / that"],
  [/\b(hence|thence)forth\b/i, "from now on"],
  [/\b(thereby|whereby|wherein|heretofore|herein)\b/i, "a simpler phrase"],
  [/\bit (should|must) be noted( that)?\b/i, "(drop it)"],
  [/\bit is (important|worth) (to note|noting)( that)?\b/i, "(drop it)"],
  [/\b(basically|essentially|simply put)\b/i, "(drop it)"],
  [/\bparadigm\b/i, "approach"],
  [/\borchestrat(e|es|ed|ing)\b/i, "run / coordinate"],
];

interface Block {
  lines: number[];
  text: string;
  /** The code line right after the block, or the code the comment trails. */
  code: string;
}

/** Comment text on a line, or null. `state.inBlock` is true inside a block comment. */
function commentOn(raw: string, style: Style, state: { inBlock: boolean }): { text: string; trailing: boolean } | null {
  const t = raw.trim();
  if (style === "slash") {
    if (state.inBlock) {
      if (t.includes("*/")) state.inBlock = false;
      return { text: t.replace(/\*\/.*$/, "").replace(/^\*+\s?/, ""), trailing: false };
    }
    if (t.startsWith("/*")) {
      if (!t.includes("*/")) state.inBlock = true;
      return { text: t.replace(/^\/\*+!?\s?/, "").replace(/\s*\*\/.*$/, ""), trailing: false };
    }
    if (t.startsWith("//")) return { text: t.replace(/^\/\/[/!]?\s?/, ""), trailing: false };
    const m = raw.match(/^(.*?\S)\s+\/\/\s(.*)$/);
    // Skip `//` inside a string (odd number of quotes before it).
    if (m && (m[1].match(/["'`]/g)?.length ?? 0) % 2 === 0) return { text: m[2], trailing: true };
    return null;
  }
  if (style === "hash") {
    if (t.startsWith("#!") || t.startsWith("#[")) return null;
    if (t.startsWith("#")) return { text: t.replace(/^#+\s?/, ""), trailing: false };
    const m = raw.match(/^(.*?\S)\s+#\s(.*)$/);
    if (m && (m[1].match(/["']/g)?.length ?? 0) % 2 === 0) return { text: m[2], trailing: true };
    return null;
  }
  if (t.startsWith("--")) return { text: t.replace(/^--+\s?/, ""), trailing: false };
  return null;
}

const words = (s: string) => s.toLowerCase().match(/[a-z][a-z']+/g) ?? [];
const stem = (w: string) => w.replace(/(ing|ed|es|s)$/, "");

function codeTokens(code: string): Set<string> {
  const parts = code
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1);
  return new Set(parts.map(stem));
}

function syllables(w: string): number {
  const m = w.toLowerCase().replace(/e$/, "").match(/[aeiouy]+/g);
  return Math.max(1, m?.length ?? 1);
}

function hash(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

const OBVIOUS_START = /^(increment|decrement|set|sets|get|gets|return|returns|call|calls|loop|iterate|import|imports|initiali[sz]e|init|create|creates|declare|define|constructor|getter|setter|end of|start of)\b/i;

function checkBlock(file: string, b: Block): AuditFlag[] {
  const out: AuditFlag[] = [];
  const text = b.text.trim();
  const ws = words(text);
  if (!ws.length || PRAGMA.test(text) || /^(todo|fixme|hack|xxx|note|safety)\b/i.test(text) && ws.length <= 2) return out;
  const flag = (rule: AuditFlag["rule"], message: string) =>
    out.push({ id: `${rule}:${file}:${hash(text)}`, rule, file, line: b.lines[0], comment: text, message });

  const content = ws.filter((w) => !STOP.has(w) && w.length > 2);
  if (b.code && content.length && ws.length <= 10) {
    const toks = codeTokens(b.code);
    const hits = content.filter((w) => toks.has(stem(w))).length;
    if (hits / content.length >= 0.7 || (OBVIOUS_START.test(text) && ws.length <= 4)) {
      flag("restates-code", "Says what the code already says. Remove it, or explain why instead.");
    }
  }

  const problems: string[] = [];
  for (const [re, better] of WORDY) {
    const m = text.match(re);
    if (m) problems.push(`"${m[0]}" → ${better}`);
  }
  const longest = Math.max(...text.split(/[.!?;]\s/).map((s) => words(s).length));
  if (longest > 25) problems.push(`a ${longest}-word sentence; split it up`);
  if (ws.length >= 8 && ws.reduce((n, w) => n + syllables(w), 0) / ws.length > 2.0) {
    problems.push("long, hard words; use everyday ones");
  }
  if (problems.length) flag("plain-english", `Make it simpler: ${problems.join("; ")}.`);
  return out;
}

/** Check added comments in a diff against COMMENT_RULES. */
export function auditDiff(files: FileDiff[]): AuditFlag[] {
  const flags: AuditFlag[] = [];
  for (const f of files) {
    const path = filePath(f);
    const style = styleFor(path);
    if (!style || f.binary) continue;
    let commentLines = 0;
    let codeLines = 0;
    let firstComment = 0;
    for (const h of f.hunks) {
      const state = { inBlock: false };
      let block = null as Block | null;
      const close = (code: string) => {
        if (block) {
          block.code = block.code || code;
          flags.push(...checkBlock(path, block));
        }
        block = null;
      };
      for (const l of h.lines) {
        if (l.kind === "-" || l.kind === "\\") continue;
        const c = commentOn(l.text, style, state);
        if (l.kind !== "+") {
          // Context lines keep block-comment state right but are not audited.
          close(c ? "" : l.text.trim());
          continue;
        }
        if (!c) {
          if (l.text.trim()) codeLines++;
          close(l.text.trim());
          continue;
        }
        if (PRAGMA.test(c.text.trim())) {
          close("");
          continue;
        }
        commentLines++;
        firstComment ||= l.newLine ?? 0;
        if (c.trailing) {
          close("");
          flags.push(...checkBlock(path, { lines: [l.newLine ?? 0], text: c.text, code: l.text }));
          codeLines++;
          continue;
        }
        const b: Block = block ?? { lines: [], text: "", code: "" };
        b.lines.push(l.newLine ?? 0);
        b.text += (b.text ? " " : "") + c.text;
        block = b;
      }
      close("");
    }
    const total = commentLines + codeLines;
    if (commentLines >= 6 && commentLines / total > 0.35) {
      flags.push({
        id: `over-commented:${path}`,
        rule: "over-commented",
        file: path,
        line: firstComment,
        comment: "",
        message: `${commentLines} of ${total} added lines are comments. Keep only the ones that explain something that isn't obvious.`,
      });
    }
  }
  return flags;
}

export const RULE_LABEL: Record<AuditFlag["rule"], string> = {
  "over-commented": "Too many comments",
  "restates-code": "Obvious comment",
  "plain-english": "Not plain English",
};
