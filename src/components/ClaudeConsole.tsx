import { useEffect, useRef } from "react";

export interface ConsoleEntry {
  kind: "text" | "tool" | "result" | "error" | "info" | "raw";
  text: string;
}

/** Turn one `claude -p --output-format stream-json` line into display entries. */
export function parseStreamLine(line: string, stream: string): ConsoleEntry[] {
  if (stream === "stderr") return [{ kind: "error", text: line }];
  let msg: any;
  try {
    msg = JSON.parse(line);
  } catch {
    return line.trim() ? [{ kind: "raw", text: line }] : [];
  }
  switch (msg.type) {
    case "system":
      return msg.subtype === "init" ? [{ kind: "info", text: `Session started · ${msg.model ?? ""}` }] : [];
    case "assistant": {
      const out: ConsoleEntry[] = [];
      for (const part of msg.message?.content ?? []) {
        if (part.type === "text" && part.text?.trim()) out.push({ kind: "text", text: part.text });
        if (part.type === "tool_use") {
          const i = part.input ?? {};
          const detail = i.file_path ?? i.path ?? i.command ?? i.pattern ?? i.description ?? "";
          out.push({ kind: "tool", text: `${part.name} ${detail}`.trim() });
        }
      }
      return out;
    }
    case "user": {
      const out: ConsoleEntry[] = [];
      for (const part of msg.message?.content ?? []) {
        if (part.type === "tool_result" && part.is_error) {
          const c = typeof part.content === "string" ? part.content : JSON.stringify(part.content);
          out.push({ kind: "error", text: c.slice(0, 400) });
        }
      }
      return out;
    }
    case "result": {
      const cost = msg.total_cost_usd != null ? ` · $${Number(msg.total_cost_usd).toFixed(3)}` : "";
      const turns = msg.num_turns != null ? ` · ${msg.num_turns} turns` : "";
      // msg.result repeats the final assistant message, which was already shown.
      return [{ kind: msg.is_error ? "error" : "result", text: `${msg.is_error ? "Failed" : "Done"}${turns}${cost}` }];
    }
    default:
      return [];
  }
}

interface Props {
  entries: ConsoleEntry[];
  running: boolean;
  exitCode: number | null | undefined;
  onCancel: () => void;
  onClose: () => void;
}

export function ClaudeConsole({ entries, running, exitCode, onCancel, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollTo({ top: ref.current.scrollHeight });
  }, [entries]);

  return (
    <div className="claude-console">
      <div className="pane-title">
        <span>Claude Code</span>
        <span className={`run-state ${running ? "running" : ""}`}>
          {running ? "running…" : exitCode === 0 ? "finished" : exitCode == null ? "stopped" : `exited ${exitCode}`}
        </span>
        <span className="spacer" />
        {running ? (
          <button className="ghost small danger" onClick={onCancel}>Stop</button>
        ) : (
          <button className="ghost small" onClick={onClose}>Close</button>
        )}
      </div>
      <div className="pane-scroll console-body" ref={ref}>
        {entries.map((e, i) => (
          <div key={i} className={`ce ce-${e.kind}`}>
            {e.kind === "tool" ? "→ " : ""}
            {e.text}
          </div>
        ))}
      </div>
    </div>
  );
}
