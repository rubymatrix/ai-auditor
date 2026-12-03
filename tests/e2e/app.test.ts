import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Driver } from "./driver.ts";

/** main → feat/one → feat/two → feat/three, with feat/one checked out. */
function makeStackRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "ai-auditor-e2e-"));
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, env, stdio: "ignore" });
  const commit = (file: string, text: string, msg: string) => {
    writeFileSync(join(dir, file), text);
    git("add", "-A");
    git("commit", "-qm", msg);
  };
  git("init", "-q", "-b", "main");
  commit("a.ts", "export const a = 1;\n", "base");
  git("remote", "add", "origin", "https://github.com/example/demo.git");
  git("checkout", "-qb", "feat/one");
  commit(
    "one.ts",
    "// increment the counter\ncounter++;\n// In order to facilitate caching we leverage memoization.\nconst m = memo(fn);\n",
    "Add counter",
  );
  git("checkout", "-qb", "feat/two");
  commit("two.ts", "export function total(xs: number[]) {\n  // Retry once because the token can expire mid-call.\n  return xs.reduce((a, b) => a + b, 0);\n}\n", "Add total helper");
  git("checkout", "-qb", "feat/three");
  commit("three.ts", "export const z = 3;\n", "Add z");
  git("checkout", "-q", "feat/one");
  return dir;
}

describe("PR stack mode", () => {
  let repo: string;
  let app: Driver;

  before(async () => {
    repo = makeStackRepo();
    app = await Driver.launch(["--stack=main", repo]);
    await app.waitFor(`return document.querySelectorAll(".stack-item").length === 3`, 20_000);
  });

  after(async () => {
    await app?.close();
    if (repo) rmSync(repo, { recursive: true, force: true });
  });

  test("finds the stack bottom to top, each with one commit", async () => {
    const items = await app.text(".stack-item .stack-name");
    assert.deepEqual(
      items.map((t) => t.replace(" (checked out)", "")),
      ["feat/one", "feat/two", "feat/three"],
    );
    const meta = await app.text(".stack-item .stack-main .small");
    assert.deepEqual(meta, ["into main · 1 commit", "into feat/one · 1 commit", "into feat/two · 1 commit"]);
  });

  test("flags comments that break the comment rules", async () => {
    const rules = await app.text(".audit-flag .af-rule");
    assert.deepEqual(rules, ["⚑ Obvious comment", "⚑ Not plain English"]);
    assert.match(await app.eval<string>(`return document.querySelector(".toolbar .primary").innerText`), /Send to Claude \(2\)/);
  });

  test("fill from commits drafts the title and description", async () => {
    await app.click(".pr-draft button", "Fill from commits");
    await app.waitFor(`return document.querySelector(".pr-title").value === "Add counter"`);
    const body = await app.eval<string>(`return document.querySelector(".pr-body").value`);
    assert.match(body, /- Add counter/);
  });

  test("selecting a branch shows only what it adds", async () => {
    await app.click(".stack-item", "feat/two");
    await app.waitFor(`return document.querySelector(".diff-pane .path")?.innerText === "two.ts"`);
    assert.equal(await app.count(".file-item"), 1);
    // A comment that explains why is fine.
    assert.equal(await app.count(".audit-flag"), 0);
  });

  test("submit stays disabled until every branch has a title", async () => {
    const blocked = await app.eval<string>(`return document.querySelector(".pr-blocked")?.innerText ?? ""`);
    assert.match(blocked, /Add a title for feat\/two, feat\/three/);
    for (const [name, title] of [["feat/two", "Add total"], ["feat/three", "Add z"]]) {
      await app.click(".stack-item", name);
      await app.waitFor(`return document.querySelector(".pr-draft h4")?.textContent.includes(${JSON.stringify(name)})`);
      await app.fill(".pr-title", title);
    }
    await app.waitFor(`return !document.querySelector(".rp-footer .primary").disabled`);
    assert.match(await app.eval<string>(`return document.querySelector(".rp-footer .primary").innerText`), /Submit stack \(3 PRs\)/);
  });
});
