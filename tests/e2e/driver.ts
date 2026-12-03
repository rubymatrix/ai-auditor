// Client for the app's built-in test driver (src-tauri/src/driver.rs).
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
export const APP_BIN = `${ROOT}src-tauri/target/debug/ai-auditor`;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as { port: number }).port;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Driver {
  private proc: ChildProcess;
  private url: string;
  private token: string;

  private constructor(proc: ChildProcess, url: string, token: string) {
    this.proc = proc;
    this.url = url;
    this.token = token;
  }

  /** Start the app with the driver on. `args` are app arguments, e.g. ["--stack=main", repoPath]. */
  static async launch(args: string[], env: Record<string, string> = {}): Promise<Driver> {
    if (!existsSync(APP_BIN)) throw new Error(`No app build at ${APP_BIN}. Run \`npm run test:e2e:build\` first.`);
    const port = await freePort();
    const token = randomBytes(16).toString("hex");
    const proc = spawn(APP_BIN, args, {
      env: { ...process.env, ...env, AI_AUDITOR_DRIVER_PORT: String(port), AI_AUDITOR_DRIVER_TOKEN: token },
      stdio: ["ignore", "ignore", "inherit"],
    });
    const d = new Driver(proc, `http://127.0.0.1:${port}`, token);
    const until = Date.now() + 30_000;
    for (;;) {
      try {
        const r = await d.request("GET", "/health");
        if (r === "complete") return d;
      } catch {
        // Not listening yet.
      }
      if (proc.exitCode != null) throw new Error(`App exited with code ${proc.exitCode}`);
      if (Date.now() > until) {
        proc.kill();
        throw new Error("App did not start in 30s");
      }
      await sleep(200);
    }
  }

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    const res = await fetch(this.url + path, {
      method,
      headers: { "x-driver-token": this.token, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = (await res.json()) as { ok: boolean; value?: unknown; error?: string };
    if (!json.ok) throw new Error(json.error);
    return json.value;
  }

  /** Run `script` as the body of an async function in the page and return its result. */
  eval<T = unknown>(script: string): Promise<T> {
    return this.request("POST", "/eval", { script }) as Promise<T>;
  }

  /** Wait until `script` returns something truthy, and return that. */
  async waitFor<T = unknown>(script: string, timeoutMs = 10_000): Promise<T> {
    const until = Date.now() + timeoutMs;
    let last: unknown;
    for (;;) {
      try {
        last = await this.eval(script);
        if (last) return last as T;
      } catch (e) {
        last = e;
      }
      if (Date.now() > until) throw new Error(`Timed out waiting for: ${script}\nLast result: ${String(last)}`);
      await sleep(100);
    }
  }

  waitForText(text: string, timeoutMs?: number) {
    return this.waitFor(`return document.body.innerText.includes(${JSON.stringify(text)})`, timeoutMs);
  }

  text(selector: string): Promise<string[]> {
    return this.eval(`return [...document.querySelectorAll(${JSON.stringify(selector)})].map((e) => e.innerText)`);
  }

  count(selector: string): Promise<number> {
    return this.eval(`return document.querySelectorAll(${JSON.stringify(selector)}).length`);
  }

  /** Click the first element matching `selector`, or the first button whose text includes `text`. */
  async click(selector: string, text?: string): Promise<void> {
    await this.waitFor(`
      const els = [...document.querySelectorAll(${JSON.stringify(selector)})];
      const el = ${text == null ? "els[0]" : `els.find((e) => e.innerText.includes(${JSON.stringify(text)}))`};
      if (!el) return false;
      el.click();
      return true;
    `);
  }

  /** Set an input, textarea or select the way a user would, so React sees the change. */
  async fill(selector: string, value: string): Promise<void> {
    await this.waitFor(`
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      const proto = Object.getPrototypeOf(el);
      Object.getOwnPropertyDescriptor(proto, "value").set.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
      return true;
    `);
  }

  async close(): Promise<void> {
    if (this.proc.exitCode != null) return;
    const done = new Promise((r) => this.proc.once("exit", r));
    this.proc.kill();
    await done;
  }
}
