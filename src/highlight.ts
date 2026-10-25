import hljs from "highlight.js/lib/common";

const MAX_HIGHLIGHT_CHARS = 600_000;

const NAME_LANG: Record<string, string> = {
  dockerfile: "dockerfile",
  makefile: "makefile",
  gemfile: "ruby",
  rakefile: "ruby",
  "cmakelists.txt": "cmake",
};

const EXT_LANG: Record<string, string> = {
  tsx: "typescript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  vue: "xml",
  svelte: "xml",
  html: "xml",
  htm: "xml",
  svg: "xml",
  erb: "erb",
  yml: "yaml",
  toml: "ini",
  h: "cpp",
  hpp: "cpp",
  cc: "cpp",
  mm: "objectivec",
  cs: "csharp",
  kt: "kotlin",
  gradle: "groovy",
  sh: "bash",
  zsh: "bash",
  md: "markdown",
};

export function languageFor(path: string): string | null {
  const name = path.split("/").pop()!.toLowerCase();
  if (NAME_LANG[name]) return NAME_LANG[name];
  const ext = name.includes(".") ? name.split(".").pop()! : "";
  const lang = EXT_LANG[ext] ?? ext;
  return lang && hljs.getLanguage(lang) ? lang : null;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Split highlighted HTML into per-line HTML, re-opening spans that cross line breaks. */
function splitHighlighted(html: string): string[] {
  const lines: string[] = [];
  const open: string[] = [];
  let cur = "";
  const re = /<span[^>]*>|<\/span>|\n|[^<\n]+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const tok = m[0];
    if (tok === "\n") {
      lines.push(cur + "</span>".repeat(open.length));
      cur = open.join("");
    } else if (tok === "</span>") {
      open.pop();
      cur += tok;
    } else if (tok.startsWith("<span")) {
      open.push(tok);
      cur += tok;
    } else {
      cur += tok;
    }
  }
  lines.push(cur + "</span>".repeat(open.length));
  return lines;
}

/** Returns one HTML string per line of `text`. */
export function highlightLines(text: string, path: string): string[] {
  const lang = languageFor(path);
  const body = text.endsWith("\n") ? text.slice(0, -1) : text;
  if (!lang || body.length > MAX_HIGHLIGHT_CHARS) {
    return body.split("\n").map(escapeHtml);
  }
  try {
    return splitHighlighted(hljs.highlight(body, { language: lang, ignoreIllegals: true }).value);
  } catch {
    return body.split("\n").map(escapeHtml);
  }
}

export { escapeHtml };
